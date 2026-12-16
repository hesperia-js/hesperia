import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { TargetedHostResource } from "../targeted-host.ts";
import { attachNodeHttpHost, type NodeHttpAttachment } from "./node-http.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

/**
 * Complete one callback-style Fastify lifecycle hook.
 * @param error - An optional error that Fastify should handle.
 * @returns Nothing; completion is reported through the callback.
 */
type FastifyDone = (error?: Error) => void;

interface FastifyRequestLike {
  readonly raw: IncomingMessage;
}

interface FastifyReplyLike {
  readonly raw: ServerResponse;
  hijack(): unknown;
}

/**
 * The callback-style request hook used to hand raw HTTP ownership to Hosting.
 * @param request - Fastify request containing the original Node request.
 * @param reply - Fastify reply containing the original Node response.
 * @param done - Continue Fastify routing, or enter its error handling.
 * @returns Nothing; the callback completes the hook.
 */
export type FastifyNodeOnRequestHook = (
  request: FastifyRequestLike,
  reply: FastifyReplyLike,
  done: FastifyDone,
) => void;

/**
 * The callback-style hook Fastify runs before closing its native server.
 * @param done - Complete the pre-close hook after fencing Hosting and starting resource cleanup.
 * @returns Nothing; the callback completes the hook.
 */
export type FastifyNodePreCloseHook = (done: FastifyDone) => void;

/**
 * The asynchronous hook Fastify runs after its native server has closed.
 * @param instance - The Fastify application whose listener has closed.
 * @returns A promise that settles after the actual server close is observed and Hosting cleanup joins.
 */
export type FastifyNodeOnCloseHook = (instance: FastifyNodeApplication) => Promise<void>;

/**
 * The structural Fastify application surface used by the Node Hosting adapter.
 *
 * The adapter does not import Fastify at runtime. Call the application's own listen method
 * after attaching it, and keep using its close method to shut down the framework.
 */
export interface FastifyNodeApplication {
  /** The actual unlistened Node HTTP server owned by Fastify. */
  readonly server: Server;

  /**
   * Register a callback-style request hook without replacing Fastify's listener.
   * @param name - The Fastify lifecycle hook name.
   * @param hook - The hook callback for the selected lifecycle stage.
   * @returns The Fastify application for further configuration.
   */
  addHook(name: "onRequest", hook: FastifyNodeOnRequestHook): this;
  /**
   * Register the synchronous fence that starts Hosting cleanup before server close.
   * @param name - The pre-close lifecycle stage.
   * @param hook - The callback that closes request admission and starts Hosting cleanup.
   * @returns The Fastify application for further configuration.
   */
  addHook(name: "preClose", hook: FastifyNodePreCloseHook): this;
  /**
   * Register asynchronous cleanup after Fastify's native listener has closed.
   * @param name - The post-close lifecycle stage.
   * @param hook - The asynchronous callback that joins Hosting cleanup.
   * @returns The Fastify application for further configuration.
   */
  addHook(name: "onClose", hook: FastifyNodeOnCloseHook): this;

  /**
   * Start Fastify's native server close operation.
   * @returns The framework-owned close promise, which rejects with its original close failure.
   */
  close(): Promise<unknown>;
}

/**
 * The Hosting close surface associated with one attached Fastify application.
 *
 * Fastify retains ownership of its own listen and close methods. This integration exposes the
 * actual server and a separate cached close operation that joins the admitted Hosting resource.
 */
export interface FastifyNodeHost {
  /** The exact Node HTTP server owned by the Fastify application. */
  readonly server: Server;

  /**
   * Start Fastify close if it has not begun and await Hosting resource cleanup.
   * Repeated calls return the same promise, including a retained cleanup failure.
   * If Fastify close began externally, this method joins Hosting cleanup without claiming the
   * external close promise.
   * @returns The cached Hosting integration close promise.
   */
  close(): Promise<void>;
}

interface CloseOutcome {
  readonly status: "fulfilled";
}

interface CloseFailure {
  readonly status: "rejected";
  readonly cause: unknown;
}

type ObservedClose = CloseOutcome | CloseFailure;

/**
 * Attach Hosting to a Fastify application's actual plain Node HTTP server.
 *
 * Register the adapter before calling the application's own listen method. Hosting installs
 * an on-request hook and a prepended native listener, so Host misses continue through Fastify with
 * the same raw request and response. Claimed responses are hijacked before Fastify continues its
 * lifecycle, then written by the shared Node adapter.
 *
 * Fastify's application methods remain unchanged. The returned integration has its own cached
 * close method. It fences requests, starts Fastify close when needed, and joins Hosting cleanup
 * from Fastify's post-listener-close hook.
 *
 * @param resource - The admitted server Host and its matching native module lifetime.
 * @param application - The real Fastify application whose server will accept requests.
 * @returns A Hosting integration exposing the actual server and a cached close method.
 * @throws {TypeError} If the resource, application, or server is invalid or already attached.
 * Fastify failures started by the integration and Hosting cleanup failures reject its cached close
 * promise. An externally started Fastify close remains reported by the caller's application promise.
 */
export function createFastifyHost(
  resource: ServerTargetedHostResource,
  application: FastifyNodeApplication,
): FastifyNodeHost {
  if (
    !application ||
    typeof application !== "object" ||
    !application.server ||
    typeof application.addHook !== "function" ||
    typeof application.close !== "function"
  )
    throw new TypeError("The Fastify host requires an application with server, addHook, and close");

  const originalClose = application.close;
  let attachment: NodeHttpAttachment;
  let frameworkClosing = false;
  let frameworkCloseStarted = false;
  let frameworkClosePromise: Promise<unknown> | undefined;
  let hostingClosePromise: Promise<void> | undefined;
  let integrationClosePromise: Promise<void> | undefined;
  let resolveIntegrationClose!: () => void;
  let rejectIntegrationClose!: (cause: unknown) => void;

  function startFrameworkClose(): void {
    if (frameworkCloseStarted) return;

    frameworkCloseStarted = true;
    frameworkClosing = true;

    try {
      attachment.beginClose();
      frameworkClosePromise = Promise.resolve(Reflect.apply(originalClose, application, []));
      void frameworkClosePromise.catch((cause: unknown) => {
        try {
          attachment.failFrameworkClose(cause);
        } catch {
          // Preserve Fastify's original close failure if failure recording itself fails.
        }
      });
    } catch (cause) {
      try {
        attachment.failFrameworkClose(cause);
      } catch {
        // Preserve the original synchronous Fastify close failure.
      }

      frameworkClosePromise = Promise.reject(cause);
      void frameworkClosePromise.catch(() => undefined);
    }
  }

  attachment = attachNodeHttpHost(resource, application.server, startFrameworkClose);

  function startHostingClose(): Promise<void> {
    if (hostingClosePromise) return hostingClosePromise;

    try {
      hostingClosePromise = attachment.close();
    } catch (cause) {
      hostingClosePromise = Promise.reject(cause);
    }

    void hostingClosePromise.catch(() => undefined);
    return hostingClosePromise;
  }

  function settleIntegrationClose(
    frameworkOutcome: ObservedClose,
    hostingOutcome: ObservedClose,
  ): void {
    const failures: unknown[] = [];

    if (frameworkOutcome.status === "rejected") failures.push(frameworkOutcome.cause);

    if (hostingOutcome.status === "rejected" && !failures.includes(hostingOutcome.cause))
      failures.push(hostingOutcome.cause);

    if (failures.length === 0) {
      resolveIntegrationClose();
      return;
    }

    rejectIntegrationClose(
      failures.length === 1
        ? failures[0]
        : new AggregateError(failures, "Fastify and Hosting close both failed"),
    );
  }

  function startIntegrationClose(): Promise<void> {
    if (integrationClosePromise) return integrationClosePromise;

    const closePromise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolveIntegrationClose = resolvePromise;
      rejectIntegrationClose = rejectPromise;
    });

    integrationClosePromise = closePromise;
    void closePromise.catch(() => undefined);

    if (!frameworkClosing) startFrameworkClose();
    const hostingClose = startHostingClose();
    const frameworkClose = frameworkClosePromise;

    if (frameworkClose) {
      void settleClose(frameworkClose).then(async (frameworkOutcome) => {
        const hostingOutcome = await settleClose(hostingClose);

        settleIntegrationClose(frameworkOutcome, hostingOutcome);
      });
    } else {
      void settleClose(hostingClose).then((hostingOutcome) => {
        settleIntegrationClose({ status: "fulfilled" }, hostingOutcome);
      });
    }

    return closePromise;
  }

  application.addHook("onRequest", (request, reply, done) => {
    attachment.handle(
      request.raw,
      reply.raw,
      (cause?: unknown) => done(cause === undefined ? undefined : asFastifyError(cause)),
      () => {
        reply.hijack();
        done();
      },
    );
  });

  application.addHook("preClose", (done) => {
    frameworkClosing = true;
    frameworkCloseStarted = true;

    try {
      attachment.beginClose();
      void startHostingClose();
      done();
    } catch (cause) {
      done(asFastifyError(cause));
    }
  });

  application.addHook("onClose", async (_instance) => {
    const hostingClose = startHostingClose();
    let closeEvidenceFailure: unknown;
    let hasCloseEvidenceFailure = false;

    try {
      attachment.afterFrameworkClose();
    } catch (cause) {
      closeEvidenceFailure = cause;
      hasCloseEvidenceFailure = true;
    }

    try {
      await hostingClose;
    } catch (cause) {
      if (hasCloseEvidenceFailure)
        throw new AggregateError(
          [closeEvidenceFailure, cause],
          "Fastify listener close and Hosting cleanup both failed",
        );

      throw cause;
    }

    if (hasCloseEvidenceFailure) throw closeEvidenceFailure;
  });

  return Object.freeze({
    server: application.server,
    close: startIntegrationClose,
  });
}

async function settleClose(promise: Promise<unknown>): Promise<ObservedClose> {
  try {
    await promise;
    return { status: "fulfilled" };
  } catch (cause) {
    return { status: "rejected", cause };
  }
}

function asFastifyError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error("Hosting request failed", { cause });
}
