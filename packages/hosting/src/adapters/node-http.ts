import { EventEmitter } from "node:events";
import {
  createServer,
  Server,
  type IncomingMessage,
  type ServerOptions,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import type { ReadableStreamDefaultReader as NodeReadableStreamDefaultReader } from "node:stream/web";
import {
  admitNativeHttpRequest,
  dispatchNativeHttpRequest,
  registerNativeHttpTransport,
  type NativeHttpTransport,
  type NativeHttpRequestUse,
} from "../native-http-lifetime.ts";
import type { TargetedHostResource } from "../targeted-host.ts";
import type { ExpressApplication, ExpressNativeMiddleware } from "./express-node.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

type NativeNodeFetchUse = ReturnType<NativeHttpRequestUse["reserveNativeNodeFetch"]>;
type NodeFrameworkFetchOutcome =
  | { readonly kind: "invoking" }
  | { readonly kind: "response"; readonly response: Response }
  | { readonly kind: "promise"; readonly original: Promise<Response> }
  | { readonly kind: "threw"; readonly cause: unknown };

/** @internal Current H3 header and rewritten target views, without a replacement Request. */
export interface NodeFrameworkRequestView {
  /** Effective request headers at the Hosting middleware position. */
  readonly headers: Headers;
  /** Current framework pathname, retaining its encoded separators. */
  readonly pathname: string;
  /** Current framework query string, including its leading question mark. */
  readonly search: string;
}

interface NativeHttpRequestState {
  readonly incoming: IncomingMessage;
  readonly outgoing: ServerResponse;
  readonly transport: NativeHttpTransport;
  readonly admittedAtDispatch: boolean;
  readonly abortController: AbortController;
  readonly incomingClosed: Promise<void>;
  readonly outgoingClosed: Promise<void>;
  middlewareCalled: boolean;
  forwarded: boolean;
  handedOff: boolean;
  dispatchFailed: boolean;
  incomingReader?: NodeReadableStreamDefaultReader<unknown>;
  incomingRequestBody?: Request["body"];
  incomingCleanup?: Promise<void>;
  dispatchCompletion?: Promise<void>;
  dispatchFailure?: unknown;
  responseFailure?: unknown;
  responseFailureSet: boolean;
  frameworkDelivery?: Promise<void>;
  frameworkOutcome?: NodeFrameworkFetchOutcome;
  frameworkUse?: NativeNodeFetchUse;
  frameworkObserved?: boolean;
  webRequest?: Request;
}

const nativeApply = Reflect.apply;
const nativeNodeServerClose = Server.prototype.close;
const nativeEventEmitterOn = EventEmitter.prototype.on;
const nativeEventEmitterPrependListener = EventEmitter.prototype.prependListener;
const nativeEventEmitterRemoveListener = EventEmitter.prototype.removeListener;
const attachedNodeHttpServers = new WeakSet<Server>();
const nativeResponseBodyGetter = Object.getOwnPropertyDescriptor(Response.prototype, "body")!.get!;
const nativeResponseStatusGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "status",
)!.get!;
const nativeResponseStatusTextGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "statusText",
)!.get!;
const nativeResponseHeadersGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "headers",
)!.get!;
const nativeHeadersForEach = Headers.prototype.forEach;
const nativeHeadersGetSetCookie = Headers.prototype.getSetCookie;
const nativeReadableStreamGetReader = ReadableStream.prototype.getReader;
const nativeDefaultReader = ReadableStreamDefaultReader.prototype;
const nativeDefaultReaderRead = nativeDefaultReader.read;
const nativeDefaultReaderCancel = nativeDefaultReader.cancel;
const nativeDefaultReaderReleaseLock = nativeDefaultReader.releaseLock;

/** A Node HTTP server connected to one captured native server resource. */
export interface NodeHostServer {
  /** The actual unlistened Node HTTP server. */
  readonly server: Server;

  /**
   * Stop accepting requests and await native request delivery and resource cleanup.
   * Repeated calls return the same promise, including a retained cleanup failure.
   * The caller owns `server.listen()` and must not start listening after this call.
   *
   * @returns A promise that settles after the server transport and targeted resource drain.
   */
  close(): Promise<void>;
}

/**
 * Private request and lifecycle port for a framework-owned Node HTTP server.
 * Its local fence is separate from the registered transport callback that starts framework close.
 * @internal
 */
export interface NodeHttpAttachment {
  /**
   * Dispatch the exact raw request pair observed by the attached server's prepended listener.
   * @param incoming - The original Node request observed for this attached server.
   * @param outgoing - The exact Node response paired with that request.
   * @param next - Continue framework routing on a Host miss or enter framework error handling.
   * @param onClaim - Claim the framework response before the shared Hosting writer starts.
   */
  handle(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    next: (cause?: unknown) => void,
    onClaim?: () => "close" | void,
  ): void;
  /** Run the actual framework invocation under this server's recorded raw pair. */
  runFetch(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    invoke: () => Response | Promise<Response>,
    nativeView: (response: Response) => Promise<Response>,
  ): void;
  /** Publish a Host response to the running framework without starting a native write. */
  dispatchFetch(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    view: NodeFrameworkRequestView,
  ): Promise<Response | undefined>;
  /** Close request admission without starting the framework close operation. */
  beginClose(): void;
  /** Return the original cached targeted resource close operation. */
  close(): Promise<void>;
  /** Call from the post-listener-close hook before it waits for Hosting resource close. */
  afterFrameworkClose(): void;
  /** Retain the original framework close failure without converting its identity. */
  failFrameworkClose(cause: unknown): void;
}

type NodeHttpRequestHandler = (
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  next: (cause?: unknown) => void,
  onClaim?: () => "close" | void,
) => void;

interface AttachedNodeHttpHost {
  readonly server: Server;
  readonly startFrameworkClose: () => void;
}

/**
 * Attach the shared Hosting request dispatcher to a framework-owned plain Node HTTP server.
 *
 * Call this before the server first listens. A prepended observer records exact raw request and
 * response pairs before framework listeners without replacing them. TLS and HTTP/2 server
 * variants have not been qualified for this attachment.
 *
 * @param resource - The actual loaded server Host and its matching module lifetime.
 * @param actualServer - The framework-owned, unlistened native Node HTTP Server.
 * @param startFrameworkClose - Synchronously start the framework-owned cached close operation.
 * @returns A private attachment port for request dispatch and native shutdown observation.
 * @throws {TypeError} If the server is foreign, listening, already attached, or the resource is closing.
 * @internal
 */
export function attachNodeHttpHost(
  resource: ServerTargetedHostResource,
  actualServer: Server,
  startFrameworkClose: () => void,
): NodeHttpAttachment {
  if (typeof startFrameworkClose !== "function")
    throw new TypeError("The Node HTTP attachment requires the framework close operation");

  assertUnlistenedNodeHttpServer(actualServer);

  if (attachedNodeHttpServers.has(actualServer))
    throw new TypeError("The Node HTTP server already has a Hosting attachment");

  const attachment = createNodeHostServerInternal(resource, {}, undefined, {
    server: actualServer,
    startFrameworkClose,
  });

  return attachment;
}

/**
 * Create an unlistened Node HTTP server for a captured server target.
 *
 * Requests are translated to Web `Request` objects without buffering request or response
 * bodies. Responses retain their original status and headers, and their original body reader is
 * consumed directly with Node writable backpressure. Unclaimed requests receive an empty 404.
 * Callers choose when and where to listen on the returned native server.
 *
 * @param resource - Gated native server host and its matching module lifetime.
 * @param options - Native `node:http` server options passed to `createServer`.
 * @returns The actual unlistened server and a cached asynchronous close operation.
 */
export function createNodeHostServerCore(
  resource: ServerTargetedHostResource,
  options: ServerOptions = {},
): NodeHostServer {
  return createNodeHostServerInternal(resource, options);
}

/** @internal Create a Node host server whose Express middleware shares its real transport. */
export function createExpressNodeHostServerCore(
  resource: ServerTargetedHostResource,
  app: ExpressApplication,
  options: ServerOptions = {},
): NodeHostServer {
  if (!app || typeof app !== "function" || typeof app.use !== "function")
    throw new TypeError("The Express host must be a callable application with app.use");

  return createNodeHostServerInternal(resource, options, app);
}

function createNodeHostServerInternal(
  resource: ServerTargetedHostResource,
  options: ServerOptions,
  expressApp?: ExpressApplication,
): NodeHostServer;
function createNodeHostServerInternal(
  resource: ServerTargetedHostResource,
  options: ServerOptions,
  expressApp: undefined,
  attachedHost: AttachedNodeHttpHost,
): NodeHttpAttachment;
function createNodeHostServerInternal(
  resource: ServerTargetedHostResource,
  options: ServerOptions,
  expressApp?: ExpressApplication,
  attachedHost?: AttachedNodeHttpHost,
): NodeHostServer | NodeHttpAttachment {
  let acceptingRequests = true;
  let activeRequests = 0;
  let transportDrain: Promise<void> | undefined;
  let resolveTransportDrain: (() => void) | undefined;
  let rejectTransportDrain: ((cause: unknown) => void) | undefined;
  let transportDrainSettled = false;
  let serverClose: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;
  const transportFailures: unknown[] = [];
  let server!: Server;
  let nativeClose!: Server["close"];
  let frameworkCloseStarted = false;
  let frameworkServerCloseSettled = false;
  let frameworkServerCloseObserved = false;
  let frameworkServerEverListened = false;
  let supplementalNativeServerClose: Promise<void> | undefined;
  let resolveFrameworkServerClose!: () => void;
  let rejectFrameworkServerClose!: (cause: unknown) => void;
  let frameworkServerClose: Promise<void> | undefined;

  if (attachedHost) {
    frameworkServerClose = new Promise<void>((resolve, reject) => {
      resolveFrameworkServerClose = resolve;
      rejectFrameworkServerClose = reject;
    });
    void frameworkServerClose.catch(() => undefined);
  }

  const nativeRequests = new WeakMap<IncomingMessage, NativeHttpRequestState>();
  let attachedRequestListener:
    | ((incoming: IncomingMessage, outgoing: ServerResponse) => void)
    | undefined;
  let attachedCloseListener: (() => void) | undefined;
  let attachedListeningListener: (() => void) | undefined;

  function removeAttachedListeners(): unknown[] {
    const failures: unknown[] = [];

    for (const [event, listener] of [
      ["request", attachedRequestListener],
      ["close", attachedCloseListener],
      ["listening", attachedListeningListener],
    ] as const)
      if (listener)
        try {
          nativeApply(nativeEventEmitterRemoveListener, server, [event, listener]);
        } catch (cause) {
          failures.push(cause);
        }

    return failures;
  }

  function throwAttachmentFailure(cause: unknown): never {
    throw aggregateFailures(
      [cause, ...removeAttachedListeners()],
      "Node HTTP attachment setup did not clean up",
    );
  }

  const transport: NativeHttpTransport = {
    beginClose(): void {
      if (attachedHost) {
        fenceRequests();
        serverClose ??= frameworkServerClose;

        if (!frameworkCloseStarted) {
          frameworkCloseStarted = true;

          try {
            attachedHost.startFrameworkClose();
          } catch (cause) {
            failFrameworkClose(cause);
            throw cause;
          }
        }

        settleTransportDrain();
        return;
      }

      if (!acceptingRequests) return;

      fenceRequests();
      serverClose = closeHttpServer(server, nativeClose);
      void serverClose.catch(() => undefined);
      settleTransportDrain();
    },

    drain(): Promise<void> {
      if (transportDrain) return transportDrain;

      transportDrain = new Promise<void>((resolve, reject) => {
        resolveTransportDrain = resolve;
        rejectTransportDrain = reject;
      });
      settleTransportDrain();

      return transportDrain;
    },
  };

  const onNodeRequest = (incoming: IncomingMessage, outgoing: ServerResponse): void => {
    activeRequests++;

    const request = attachedHost
      ? handleNodeFrameworkRequest(incoming, outgoing, acceptingRequests)
      : expressApp
        ? handleNodeFrameworkRequest(incoming, outgoing, acceptingRequests, expressApp)
        : handleRequest(incoming, outgoing, acceptingRequests);

    void request
      .catch((cause: unknown) => {
        retainTransportFailure(cause);
      })
      .finally(() => {
        activeRequests--;
        settleTransportDrain();
      });
  };

  if (attachedHost) {
    server = attachedHost.server;
    nativeClose = server.close;
    attachedListeningListener = () => {
      frameworkServerEverListened = true;

      if (frameworkServerCloseSettled && !frameworkServerCloseObserved)
        failFrameworkClose(
          new TypeError("The Node HTTP server listened again after framework shutdown"),
        );
    };
    attachedCloseListener = () => {
      if (frameworkServerEverListened) frameworkServerCloseObserved = true;

      if (server.listening) {
        failFrameworkClose(
          new TypeError("The Node HTTP server emitted close while still listening"),
        );
      } else if (frameworkServerEverListened) {
        confirmFrameworkServerClosed();
      }
    };
    attachedRequestListener = onNodeRequest;
  } else {
    server = createServer(options, onNodeRequest);
    nativeClose = server.close;
  }

  registerNativeHttpTransport(resource, transport);

  if (attachedHost) {
    attachedNodeHttpServers.add(server);

    try {
      nativeApply(nativeEventEmitterOn, server, ["listening", attachedListeningListener]);
      nativeApply(nativeEventEmitterOn, server, ["close", attachedCloseListener]);
      nativeApply(nativeEventEmitterPrependListener, server, ["request", attachedRequestListener]);
    } catch (cause) {
      recordFrameworkCloseFailure(cause);
      throwAttachmentFailure(cause);
    }
  }

  const requestOwner = expressApp ? "Express" : "Native framework";
  const handle: NodeHttpRequestHandler = (incoming, outgoing, next, onClaim) => {
    const state = nativeRequests.get(incoming);

    if (!state) {
      next(
        new TypeError(
          requestOwner + " middleware received a request outside its Node host listener",
        ),
      );
      return;
    }

    if (state.outgoing !== outgoing || state.transport !== transport) {
      const cause = new TypeError(
        requestOwner + " middleware received a request from another Node host",
      );

      state.dispatchFailed = true;
      state.dispatchFailure = cause;
      retainTransportFailure(cause);
      next(cause);
      return;
    }

    if (state.middlewareCalled) {
      const cause = new TypeError(
        requestOwner + " native middleware was invoked more than once for a request",
      );

      state.dispatchFailed = true;
      state.dispatchFailure = cause;
      retainTransportFailure(cause);
      next(cause);
      return;
    }

    state.middlewareCalled = true;

    if (outgoing.headersSent || outgoing.destroyed || outgoing.writableEnded) {
      const cause = new TypeError(
        requestOwner + " Hosting middleware ran after the response had started",
      );

      state.dispatchFailed = true;
      state.dispatchFailure = cause;
      retainTransportFailure(cause);
      state.forwarded = true;
      next(cause);
      return;
    }

    if (!state.admittedAtDispatch || !acceptingRequests) {
      state.dispatchCompletion = writeEmptyResponse(
        incoming,
        outgoing,
        undefined,
        () => cleanupNodeFrameworkIncoming(state, true),
        state.outgoingClosed,
        503,
      ).catch((cause: unknown) => {
        state.dispatchFailed = true;
        state.dispatchFailure = cause;
        retainTransportFailure(cause);

        if (!outgoing.destroyed) outgoing.destroy(asError(cause));
      });
      return;
    }

    try {
      const webRequest = createNodeFrameworkWebRequest(
        incoming,
        state.abortController.signal,
        state,
        requestOwner,
      );

      state.incomingRequestBody = webRequest.body;

      admitNativeHttpRequest(resource, webRequest, transport);

      const dispatch = dispatchNativeHttpRequest(resource, webRequest, async (response, use) => {
        if (response === undefined) {
          state.handedOff = true;
          state.forwarded = true;
          next();
          return;
        }

        const body = use.enrollResponseBody(response);
        let closeAfterResponse = false;

        if (onClaim) {
          try {
            state.forwarded = true;
            closeAfterResponse = onClaim() === "close";
          } catch (cause) {
            if (body !== null)
              try {
                await use.cancelResponseBody(response, cause);
              } catch (cleanupFailure) {
                throw aggregateFailures(
                  [cause, cleanupFailure],
                  "Native HTTP response claim failed and its body did not cancel",
                );
              }

            throw cause;
          }
        }

        await writeResponse(
          incoming,
          outgoing,
          webRequest,
          response,
          body,
          state.abortController.signal,
          state.incomingRequestBody,
          () => cleanupNodeFrameworkIncoming(state),
          state.outgoingClosed,
          closeAfterResponse,
        );
      });

      state.dispatchCompletion = dispatch
        .then(
          () => undefined,
          (cause: unknown) => {
            state.dispatchFailed = true;
            state.dispatchFailure = cause;
            retainTransportFailure(cause);

            if (state.forwarded) throw cause;

            state.forwarded = true;
            next(nativeFrameworkError(cause, requestOwner));
          },
        )
        .catch((cause: unknown) => {
          if (!state.dispatchFailed) state.dispatchFailure = cause;
          state.dispatchFailed = true;
          retainTransportFailure(cause);

          if (!outgoing.destroyed) outgoing.destroy(asError(cause));
        });
    } catch (cause) {
      state.dispatchFailed = true;
      state.dispatchFailure = cause;
      retainTransportFailure(cause);
      state.forwarded = true;
      next(nativeFrameworkError(cause, requestOwner));
    }
  };

  function frameworkState(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
  ): NativeHttpRequestState {
    const state = nativeRequests.get(incoming);

    if (!state || state.outgoing !== outgoing || state.transport !== transport)
      throw new TypeError("The framework request pair is outside its attached Node host");

    return state;
  }

  function observeFrameworkInvocation(state: NativeHttpRequestState): void {
    const use = state.frameworkUse;
    const outcome = state.frameworkOutcome;

    if (!use || !outcome || outcome.kind === "invoking" || state.frameworkObserved) return;

    state.frameworkObserved = true;

    if (outcome.kind === "promise") use.observeOriginalFetch(outcome.original);
    else if (outcome.kind === "threw")
      void use.rejectFinalFetch(outcome.cause).catch(() => undefined);
  }

  function runFetch(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    invoke: () => Response | Promise<Response>,
    nativeView: (response: Response) => Promise<Response>,
  ): void {
    const state = frameworkState(incoming, outgoing);

    if (state.frameworkDelivery)
      throw new TypeError("The Node framework invocation was started more than once");

    if (!state.admittedAtDispatch) return;

    state.frameworkOutcome = { kind: "invoking" };
    state.frameworkDelivery = deliverFrameworkFetch(state, invoke, nativeView);

    void state.frameworkDelivery.catch((cause: unknown) => {
      state.responseFailure = cause;
      state.responseFailureSet = true;
      retainTransportFailure(cause);

      if (!outgoing.destroyed) outgoing.destroy(asError(cause));
    });
  }

  function dispatchFetch(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    view: NodeFrameworkRequestView,
  ): Promise<Response | undefined> {
    const state = frameworkState(incoming, outgoing);
    const originalDelivery = state.frameworkDelivery;

    if (!originalDelivery)
      return Promise.reject(new TypeError("The actual Node framework invocation is unavailable"));

    if (state.middlewareCalled)
      return Promise.reject(new TypeError("The native framework middleware ran more than once"));

    state.middlewareCalled = true;

    if (!acceptingRequests || !state.admittedAtDispatch)
      return Promise.reject(new TypeError("The native Node host is closing"));

    if (outgoing.headersSent || outgoing.destroyed || outgoing.writableEnded)
      return Promise.reject(new TypeError("Hosting middleware ran after the response had started"));

    let resolveResponse!: (response: Response | undefined) => void;
    let rejectResponse!: (cause: unknown) => void;
    const responseReady = new Promise<Response | undefined>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });

    try {
      const request = createNodeFrameworkWebRequest(
        incoming,
        state.abortController.signal,
        state,
        "H3",
        view,
      );

      state.webRequest = request;
      state.incomingRequestBody = request.body;
      admitNativeHttpRequest(resource, request, transport);

      const dispatch = dispatchNativeHttpRequest(
        resource,
        request,
        async (response, use) => {
          if (response === undefined) {
            state.handedOff = true;
            state.forwarded = true;
            resolveResponse(undefined);
          } else {
            use.enrollResponseBody(response);
            const fetchUse = state.frameworkUse;

            if (!fetchUse) throw new TypeError("The original Node framework use was not bound");

            const projected = await fetchUse.projectOriginalResponse(response);

            state.forwarded = true;
            resolveResponse(projected);
          }

          await originalDelivery;
        },
        {
          originalDelivery,
          bind(use): void {
            state.frameworkUse = use;
            observeFrameworkInvocation(state);
          },
        },
      );

      state.dispatchCompletion = dispatch.catch((cause: unknown) => {
        state.dispatchFailed = true;
        state.dispatchFailure = cause;
        retainTransportFailure(cause);
        rejectResponse(cause);
      });
    } catch (cause) {
      state.dispatchFailed = true;
      state.dispatchFailure = cause;
      retainTransportFailure(cause);
      rejectResponse(cause);
    }

    return responseReady;
  }

  async function deliverFrameworkFetch(
    state: NativeHttpRequestState,
    invoke: () => Response | Promise<Response>,
    nativeView: (response: Response) => Promise<Response>,
  ): Promise<void> {
    // Bind this actual driver operation before entering middleware that acquires its Runtime use.
    await undefined;

    let published = false;

    try {
      let result: Response | Promise<Response>;

      try {
        result = invoke();
        state.frameworkOutcome =
          typeof (result as Promise<Response>)?.then === "function"
            ? { kind: "promise", original: result as Promise<Response> }
            : { kind: "response", response: result as Response };
      } catch (cause) {
        state.frameworkOutcome = { kind: "threw", cause };
        throw cause;
      } finally {
        observeFrameworkInvocation(state);
      }

      const selected = await result;
      const normalized = await nativeView(selected);
      const use = state.frameworkUse;
      const response = use ? await use.publishFinalResponse(selected, normalized) : normalized;

      published = true;
      const body = nativeApply(
        nativeResponseBodyGetter,
        response,
        [],
      ) as ReadableStream<Uint8Array> | null;

      await writeResponse(
        state.incoming,
        state.outgoing,
        state.webRequest ?? { method: state.incoming.method ?? "GET" },
        response,
        body,
        state.abortController.signal,
        state.incomingRequestBody,
        () => cleanupNodeFrameworkIncoming(state),
        state.outgoingClosed,
      );
    } catch (cause) {
      const failures: unknown[] = [cause];

      if (state.frameworkUse && !published) {
        try {
          await state.frameworkUse.rejectFinalFetch(cause);
        } catch (cleanupFailure) {
          if (!failures.some((failure) => Object.is(failure, cleanupFailure)))
            failures.push(cleanupFailure);
        }
      }

      if (!state.outgoing.destroyed) state.outgoing.destroy(asError(cause));

      for (const operation of [state.outgoingClosed, cleanupNodeFrameworkIncoming(state, true)]) {
        try {
          await operation;
        } catch (cleanupFailure) {
          if (!failures.some((failure) => Object.is(failure, cleanupFailure)))
            failures.push(cleanupFailure);
        }
      }

      throw aggregateFailures(failures, "Node framework response delivery did not clean up");
    }
  }

  if (expressApp) {
    const middleware: ExpressNativeMiddleware = (incoming, outgoing, next) =>
      handle(incoming, outgoing, next);

    try {
      expressApp.use(middleware);
    } catch (cause) {
      transport.beginClose();
      void transport.drain().catch(() => undefined);
      throw cause;
    }
  }

  if (attachedHost)
    return Object.freeze({
      handle,
      runFetch,
      dispatchFetch,
      beginClose(): void {
        fenceRequests();
      },
      close(): Promise<void> {
        return resource.close();
      },
      afterFrameworkClose(): void {
        if (frameworkServerCloseSettled || supplementalNativeServerClose) return;

        if (server.listening) {
          const cause = new TypeError(
            "The Node HTTP server is still listening after framework close",
          );

          recordFrameworkCloseFailure(cause);
          throw cause;
        }

        if (acceptingRequests) {
          const cause = new TypeError("Framework close completed before the Hosting request fence");

          recordFrameworkCloseFailure(cause);
          throw cause;
        }

        if (!frameworkServerEverListened) {
          supplementalNativeServerClose = closeHttpServer(server, nativeNodeServerClose);
          void supplementalNativeServerClose.then(
            () => confirmFrameworkServerClosed(),
            (cause: unknown) => recordFrameworkCloseFailure(cause),
          );
          return;
        }

        if (frameworkServerCloseObserved) {
          confirmFrameworkServerClosed();
          return;
        }

        const cause = new TypeError(
          "Framework close completed without native Node HTTP close evidence",
        );

        recordFrameworkCloseFailure(cause);
        throw cause;
      },
      failFrameworkClose(cause: unknown): void {
        recordFrameworkCloseFailure(cause);
      },
    });

  return Object.freeze({
    server,

    close(): Promise<void> {
      if (closePromise) return closePromise;

      let resolveClose!: () => void;
      let rejectClose!: (cause: unknown) => void;

      closePromise = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      const resourceClose = callForClose(() => resource.close());
      const beginTransportClose = callForClose(() => transport.beginClose());
      const actualTransportDrain = callForClose(() => transport.drain());

      void Promise.allSettled([resourceClose, beginTransportClose, actualTransportDrain]).then(
        (results) => {
          const failures: unknown[] = [];

          for (const result of results)
            if (
              result.status === "rejected" &&
              !failures.some((failure) => Object.is(failure, result.reason))
            )
              failures.push(result.reason);

          if (failures.length === 1) rejectClose(failures[0]);
          else if (failures.length > 1)
            rejectClose(
              new AggregateError(failures, "Node native HTTP host could not close cleanly"),
            );
          else resolveClose();
        },
      );

      return closePromise;
    },
  });

  async function handleNodeFrameworkRequest(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    admittedAtDispatch: boolean,
    app?: ExpressApplication,
  ): Promise<void> {
    const requestOwner = app ? "Express" : "Native framework";
    const state: NativeHttpRequestState = {
      incoming,
      outgoing,
      transport,
      admittedAtDispatch,
      abortController: new AbortController(),
      incomingClosed: waitForClose(incoming),
      outgoingClosed: waitForClose(outgoing),
      middlewareCalled: false,
      forwarded: false,
      handedOff: false,
      dispatchFailed: false,
      responseFailureSet: false,
    };

    nativeRequests.set(incoming, state);

    const onIncomingClose = (): void => {
      if (!incoming.complete) abortRequest(state, "The client closed an incomplete HTTP request");
    };
    const onIncomingError = (cause: Error): void => {
      if (!state.responseFailureSet) {
        state.responseFailure = cause;
        state.responseFailureSet = true;
      }

      retainTransportFailure(cause);
      state.abortController.abort(cause);
    };
    const onOutgoingClose = (): void => {
      if (!outgoing.writableFinished)
        abortRequest(state, "The client closed the HTTP response before it finished");
    };
    const onOutgoingError = (cause: Error): void => {
      if (!state.responseFailureSet) {
        state.responseFailure = cause;
        state.responseFailureSet = true;
      }

      retainTransportFailure(cause);
      state.abortController.abort(cause);
    };

    incoming.once("close", onIncomingClose);
    incoming.on("error", onIncomingError);
    outgoing.once("close", onOutgoingClose);
    outgoing.on("error", onOutgoingError);

    try {
      if (!admittedAtDispatch) {
        try {
          await writeEmptyResponse(
            incoming,
            outgoing,
            undefined,
            () => cleanupNodeFrameworkIncoming(state),
            state.outgoingClosed,
            503,
          );
        } catch (cause) {
          const failures: unknown[] = [cause];

          if (!outgoing.destroyed && !outgoing.writableFinished) {
            try {
              outgoing.destroy(asError(cause));
            } catch (destroyFailure) {
              failures.push(destroyFailure);
            }
          }

          try {
            await state.outgoingClosed;
          } catch (closeFailure) {
            if (!failures.some((failure) => Object.is(failure, closeFailure)))
              failures.push(closeFailure);
          }

          throw aggregateFailures(failures, requestOwner + " request did not clean up");
        }

        return;
      }

      if (app) {
        try {
          Reflect.apply(app, undefined, [incoming, outgoing]);
        } catch (cause) {
          if (!state.responseFailureSet) {
            state.responseFailure = cause;
            state.responseFailureSet = true;
          }

          retainTransportFailure(cause);

          if (!outgoing.destroyed) outgoing.destroy(asError(cause));
        }
      }

      await state.outgoingClosed;

      const failures: unknown[] = [];

      try {
        await state.frameworkDelivery;
      } catch (cause) {
        failures.push(cause);
      }

      for (const operation of [state.dispatchCompletion, state.frameworkUse?.payloadCleanup]) {
        if (!operation) continue;

        try {
          await operation;
        } catch (cause) {
          if (!failures.some((failure) => Object.is(failure, cause))) failures.push(cause);
        }
      }

      if (!outgoing.writableFinished) {
        if (state.responseFailureSet) failures.push(state.responseFailure);
        else if (state.dispatchFailed) failures.push(state.dispatchFailure);
        else failures.push(new Error(requestOwner + " response transport closed before finishing"));
      }

      try {
        await cleanupNodeFrameworkIncoming(state, true);
      } catch (cause) {
        if (!failures.some((failure) => Object.is(failure, cause))) failures.push(cause);
      }

      if (failures.length > 0)
        throw aggregateFailures(failures, requestOwner + " request did not clean up");
    } finally {
      incoming.off("close", onIncomingClose);
      incoming.off("error", onIncomingError);
      outgoing.off("close", onOutgoingClose);
      outgoing.off("error", onOutgoingError);
      nativeRequests.delete(incoming);
    }

    function abortRequest(current: NativeHttpRequestState, message: string): void {
      if (!current.abortController.signal.aborted)
        current.abortController.abort(new Error(message));
    }
  }

  function cleanupNodeFrameworkIncoming(
    state: NativeHttpRequestState,
    afterFrameworkResponse = false,
  ): Promise<void> {
    if (!state.incomingCleanup) {
      state.incomingCleanup = Promise.resolve().then(() =>
        finishIncomingRequest(
          state.incoming,
          state.handedOff || (afterFrameworkResponse && !state.dispatchFailed)
            ? undefined
            : state.incomingRequestBody,
          state.incomingClosed,
        ),
      );
    }

    return state.incomingCleanup;
  }

  async function handleRequest(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    admittedAtDispatch: boolean,
  ): Promise<void> {
    const abortController = new AbortController();
    const incomingClosed = waitForClose(incoming);
    const outgoingClosed = waitForClose(outgoing);
    let responseFailure: unknown;
    let webRequest: Request | undefined;
    let incomingRequestBody: Request["body"] | undefined;
    let requestConstructionFailed = false;
    let dispatchStarted = false;
    let incomingCleanup: Promise<void> | undefined;

    const cleanupIncoming = (): Promise<void> => {
      if (!incomingCleanup) {
        incomingCleanup = Promise.resolve().then(() =>
          finishIncomingRequest(incoming, incomingRequestBody, incomingClosed),
        );
      }

      return incomingCleanup;
    };

    const onIncomingClose = (): void => {
      if (!incoming.complete) abortRequest("The client closed an incomplete HTTP request");
    };
    const onIncomingError = (cause: Error): void => {
      responseFailure ??= cause;
      abortController.abort(cause);
    };
    const onOutgoingClose = (): void => {
      if (!outgoing.writableFinished)
        abortRequest("The client closed the HTTP response before it finished");
    };
    const onOutgoingError = (cause: Error): void => {
      responseFailure ??= cause;
      abortController.abort(cause);
    };
    const abortRequest = (message: string): void => {
      if (!abortController.signal.aborted) abortController.abort(new Error(message));
    };

    incoming.once("close", onIncomingClose);
    incoming.on("error", onIncomingError);
    outgoing.once("close", onOutgoingClose);
    outgoing.on("error", onOutgoingError);

    try {
      try {
        webRequest = createWebRequest(incoming, abortController.signal);
        incomingRequestBody = webRequest.body;
      } catch (cause) {
        requestConstructionFailed = true;
        throw cause;
      }

      if (!admittedAtDispatch) {
        await writeEmptyResponse(
          incoming,
          outgoing,
          incomingRequestBody,
          cleanupIncoming,
          outgoingClosed,
          503,
        );
        return;
      }

      dispatchStarted = true;
      admitNativeHttpRequest(resource, webRequest, transport);

      await dispatchNativeHttpRequest(resource, webRequest, async (response, use) => {
        if (response === undefined) {
          await writeEmptyResponse(
            incoming,
            outgoing,
            incomingRequestBody,
            cleanupIncoming,
            outgoingClosed,
            404,
          );
          return;
        }

        const body = use.enrollResponseBody(response);

        await writeResponse(
          incoming,
          outgoing,
          webRequest!,
          response,
          body,
          abortController.signal,
          incomingRequestBody,
          cleanupIncoming,
          outgoingClosed,
        );
      });
    } catch (cause) {
      if (dispatchStarted) retainTransportFailure(cause);

      if (outgoing.destroyed && outgoing.writableFinished) {
        await cleanupIncoming();
        return;
      }

      const status = !acceptingRequests
        ? 503
        : requestConstructionFailed
          ? 400
          : responseFailure
            ? 502
            : 500;

      await writeFailureResponse(
        incoming,
        outgoing,
        incomingRequestBody,
        cleanupIncoming,
        outgoingClosed,
        status,
        cause,
      );
    } finally {
      incoming.off("close", onIncomingClose);
      incoming.off("error", onIncomingError);
      outgoing.off("close", onOutgoingClose);
      outgoing.off("error", onOutgoingError);
    }
  }

  function fenceRequests(): void {
    if (!acceptingRequests) return;

    acceptingRequests = false;
    settleTransportDrain();
  }

  function confirmFrameworkServerClosed(): void {
    if (frameworkServerCloseSettled) return;

    frameworkServerCloseSettled = true;
    resolveFrameworkServerClose();
    settleTransportDrain();
  }

  function failFrameworkClose(cause: unknown): void {
    recordFrameworkCloseFailure(cause);
  }

  function recordFrameworkCloseFailure(cause: unknown): void {
    retainTransportFailure(cause);

    if (!frameworkServerCloseSettled) {
      frameworkServerCloseSettled = true;
      rejectFrameworkServerClose(cause);
    }

    settleTransportDrain();
  }

  function settleTransportDrain(): void {
    if (
      transportDrainSettled ||
      acceptingRequests ||
      activeRequests !== 0 ||
      !serverClose ||
      !resolveTransportDrain ||
      !rejectTransportDrain
    )
      return;

    transportDrainSettled = true;
    void serverClose.then(() => {
      if (transportFailures.length === 1) rejectTransportDrain!(transportFailures[0]);
      else if (transportFailures.length > 1)
        rejectTransportDrain!(
          new AggregateError(transportFailures, "Node native HTTP requests did not clean up"),
        );
      else resolveTransportDrain!();
    }, rejectTransportDrain);
  }

  function retainTransportFailure(cause: unknown): void {
    if (!transportFailures.some((failure) => Object.is(failure, cause)))
      transportFailures.push(cause);
  }
}

function createWebRequest(incoming: IncomingMessage, signal: AbortSignal): Request {
  return createWebRequestWithBody(incoming, signal, (method) =>
    method === "GET" || method === "HEAD" ? null : createIncomingWebBody(incoming),
  );
}

function createIncomingWebBody(incoming: IncomingMessage): ReadableStream<Uint8Array<ArrayBuffer>> {
  let reader: NodeReadableStreamDefaultReader<unknown> | undefined;

  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller): Promise<void> {
        let currentReader: NodeReadableStreamDefaultReader<unknown> | undefined;

        try {
          currentReader = reader ?? (reader = Readable.toWeb(incoming).getReader());
          const part = await currentReader.read();

          if (part.done) {
            controller.close();

            if (reader === currentReader) {
              reader = undefined;
              currentReader.releaseLock();
            }
          } else controller.enqueue(copyIncomingChunk(part.value));
        } catch (cause) {
          if (currentReader && reader === currentReader) {
            reader = undefined;

            try {
              currentReader.releaseLock();
            } catch (releaseFailure) {
              controller.error(
                aggregateFailures(
                  [cause, releaseFailure],
                  "Incoming HTTP request body read did not clean up",
                ),
              );
              return;
            }
          }

          controller.error(cause);
        }
      },

      cancel(reason): Promise<void> | void {
        if (reader) {
          const currentReader = reader;

          reader = undefined;

          return currentReader.cancel(reason).then(
            () => currentReader.releaseLock(),
            (cause: unknown) => {
              try {
                currentReader.releaseLock();
              } catch (releaseFailure) {
                throw aggregateFailures(
                  [cause, releaseFailure],
                  "Incoming HTTP request body cancellation did not clean up",
                );
              }

              throw cause;
            },
          );
        }

        incoming.destroy(reason instanceof Error ? reason : undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

function createNodeFrameworkWebRequest(
  incoming: IncomingMessage,
  signal: AbortSignal,
  state: NativeHttpRequestState,
  requestOwner: string,
  view?: NodeFrameworkRequestView,
): Request {
  const bodyOwner = requestOwner === "Express" ? "Express application" : "native framework";

  return createWebRequestWithBody(
    incoming,
    signal,
    (method) => {
      if (method === "GET" || method === "HEAD") return null;

      // A zero watermark waits for a reader request before adapting the native stream.
      return new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          async pull(controller): Promise<void> {
            if (state.handedOff) {
              controller.error(new TypeError("The " + bodyOwner + " owns this request body"));
              return;
            }

            const reader = state.incomingReader ?? Readable.toWeb(incoming).getReader();

            state.incomingReader = reader;

            try {
              const part = await reader.read();

              if (part.done) {
                controller.close();

                if (state.incomingReader === reader) {
                  state.incomingReader = undefined;
                  reader.releaseLock();
                }
              } else controller.enqueue(copyIncomingChunk(part.value));
            } catch (cause) {
              if (state.incomingReader === reader) {
                state.incomingReader = undefined;

                try {
                  reader.releaseLock();
                } catch (releaseFailure) {
                  controller.error(
                    aggregateFailures(
                      [cause, releaseFailure],
                      requestOwner + " request body read did not clean up",
                    ),
                  );
                  return;
                }
              }

              controller.error(cause);
            }
          },

          cancel(reason): Promise<void> | void {
            if (state.handedOff) return;

            if (state.incomingReader) {
              const reader = state.incomingReader;

              state.incomingReader = undefined;

              return reader.cancel(reason).then(
                () => reader.releaseLock(),
                (cause: unknown) => {
                  try {
                    reader.releaseLock();
                  } catch (releaseFailure) {
                    throw aggregateFailures(
                      [cause, releaseFailure],
                      requestOwner + " request body cancellation did not clean up",
                    );
                  }

                  throw cause;
                },
              );
            }

            incoming.destroy(reason instanceof Error ? reason : undefined);
          },
        },
        { highWaterMark: 0 },
      );
    },
    view,
  );
}

function copyIncomingChunk(value: unknown): Uint8Array<ArrayBuffer> {
  if (!(value instanceof Uint8Array))
    throw new TypeError("Native HTTP request bodies must yield Uint8Array chunks");

  const buffer = value.buffer;

  if (buffer instanceof ArrayBuffer)
    return new Uint8Array(buffer, value.byteOffset, value.byteLength);

  const bytes = new Uint8Array(value.byteLength);

  bytes.set(value);
  return bytes;
}

function createWebRequestWithBody(
  incoming: IncomingMessage,
  signal: AbortSignal,
  createBody: (method: string) => Request["body"],
  view?: NodeFrameworkRequestView,
): Request {
  const method = incoming.method ?? "GET";
  const url = new URL(view ? "/" : (incoming.url ?? "/"), `http://${requestAuthority(incoming)}`);
  const headers = view ? new Headers(view.headers) : new Headers();

  if (view) {
    url.pathname = view.pathname;
    url.search = view.search;
  }

  for (const [name, value] of view ? [] : Object.entries(incoming.headers)) {
    if (value === undefined) continue;

    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }

  const body = createBody(method);
  const init: RequestInit & { readonly duplex: "half" } = {
    method,
    headers,
    body,
    signal,
    duplex: "half",
  };

  return new Request(url, init);
}

function nativeFrameworkError(cause: unknown, owner: string): unknown {
  if (cause instanceof Error) return cause;

  const message =
    owner === "Express"
      ? "Express Hosting middleware failed"
      : "Native framework middleware failed";

  return new Error(message, { cause });
}

function requestAuthority(incoming: IncomingMessage): string {
  const host = incoming.headers.host;
  const authority = Array.isArray(host) ? host[0] : host;

  if (authority) return authority;

  const address = incoming.socket.localAddress;
  const port = incoming.socket.localPort;

  if (address && address.includes(":")) return `[${address}]:${port ?? 80}`;

  return `${address ?? "localhost"}:${port ?? 80}`;
}

async function writeResponse(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  request: Pick<Request, "method">,
  response: Response,
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  incomingRequestBody: Request["body"] | undefined,
  cleanupIncoming: () => Promise<void>,
  outgoingClosed: Promise<void>,
  closeAfterResponse = false,
): Promise<void> {
  const status = nativeApply(nativeResponseStatusGetter, response, []) as number;
  const statusText = nativeApply(nativeResponseStatusTextGetter, response, []) as string;
  const headers = nativeApply(nativeResponseHeadersGetter, response, []) as Headers;
  const canWriteBody = request.method !== "HEAD" && status !== 204 && status !== 304;
  const reader =
    body === null
      ? undefined
      : (nativeApply(
          nativeReadableStreamGetReader,
          body,
          [],
        ) as ReadableStreamDefaultReader<Uint8Array>);
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  let cancellationRequested = false;
  let readerCanReleaseLock = false;

  try {
    if (outgoing.writableEnded) {
      if (reader) {
        cancellationRequested = true;
        await nativeApply(nativeDefaultReaderCancel, reader, ["The native response already ended"]);
        readerCanReleaseLock = true;
      }

      await outgoingClosed;
      await cleanupIncoming();
      return;
    }

    if (!outgoing.headersSent) {
      outgoing.statusCode = status;
      if (statusText) outgoing.statusMessage = statusText;
      writeResponseHeaders(outgoing, headers);

      if (closeAfterResponse || mustCloseIncoming(incoming, incomingRequestBody))
        outgoing.setHeader("connection", "close");

      outgoing.writeHead(status);
    }

    if (reader && !canWriteBody) {
      cancellationRequested = true;
      await nativeApply(nativeDefaultReaderCancel, reader, ["HTTP response has no body"]);
      readerCanReleaseLock = true;
    }

    if (reader && canWriteBody) {
      while (true) {
        pendingRead = nativeApply(nativeDefaultReaderRead, reader, []) as Promise<
          ReadableStreamReadResult<Uint8Array>
        >;
        const part = await readWithAbort(pendingRead, signal);

        pendingRead = undefined;

        if (part.done) {
          readerCanReleaseLock = true;
          break;
        }

        if (!(part.value instanceof Uint8Array))
          throw new TypeError("Native HTTP response bodies must yield Uint8Array chunks");

        if (!outgoing.write(part.value)) await waitForDrain(outgoing, signal);
      }
    }

    await endAndWaitForClose(outgoing, outgoingClosed);
    await cleanupIncoming();
  } catch (cause) {
    const failures: unknown[] = [cause];
    const cleanup: Promise<unknown>[] = [];

    if (reader && !readerCanReleaseLock && !cancellationRequested) {
      cancellationRequested = true;
      cleanup.push(
        callPromise(
          () => nativeApply(nativeDefaultReaderCancel, reader, [cause]) as Promise<void>,
        ).then(() => {
          readerCanReleaseLock = true;
        }),
      );
    }

    if (pendingRead)
      cleanup.push(
        pendingRead.then((part) => {
          if (part.done) readerCanReleaseLock = true;
          return part;
        }),
      );

    if (!outgoing.destroyed) outgoing.destroy(asError(cause));

    cleanup.push(
      outgoingClosed.then(() => {
        if (!outgoing.writableFinished)
          throw new Error("HTTP response transport closed before its response finished");
      }),
      cleanupIncoming(),
    );

    const cleanupResults = await Promise.allSettled(cleanup);

    for (const result of cleanupResults)
      if (
        result.status === "rejected" &&
        !failures.some((failure) => Object.is(failure, result.reason))
      )
        failures.push(result.reason);

    throw aggregateFailures(failures, "Native HTTP response delivery did not clean up");
  } finally {
    if (readerCanReleaseLock && reader) nativeApply(nativeDefaultReaderReleaseLock, reader, []);
  }
}

function writeResponseHeaders(outgoing: ServerResponse, headers: Headers): void {
  const setCookies = nativeApply(nativeHeadersGetSetCookie, headers, []) as string[];

  nativeApply(nativeHeadersForEach, headers, [
    (value: string, name: string): void => {
      if (name !== "set-cookie") outgoing.setHeader(name, value);
    },
  ]);

  if (setCookies.length > 0) outgoing.setHeader("set-cookie", setCookies);
}

async function writeEmptyResponse(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  incomingRequestBody: Request["body"] | undefined,
  cleanupIncoming: () => Promise<void>,
  outgoingClosed: Promise<void>,
  status: number,
): Promise<void> {
  const failures: unknown[] = [];

  if (outgoing.destroyed) {
    failures.push(new Error("HTTP response transport closed before an empty response was written"));
  } else {
    try {
      if (mustCloseIncoming(incoming, incomingRequestBody))
        outgoing.setHeader("connection", "close");

      outgoing.statusCode = status;
      outgoing.writeHead(status);
      await endAndWaitForClose(outgoing, outgoingClosed);
    } catch (cause) {
      failures.push(cause);
    }
  }

  try {
    await cleanupIncoming();
  } catch (cause) {
    if (!failures.some((failure) => Object.is(failure, cause))) failures.push(cause);
  }

  if (failures.length > 0)
    throw aggregateFailures(failures, "Empty HTTP response did not clean up");
}

async function writeFailureResponse(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  incomingRequestBody: Request["body"] | undefined,
  cleanupIncoming: () => Promise<void>,
  outgoingClosed: Promise<void>,
  status: number,
  cause: unknown,
): Promise<void> {
  const failures: unknown[] = [];

  if (outgoing.headersSent || outgoing.destroyed) {
    if (!outgoing.destroyed) {
      try {
        outgoing.destroy(asError(cause));
      } catch (destroyFailure) {
        failures.push(destroyFailure);
      }
    }

    try {
      await outgoingClosed;
    } catch (closeFailure) {
      failures.push(closeFailure);
    }

    try {
      await cleanupIncoming();
    } catch (cleanupFailure) {
      if (!failures.some((failure) => Object.is(failure, cleanupFailure)))
        failures.push(cleanupFailure);
    }

    if (failures.length > 0)
      throw aggregateFailures(failures, "Failed HTTP response did not clean up");

    return;
  }

  try {
    if (mustCloseIncoming(incoming, incomingRequestBody)) outgoing.setHeader("connection", "close");

    outgoing.statusCode = status;
    outgoing.writeHead(status);
    await endAndWaitForClose(outgoing, outgoingClosed);
  } catch (responseFailure) {
    failures.push(responseFailure);
  }

  try {
    await cleanupIncoming();
  } catch (cleanupFailure) {
    if (!failures.some((failure) => Object.is(failure, cleanupFailure)))
      failures.push(cleanupFailure);
  }

  if (failures.length > 0)
    throw aggregateFailures(failures, "Failure HTTP response did not clean up");
}

function mustCloseIncoming(
  incoming: IncomingMessage,
  incomingRequestBody: Request["body"] | undefined,
): boolean {
  return !incoming.complete || (!incoming.readableEnded && incomingRequestBody?.locked === true);
}

async function finishIncomingRequest(
  incoming: IncomingMessage,
  incomingRequestBody: Request["body"] | undefined,
  incomingClosed: Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];

  if (!incoming.destroyed && !incoming.readableEnded) {
    if (!incoming.complete) {
      incoming.destroy();
    } else if (incomingRequestBody) {
      if (incomingRequestBody.locked) {
        incoming.destroy();
      } else {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

        try {
          reader = incomingRequestBody.getReader();

          while (true) {
            const part = await reader.read();

            if (part.done) break;
          }
        } catch (cause) {
          failures.push(cause);
        }

        if (reader) {
          try {
            reader.releaseLock();
          } catch (cause) {
            failures.push(cause);
          }
        }

        if (failures.length > 0 && !incoming.destroyed) incoming.destroy();
      }
    } else {
      try {
        incoming.resume();
      } catch (cause) {
        failures.push(cause);

        if (!incoming.destroyed) incoming.destroy();
      }
    }
  }

  try {
    await incomingClosed;
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length > 0)
    throw aggregateFailures(failures, "Incoming HTTP request body did not clean up");
}

function endAndWaitForClose(
  outgoing: ServerResponse,
  outgoingClosed: Promise<void>,
): Promise<void> {
  if (outgoing.destroyed) return Promise.reject(new Error("HTTP response transport is closed"));

  outgoing.end();

  return outgoingClosed.then(() => {
    if (!outgoing.writableFinished)
      throw new Error("HTTP response transport closed before its response finished");
  });
}

function waitForClose(stream: IncomingMessage | ServerResponse): Promise<void> {
  return new Promise((resolve) => stream.once("close", () => resolve()));
}

function waitForDrain(outgoing: ServerResponse, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }

    if (outgoing.destroyed) {
      reject(new Error("HTTP response transport closed before it drained"));
      return;
    }

    const cleanup = (): void => {
      outgoing.off("drain", onDrain);
      outgoing.off("close", onClose);
      outgoing.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (cause?: unknown): void => {
      cleanup();

      if (cause === undefined) resolve();
      else reject(cause);
    };
    const onDrain = (): void => finish();
    const onClose = (): void => finish(new Error("HTTP response transport closed before drain"));
    const onError = (cause: Error): void => finish(cause);
    const onAbort = (): void => finish(signal.reason);

    outgoing.once("drain", onDrain);
    outgoing.once("close", onClose);
    outgoing.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function readWithAbort(
  read: Promise<ReadableStreamReadResult<Uint8Array>>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => finish(reject, signal.reason);
    const finish = <T>(settle: (value: T) => void, value: T): void => {
      signal.removeEventListener("abort", onAbort);
      settle(value);
    };

    if (signal.aborted) finish(reject, signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });

    void read.then(
      (part) => finish(resolve, part),
      (cause: unknown) => finish(reject, cause),
    );
  });
}

function assertUnlistenedNodeHttpServer(server: Server): void {
  if (
    !(server instanceof Server) ||
    !Server.prototype.isPrototypeOf(server) ||
    !EventEmitter.prototype.isPrototypeOf(server) ||
    server.listening ||
    typeof server.close !== "function"
  )
    throw new TypeError("Hosting requires an actual unlistened Node HTTP server");
}

function closeHttpServer(server: Server, nativeClose: Server["close"]): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      // Node close also cancels a listen whose hostname lookup has not created its handle yet.
      Reflect.apply(nativeClose, server, [
        (cause?: Error) => {
          if (!cause) {
            resolve();
            return;
          }

          if (isServerNotRunning(cause) && !server.listening) resolve();
          else reject(cause);
        },
      ]);
    } catch (cause) {
      if (isServerNotRunning(cause) && !server.listening) resolve();
      else reject(cause);
    }
  });
}

function callForClose(action: () => Promise<void> | void): Promise<void> {
  try {
    return Promise.resolve(action());
  } catch (cause) {
    return Promise.reject(cause);
  }
}

function callPromise<T>(action: () => Promise<T>): Promise<T> {
  try {
    return Promise.resolve(action());
  } catch (cause) {
    return Promise.reject(cause);
  }
}

function isServerNotRunning(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "ERR_SERVER_NOT_RUNNING"
  );
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function aggregateFailures(failures: readonly unknown[], message: string): unknown {
  if (failures.length === 1) return failures[0];
  if (failures.length > 1) return new AggregateError(failures, message);
  return new Error(message);
}
