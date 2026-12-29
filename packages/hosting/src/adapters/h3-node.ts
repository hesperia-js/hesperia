import type { H3, Middleware } from "h3";
import { createServer, IncomingMessage, ServerResponse, type ServerOptions } from "node:http";
import { NodeRequest } from "srvx/node";
import type { TargetedHostResource } from "../targeted-host.ts";
import { attachNodeHttpHost, type NodeHostServer, type NodeHttpAttachment } from "./node-http.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;
const nativeApply = Reflect.apply;
const NativeResponse = Response;
const nativeResponseBodyGetter = Object.getOwnPropertyDescriptor(Response.prototype, "body")!.get!;
const nativeStreamCancel = ReadableStream.prototype.cancel;

/**
 * Add Hosting middleware to H3 and create its unlistened plain Node HTTP server.
 *
 * The factory registers middleware at the application's current position. Register it before
 * request-body consumers when Hosting should receive the body first. A miss returns H3's own
 * continuation. Loaders receive the Request constructed by the native attachment, with H3's
 * current header and rewritten target views; that Request differs from H3's srvx wrapper.
 *
 * Claimed responses pass through H3's normal middleware, response preparation and awaited
 * onResponse hook before the native writer starts. Original Host response ownership remains
 * separate from the final H3 response and body. Native cancellation, producer/body cleanup and
 * request-scope retirement remain joined to the same admitted Runtime use. onDispose is not
 * a substitute for those joins or for native server drain.
 *
 * Call server.listen() when ready and close() to fence admission and join native/resource
 * cleanup. Repeated close() calls return the same Promise, including retained failures. The
 * caller must not start listening after close(). HTTPS, HTTP/2 and existing listening servers
 * are not accepted by this factory.
 *
 * @param resource - Actual loaded server Host with its matching module and Runtime lifetime.
 * @param app - H3 application to receive Hosting middleware at its current registration position.
 * @param options - Native plain node:http options supplied to createServer.
 * @returns The actual unlistened Node server and its cached asynchronous close operation.
 * @throws If the application, resource or server options are invalid, or middleware registration fails.
 */
export function createH3NodeHostServer(
  resource: ServerTargetedHostResource,
  app: H3,
  options: ServerOptions = {},
): NodeHostServer {
  if (!app || typeof app.fetch !== "function" || typeof app.use !== "function")
    throw new TypeError("The H3 Node host requires an application with fetch and use");

  let attachment!: NodeHttpAttachment;
  const server = createServer(options, (incoming, outgoing) => {
    attachment.runFetch(
      incoming,
      outgoing,
      () => app.fetch(new NodeRequest({ req: incoming, res: outgoing })),
      prepareNativeResponse,
    );
  });
  const nativeClose = server.close;
  let nativeClosePromise: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;

  function startNativeClose(): void {
    if (nativeClosePromise) return;

    attachment.beginClose();
    const originalClose = new Promise<void>((resolve, reject) => {
      try {
        nativeApply(nativeClose, server, [
          (cause?: NodeJS.ErrnoException) => {
            if (cause && cause.code !== "ERR_SERVER_NOT_RUNNING") reject(cause);
            else resolve();
          },
        ]);
      } catch (cause) {
        reject(cause);
      }
    });

    nativeClosePromise = originalClose.then(() => attachment.afterFrameworkClose());
    void nativeClosePromise.catch((cause: unknown) => attachment.failFrameworkClose(cause));
  }

  attachment = attachNodeHttpHost(resource, server, startNativeClose);

  const middleware: Middleware = async (event, next) => {
    const node = event.runtime?.node;

    if (!node || !(node.req instanceof IncomingMessage) || !(node.res instanceof ServerResponse))
      throw new TypeError("H3 Hosting middleware requires its actual plain Node HTTP host");

    const response = await attachment.dispatchFetch(node.req, node.res, {
      headers: event.req.headers,
      pathname: event.url.pathname,
      search: event.url.search,
    });

    return response === undefined ? next() : response;
  };

  function close(): Promise<void> {
    if (closePromise) return closePromise;

    let resolveClose!: () => void;
    let rejectClose!: (cause: unknown) => void;

    closePromise = new Promise<void>((resolve, reject) => {
      resolveClose = resolve;
      rejectClose = reject;
    });
    startNativeClose();
    let resourceClose: Promise<void>;

    try {
      resourceClose = attachment.close();
    } catch (cause) {
      resourceClose = Promise.reject(cause);
    }

    void Promise.allSettled([resourceClose, nativeClosePromise]).then((results) => {
      const failures: unknown[] = [];

      for (const result of results)
        if (
          result.status === "rejected" &&
          !failures.some((cause) => Object.is(cause, result.reason))
        )
          failures.push(result.reason);

      if (failures.length === 1) rejectClose(failures[0]);
      else if (failures.length > 1)
        rejectClose(
          new AggregateError(failures, "H3 Node native HTTP host could not close cleanly"),
        );
      else resolveClose();
    });

    return closePromise;
  }

  try {
    app.use(middleware);
  } catch (cause) {
    void close().catch(() => undefined);
    throw cause;
  }

  return Object.freeze({ server, close });
}

async function prepareNativeResponse(response: Response): Promise<Response> {
  try {
    nativeApply(nativeResponseBodyGetter, response, []);
    return response;
  } catch {
    // srvx's lazy NodeResponse implements the public protocol without native Response slots.
  }

  const body = response.body;

  try {
    return new NativeResponse(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (cause) {
    if (body !== null) {
      try {
        await nativeApply(nativeStreamCancel, body, [cause]);
      } catch (cleanupFailure) {
        throw new AggregateError(
          [cause, cleanupFailure],
          "H3 final response normalization and body cancellation failed",
        );
      }
    }

    throw cause;
  }
}
