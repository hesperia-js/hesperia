import {
  dispatchNativeHttpRequest,
  nativeHttpTransportDrain,
  type NativeHttpRequestUse,
} from "../native-http-lifetime.ts";
import type { TargetedHostResource } from "../targeted-host.ts";

type NativeServerResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

/** The H3 event field that retains Bun's original Fetch request. */
export interface H3BunNativeEvent {
  /** Request passed to the actual Bun Fetch callback. */
  readonly req: Request;
}

/** H3 continuation, whose result remains owned by the rest of H3's middleware chain. */
export type H3BunNativeNext<Result> = () => Result | Promise<Result>;

/** Middleware shape accepted by H3's app.use. */
export type H3BunNativeMiddleware = <Result>(
  event: H3BunNativeEvent,
  next: H3BunNativeNext<Result>,
) => Promise<Response | Awaited<Result>>;

/**
 * Create H3 middleware for an admitted Bun Hosting resource.
 *
 * The middleware dispatches H3's original event.req through Hosting. A claim returns the
 * Runtime-projected Response to H3 so its normal Fetch response handling can finish. A miss
 * returns H3's own next() result. Bun's outer Fetch callback observes the final Response. The
 * original server.stop(false) drain remains separate from producer, body and request-scope
 * retirement. H3 onDispose observes H3 cleanup and does not replace that drain. The returned
 * middleware rejects if Hosting cannot publish the projected response or cancel an undelivered
 * body.
 *
 * @param resource - Admitted native server resource used by the middleware.
 * @returns Middleware suitable for `app.use(middleware)`.
 * @throws TypeError if the supplied resource is not a server resource.
 */
export function createH3BunNativeMiddleware(resource: NativeServerResource): H3BunNativeMiddleware {
  if (resource.kind !== "server")
    throw new TypeError("The H3 Bun native HTTP adapter requires a server resource");

  return async <Result>(
    event: H3BunNativeEvent,
    next: H3BunNativeNext<Result>,
  ): Promise<Response | Awaited<Result>> => {
    const request = event.req;
    let delivered = false;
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

          return;
        }

        const hasResponseBody = use.enrollResponseBody(response) !== null;

        if (!bunFetchUse) {
          const cause = new TypeError("The Bun response has no exact Runtime request-use owner");

          return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
        }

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

    const response = await responseReady;

    if (response === undefined) return await next();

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
        "H3 could not publish or cancel the native response",
      );
    }
  }

  throw cause;
}
