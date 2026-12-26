import {
  dispatchNativeHttpRequest,
  nativeHttpTransportDrain,
  type NativeHttpRequestUse,
} from "../native-http-lifetime.ts";
import type { TargetedHostResource } from "../targeted-host.ts";

type NativeServerResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

/** The Hono context fields used to pass its original Request and set a delivered Response. */
export interface HonoBunNativeContext {
  /** Hono's request wrapper around the original native Request. */
  readonly req: {
    /** Original Request, including its native abort signal. */
    readonly raw: Request;
  };
  /** Hono's current response slot. */
  res: Response;
  /** Whether earlier middleware has already finalized a response. */
  readonly finalized: boolean;
}

/** Hono's continuation callback. */
export type HonoBunNativeNext = () => Promise<void>;

/** Middleware shape accepted by Hono's `app.use`. */
export type HonoBunNativeMiddleware = (
  context: HonoBunNativeContext,
  next: HonoBunNativeNext,
) => Promise<Response | void>;

/**
 * Create Hono middleware that dispatches an admitted native Hosting resource first.
 *
 * The middleware passes Hono's original Request into Hosting. For a claimed response, it gives
 * Hono a private forwarding response while the Runtime retains the original Host response and
 * body. It returns the response selected by Hono's context setter. The Bun Fetch callback observes
 * Hono's final response and its body. A miss continues through Hono's normal route chain. Errors
 * before response delivery reject this middleware and use Hono's configured error handling.
 * Body-owner failures remain part of the Hosting close result. Delivery also retains the registered
 * Bun server's global `stop(false)` operation; original producer retirement remains a separate
 * requirement.
 *
 * @param resource - Admitted native server resource used by the middleware.
 * @returns Middleware suitable for `app.use("*", middleware)`.
 * @throws TypeError if the supplied resource is not a server resource or Hono has already finalized
 * the response.
 * @throws If Hono cannot set or read the selected response, or Hosting cannot cancel an undelivered
 * original body.
 */
export function createHonoBunNativeMiddleware(
  resource: NativeServerResource,
): HonoBunNativeMiddleware {
  if (resource.kind !== "server")
    throw new TypeError("The Hono Bun native HTTP adapter requires a server resource");

  return async (context, next) => {
    const request = context.req.raw;
    let delivered = false;
    let retainedContext: HonoBunNativeContext | undefined = context;
    let resolveResponse: ((response: Response | undefined) => void) | undefined;
    let rejectResponse: ((cause: unknown) => void) | undefined;
    const responseReady = new Promise<Response | undefined>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    const dispatch = dispatchNativeHttpRequest(
      resource,
      request,
      async (response, use, bunFetchUse) => {
        if (delivered) throw new TypeError("Native HTTP dispatch delivered more than one response");

        if (response === undefined) {
          delivered = true;
          resolveResponse?.(undefined);
          resolveResponse = undefined;
          rejectResponse = undefined;
          retainedContext = undefined;

          return;
        }

        const hasResponseBody = use.enrollResponseBody(response) !== null;
        let currentContext = retainedContext;

        if (!bunFetchUse) {
          const cause = new TypeError("The Bun response has no exact Runtime request-use owner");

          currentContext = undefined;
          retainedContext = undefined;

          return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
        }

        if (!currentContext) {
          const cause = new TypeError("Hono native request context is no longer available");

          retainedContext = undefined;

          return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
        }

        if (currentContext.finalized) {
          const cause = new TypeError(
            "Hono context already finalized a response before native delivery",
          );

          currentContext = undefined;
          retainedContext = undefined;

          return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
        }

        const envelope = await bunFetchUse.projectOriginalResponse(response);

        let selectedResponse: Response;

        try {
          currentContext.res = envelope;
          selectedResponse = currentContext.res;
        } catch (cause) {
          currentContext = undefined;
          retainedContext = undefined;

          return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
        }

        const transportDrain = nativeHttpTransportDrain(resource, request);

        delivered = true;
        let resolveNow = resolveResponse;

        resolveResponse = undefined;
        rejectResponse = undefined;
        currentContext = undefined;
        retainedContext = undefined;
        resolveNow?.(selectedResponse);
        resolveNow = undefined;
        response = undefined;

        return transportDrain;
      },
    );

    void dispatch.catch((cause: unknown) => {
      let rejectNow = rejectResponse;

      rejectResponse = undefined;
      resolveResponse = undefined;
      retainedContext = undefined;

      if (!delivered) rejectNow?.(cause);

      rejectNow = undefined;
    });

    const response = await responseReady;

    if (response === undefined) {
      await next();

      return;
    }

    return response;
  };
}

async function rejectUndeliveredResponse(
  response: Response,
  use: NativeHttpRequestUse,
  hasResponseBody: boolean,
  cause: unknown,
): Promise<never> {
  if (hasResponseBody) {
    try {
      await use.cancelResponseBody(response, cause);
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Hono could not publish or cancel the native response",
      );
    }
  }

  throw cause;
}
