import {
  admitNativeHttpRequest,
  dispatchNativeBunFetch,
  dispatchNativeHttpRequest,
  nativeHttpTransportDrain,
  registerNativeHttpTransport,
  type NativeHttpTransport,
} from "../native-http-lifetime.ts";
import type { TargetedHostResource } from "../targeted-host.ts";

type NativeServerResource = Extract<TargetedHostResource, { readonly kind: "server" }>;
const NativePromise = Promise;
const nativeThen = NativePromise.prototype.then;
const nativeApply = Reflect.apply;

/**
 * Request handler passed to the actual Bun Fetch API server.
 * @param request - Original Request delivered by the native server.
 * @param server - Actual native server, also available to Hono through its bindings argument.
 * @returns The framework's Response or original asynchronous response operation.
 */
export type BunHostFetchHandler = (
  request: Request,
  server: Bun.Server<undefined>,
) => Response | Promise<Response>;

/** The narrow bind and Fetch options owned by this HTTP adapter. */
export interface BunHostServerOptions {
  /** Interface on which Bun accepts requests. */
  readonly hostname?: string;
  /** TCP port passed to `Bun.serve`. */
  readonly port?: string | number;
  /**
   * Optional framework Fetch handler. Hono integrations must install
   * `createHonoBunNativeMiddleware(resource)` in the application before passing `app.fetch` here.
   * Without a handler, the adapter dispatches the native host directly and returns 404 on a miss.
   */
  readonly fetch?: BunHostFetchHandler;
}

/** The actual Bun listener and the Hosting close entry point. */
export interface BunHostServer {
  /** Actual server returned by `Bun.serve`. */
  readonly server: Bun.Server<undefined>;
  /** Close Hosting admission and join its producer and Bun transport owners. */
  close(): Promise<void>;
}

/**
 * Start Bun's actual Fetch API server and register its connection lifetime with Hosting.
 *
 * The adapter uses `server.stop(false)` as a server-wide connection drain. Bun does not expose
 * a per-response transport completion handle here, so that drain remains separate from the
 * producer and body acknowledgements joined by the Hosting resource. Call the returned
 * `close()` method to close both owners; calling `server.stop()` directly bypasses that join.
 *
 * @param resource - Admitted native server resource whose close owns this listener.
 * @param options - Optional Bun bind options and Fetch handler.
 * @returns The actual Bun server and its cached Hosting close operation.
 * @throws TypeError if the resource is not a server resource. Bun startup errors retain their
 * original cause; if closing the resource also fails, both failures are reported.
 */
export async function createBunHostServer(
  resource: NativeServerResource,
  options: BunHostServerOptions = {},
): Promise<BunHostServer> {
  if (resource.kind !== "server")
    throw new TypeError("The Bun native HTTP adapter requires a server resource");

  let server: Bun.Server<undefined> | undefined;
  let nativeStop: Bun.Server<undefined>["stop"] | undefined;
  let startFailure: { readonly cause: unknown } | undefined;
  let stopping: Promise<void> | undefined;
  let resolveStopping: (() => void) | undefined;
  let rejectStopping: ((cause: unknown) => void) | undefined;
  let stopInvoked = false;
  let stopRequested = false;

  const stoppingPromise = (): Promise<void> => {
    if (stopping) return stopping;

    stopping = new Promise<void>((resolve, reject) => {
      resolveStopping = resolve;
      rejectStopping = reject;
    });

    return stopping;
  };

  const invokeStop = (): void => {
    if (!server || !nativeStop || !stopping || !stopRequested || stopInvoked) return;

    stopInvoked = true;

    try {
      const originalStop = nativeApply(nativeStop, server, [false]) as Promise<void>;

      nativeApply(nativeThen, originalStop, [resolveStopping, rejectStopping]);
    } catch (cause) {
      rejectStopping?.(cause);
    }
  };

  const transport: NativeHttpTransport = {
    beginClose(): void {
      stopRequested = true;
      stoppingPromise();

      if (server) invokeStop();
      else if (startFailure) rejectStopping?.(startFailure.cause);
    },

    drain(): Promise<void> {
      return stoppingPromise();
    },
  };

  registerNativeHttpTransport(resource, transport);

  try {
    const fetchHandler = options.fetch ?? createNativeBunFetchHandler(resource);

    server = Bun.serve({
      hostname: options.hostname,
      port: options.port,
      fetch(request, nativeServer): Response | Promise<Response> {
        admitNativeHttpRequest(resource, request, transport);

        return dispatchNativeBunFetch(resource, request, () => fetchHandler(request, nativeServer));
      },
    });
    nativeStop = server.stop;

    invokeStop();
  } catch (cause) {
    startFailure = { cause };

    if (stopping) rejectStopping?.(cause);

    try {
      await resource.close();
    } catch (cleanup) {
      if (cleanup === cause) throw cause;

      throw new AggregateError([cause, cleanup], "Bun server startup and Hosting cleanup failed");
    }

    throw cause;
  }

  const actualServer = server;
  let closing: Promise<void> | undefined;

  return Object.freeze({
    server: actualServer,

    close(): Promise<void> {
      if (closing) return closing;

      let resolveClose!: () => void;
      let rejectClose!: (cause: unknown) => void;

      closing = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      try {
        void resource.close().then(resolveClose, rejectClose);
      } catch (cause) {
        rejectClose(cause);
      }

      return closing;
    },
  });
}

function createNativeBunFetchHandler(resource: NativeServerResource): BunHostFetchHandler {
  return (request) => {
    let delivered = false;
    let resolveResponse: ((response: Response) => void) | undefined;
    let rejectResponse: ((cause: unknown) => void) | undefined;
    const responseReady = new Promise<Response>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    const dispatch = dispatchNativeHttpRequest(
      resource,
      request,
      async (response, use, bunFetchUse) => {
        if (delivered) throw new TypeError("Native HTTP dispatch delivered more than one response");

        if (response === undefined) {
          const notFound = new Response(null, { status: 404 });

          delivered = true;
          let resolveNow = resolveResponse;

          resolveResponse = undefined;
          rejectResponse = undefined;
          resolveNow?.(notFound);
          resolveNow = undefined;

          return;
        }

        if (!bunFetchUse)
          throw new TypeError("The Bun response has no exact Runtime request-use owner");

        use.enrollResponseBody(response);
        const envelope = await bunFetchUse.projectOriginalResponse(response);

        const transportDrain = nativeHttpTransportDrain(resource, request);

        delivered = true;
        let resolveNow = resolveResponse;

        resolveResponse = undefined;
        rejectResponse = undefined;
        resolveNow?.(envelope);
        resolveNow = undefined;
        response = undefined;

        return transportDrain;
      },
    );

    void dispatch.catch((cause: unknown) => {
      let rejectNow = rejectResponse;

      rejectResponse = undefined;
      resolveResponse = undefined;

      if (!delivered) rejectNow?.(cause);

      rejectNow = undefined;
    });

    return responseReady;
  };
}
