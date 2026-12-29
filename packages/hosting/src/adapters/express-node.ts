import type { IncomingMessage, ServerOptions, ServerResponse } from "node:http";
import type { TargetedHostResource } from "../targeted-host.ts";
import { createExpressNodeHostServerCore, type NodeHostServer } from "./node-http.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

/**
 * Continue Express routing or enter its error middleware.
 *
 * @param error - Optional error to send to Express error middleware.
 * @returns Nothing.
 */
export type ExpressNext = (error?: unknown) => void;

/**
 * A structural Express middleware signature that avoids a runtime Express dependency.
 *
 * @param request - The original Node HTTP request.
 * @param response - The original Node HTTP response.
 * @param next - The Express callback that continues or enters error middleware.
 * @returns Nothing.
 */
export type ExpressNativeMiddleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: ExpressNext,
) => void;

/**
 * The callable Express application surface used by the Hosting Node adapter.
 *
 * The structural type keeps Express out of Hosting's runtime dependency graph. Express mutates
 * the native request and response prototypes during dispatch, while the adapter retains those
 * same objects for Host misses and response delivery. Use the application only with the server
 * returned by `createExpressHostServer`.
 *
 * @param request - The original Node HTTP request passed by the listener.
 * @param response - The original Node HTTP response passed by the listener.
 * @param next - Optional Express continuation supplied by `app.handle`.
 * @returns The value returned by Express's callable application.
 */
export interface ExpressApplication {
  (request: IncomingMessage, response: ServerResponse, next?: ExpressNext): unknown;

  /**
   * Add the Hosting middleware at the application's current registration position.
   *
   * @param middleware - Hosting middleware to add to the Express chain.
   * @returns The value returned by the Express application.
   */
  use(middleware: ExpressNativeMiddleware): unknown;
}

/**
 * Create an unlistened Node server and add Hosting middleware to an Express application.
 *
 * The factory adds its middleware where you call it. Call it before body parsers and backend
 * routes when Hosting should receive requests first. A Host miss calls `next()` with the same
 * native request and response. Hosting leaves an unread incoming body alone until Express has
 * finished its response. Host failures call `next(error)` so Express owns its configured error
 * handling.
 *
 * The returned server is unlistened. Call `server.listen()` to accept requests and use `close()`
 * to stop the listener and join the Hosting resource. Non-`Error` failures enter Express as an
 * `Error` with the original value in `cause`; `close()` retains the original failure value.
 *
 * @param resource - Gated native server host and its matching module lifetime.
 * @param app - Callable Express application with `app.use`.
 * @param options - Native `node:http` server options passed to `createServer`.
 * @returns The actual unlistened server and a cached asynchronous close operation.
 * @throws If `app` is invalid, the resource is not an actual loaded native Host or is closing,
 * middleware registration fails, or Node rejects the server options.
 */
export function createExpressHostServer(
  resource: ServerTargetedHostResource,
  app: ExpressApplication,
  options: ServerOptions = {},
): NodeHostServer {
  return createExpressNodeHostServerCore(resource, app, options);
}
