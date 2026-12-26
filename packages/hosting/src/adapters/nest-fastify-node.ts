import { Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { TargetedHostResource } from "../targeted-host.ts";
import { attachNodeHttpHost, type NodeHttpAttachment } from "./node-http.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;
type FastifyDone = (cause?: Error) => void;

interface NestFastifyRequest {
  readonly raw: IncomingMessage;
}

interface NestFastifyReply {
  readonly raw: ServerResponse;
  hijack(): unknown;
}

/**
 * The callback-style request hook installed on Nest's actual Fastify instance.
 *
 * @param request - The Fastify request containing the original Node request.
 * @param reply - The Fastify reply containing the paired Node response.
 * @param done - Continue Fastify processing or report a framework error.
 * @returns Nothing.
 */
export type NestFastifyOnRequestHook = (
  request: NestFastifyRequest,
  reply: NestFastifyReply,
  done: FastifyDone,
) => void;

/** The Fastify instance exposed by Nest's Fastify adapter. */
export interface NestFastifyInstance {
  /** The actual Node HTTP server owned by this Fastify instance. */
  readonly server: Server;

  /**
   * Add a callback-style request hook to the actual Fastify instance.
   * @param name - The Fastify request lifecycle hook.
   * @param hook - The hook that dispatches Hosting requests before Nest routes.
   * @returns The Fastify instance for further configuration.
   */
  addHook(name: "onRequest", hook: NestFastifyOnRequestHook): this;
}

/** The structural Nest Fastify adapter surface used by Hosting. */
export interface NestFastifyAdapter {
  /**
   * Return the actual Fastify instance Nest uses for this adapter.
   * @returns The Fastify instance created by this adapter.
   */
  getInstance(): unknown;

  /**
   * Return the native server owned by the adapter.
   * @returns The exact Node HTTP server Nest initializes and listens on.
   */
  getHttpServer(): unknown;
}

/** The structural Nest application surface used by the Hosting lifecycle owner. */
export interface NestFastifyApplication {
  /**
   * Return the adapter installed in this Nest application.
   * @returns The application's actual HTTP adapter.
   */
  getHttpAdapter(): unknown;

  /**
   * Return the native server used by this Nest application.
   * @returns The server that receives application requests.
   */
  getHttpServer(): unknown;

  /**
   * Close Nest through its public application lifecycle.
   * @returns The original Nest close operation.
   */
  close(): Promise<void>;
}

/** A normal Nest provider that registers the factory's exact lifecycle owner. */
export interface NestFastifyHostProvider {
  /** A unique Nest provider token for this owner. */
  readonly provide: symbol;
  /** The lifecycle owner Nest invokes during application shutdown. */
  readonly useValue: NestFastifyHost;
}

/** The Hosting lifecycle owner attached to one Nest Fastify application and Node server. */
export interface NestFastifyHost {
  /** Register this exact owner as a normal Nest useValue provider before application creation. */
  readonly provider: NestFastifyHostProvider;

  /**
   * Attach Hosting to the exact adapter and server owned by the Nest application.
   * Call after NestFactory.create returns and before app.init or app.listen.
   * @param app - The Nest application created with the adapter passed to the factory.
   * @returns Nothing.
   * @throws {TypeError} If the app, adapter, Fastify instance, or Node server identity differs,
   * the server is not an actual unlistened Node HTTP server, or the owner was already attached.
   */
  attach(app: NestFastifyApplication): void;

  /**
   * Close the Nest application and Hosting resource once, retaining observed failures.
   * Repeated calls return the same public promise. If Nest shutdown began externally, the call
   * joins Hosting cleanup without claiming the external app.close promise.
   * @returns The cached integration close operation.
   */
  close(): Promise<void>;

  /**
   * Fence Hosting requests and start resource close during Nest's pre-shutdown phase.
   * This hook returns without waiting for the resource drain.
   * @param signal - The optional operating-system shutdown signal supplied by Nest.
   * @returns Nothing.
   */
  beforeApplicationShutdown(signal?: string): void;

  /**
   * Observe native server closure and join Hosting resource close after Nest shutdown.
   * @param signal - The optional operating-system shutdown signal supplied by Nest.
   * @returns A promise that settles with Hosting resource cleanup.
   */
  onApplicationShutdown(signal?: string): Promise<void>;
}

/**
 * Create a Hosting lifecycle owner for one actual Nest Fastify adapter.
 *
 * Register owner.provider in the Nest module before NestFactory.create, then call owner.attach(app)
 * before application initialization or listening. Hosting adds an onRequest hook to the adapter's
 * actual Fastify instance and observes the same unlistened Node server Nest will use. It does not
 * replace Nest's listener, patch application methods, or use framework-private lifecycle hooks.
 *
 * @param resource - The admitted server Host and its matching native module lifetime.
 * @param actualAdapter - The Fastify adapter Nest will use to create the application.
 * @returns A lifecycle owner with a normal Nest useValue provider.
 * @throws {TypeError} If the resource or actual adapter is invalid.
 */
export function createNestFastifyHost(
  resource: ServerTargetedHostResource,
  actualAdapter: NestFastifyAdapter,
): NestFastifyHost {
  if (!resource || resource.kind !== "server" || typeof resource.close !== "function")
    throw new TypeError("Nest Fastify Hosting requires an actual server resource");

  if (
    !actualAdapter ||
    typeof actualAdapter.getInstance !== "function" ||
    typeof actualAdapter.getHttpServer !== "function"
  )
    throw new TypeError("Nest Fastify Hosting requires an actual Nest Fastify adapter");

  let application: NestFastifyApplication | undefined;
  let attachment: NodeHttpAttachment | undefined;
  let frameworkClosing = false;
  let frameworkCloseStarted = false;
  let frameworkClosePromise: Promise<void> | undefined;
  let resourceClosePromise: Promise<void> | undefined;
  let integrationClosePromise: Promise<void> | undefined;
  let attached = false;

  function startFrameworkClose(): Promise<void> | undefined {
    if (frameworkClosePromise) return frameworkClosePromise;
    if (frameworkClosing || !application) return undefined;

    frameworkCloseStarted = true;
    frameworkClosing = true;

    let resolveClose!: () => void;
    let rejectClose!: (cause: unknown) => void;
    const observedClose = new Promise<void>((resolve, reject) => {
      resolveClose = resolve;
      rejectClose = reject;
    });

    frameworkClosePromise = observedClose;
    void observedClose.catch(() => undefined);

    try {
      attachment?.beginClose();
    } catch (cause) {
      attachment?.failFrameworkClose(cause);
      rejectClose(cause);
      return observedClose;
    }

    let originalClose: Promise<void>;

    try {
      originalClose = application.close();
    } catch (cause) {
      attachment?.failFrameworkClose(cause);
      rejectClose(cause);
      return observedClose;
    }

    Promise.resolve(originalClose).then(resolveClose, (cause: unknown) => {
      attachment?.failFrameworkClose(cause);
      rejectClose(cause);
    });
    return observedClose;
  }

  function startResourceClose(): Promise<void> {
    if (resourceClosePromise) return resourceClosePromise;

    let resolveClose!: () => void;
    let rejectClose!: (cause: unknown) => void;
    const observedClose = new Promise<void>((resolve, reject) => {
      resolveClose = resolve;
      rejectClose = reject;
    });

    resourceClosePromise = observedClose;
    void observedClose.catch(() => undefined);

    try {
      const originalClose = attachment ? attachment.close() : resource.close();

      Promise.resolve(originalClose).then(resolveClose, rejectClose);
    } catch (cause) {
      rejectClose(cause);
    }

    return observedClose;
  }

  function startFrameworkCloseFromTransport(): void {
    if (frameworkClosing) return;
    void startFrameworkClose()?.catch(() => undefined);
  }

  function aggregateCloseOutcomes(
    frameworkClose: Promise<void> | undefined,
    hostClose: Promise<void>,
  ): Promise<void> {
    const operations: Promise<void>[] = frameworkClose ? [frameworkClose, hostClose] : [hostClose];

    return Promise.allSettled(operations).then((outcomes) => {
      const failures: unknown[] = [];

      for (const outcome of outcomes)
        if (
          outcome.status === "rejected" &&
          !failures.some((failure) => Object.is(failure, outcome.reason))
        )
          failures.push(outcome.reason);

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Nest Fastify Hosting close did not complete");
    });
  }

  let owner!: NestFastifyHost;
  const provider: NestFastifyHostProvider = Object.freeze({
    provide: Symbol("hesperia.nest-fastify-host"),
    get useValue(): NestFastifyHost {
      return owner;
    },
  });

  owner = {
    provider,
    attach(app: NestFastifyApplication): void {
      if (attached) throw new TypeError("The Nest Fastify Hosting owner is already attached");

      if (
        !app ||
        typeof app.getHttpAdapter !== "function" ||
        typeof app.getHttpServer !== "function" ||
        typeof app.close !== "function"
      )
        throw new TypeError("Nest Fastify Hosting requires a Nest application");

      const actualInstance = actualAdapter.getInstance();
      const actualServer = actualAdapter.getHttpServer();

      if (!isNestFastifyInstance(actualInstance))
        throw new TypeError("The Nest Fastify adapter has no actual Fastify instance");

      if (!(actualServer instanceof Server))
        throw new TypeError("The Nest Fastify adapter does not expose an actual Node HTTP server");

      if (actualInstance.server !== actualServer)
        throw new TypeError("The Nest Fastify instance owns a different Node HTTP server");

      if (app.getHttpAdapter() !== actualAdapter)
        throw new TypeError("The Nest application uses a different HTTP adapter");

      if (app.getHttpServer() !== actualServer)
        throw new TypeError("The Nest application uses a different Node HTTP server");

      application = app;
      attachment = attachNodeHttpHost(resource, actualServer, startFrameworkCloseFromTransport);

      const hostingHook: NestFastifyOnRequestHook = (request, reply, done): void => {
        attachment?.handle(
          request.raw,
          reply.raw,
          (cause?: unknown) => done(cause === undefined ? undefined : asFastifyError(cause)),
          () => {
            reply.hijack();
            done();
            return frameworkClosing ? "close" : undefined;
          },
        );
      };

      try {
        actualInstance.addHook("onRequest", hostingHook);
        attached = true;
      } catch (cause) {
        attachment.failFrameworkClose(cause);
        void startResourceClose().catch(() => undefined);
        throw cause;
      }
    },
    close(): Promise<void> {
      if (integrationClosePromise) return integrationClosePromise;

      let resolveClose!: () => void;
      let rejectClose!: (cause: unknown) => void;
      const publicClose = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      integrationClosePromise = publicClose;
      void publicClose.catch(() => undefined);

      const frameworkClose =
        frameworkClosing && !frameworkCloseStarted ? undefined : startFrameworkClose();
      const hostClose = startResourceClose();

      void aggregateCloseOutcomes(frameworkClose, hostClose).then(resolveClose, rejectClose);

      return publicClose;
    },
    beforeApplicationShutdown(_signal?: string): void {
      frameworkClosing = true;

      if (!attachment) {
        const cause = new TypeError(
          "The Nest Fastify Hosting owner was not attached before shutdown",
        );

        void resource.close().catch(() => undefined);
        throw cause;
      }

      attachment.beginClose();
      void startResourceClose().catch(() => undefined);
    },
    async onApplicationShutdown(_signal?: string): Promise<void> {
      if (!attachment)
        throw new TypeError("The Nest Fastify Hosting owner was not attached before shutdown");

      try {
        attachment.afterFrameworkClose();
      } catch (cause) {
        attachment.failFrameworkClose(cause);
      }

      await startResourceClose();
    },
  };

  return owner;
}

function isNestFastifyInstance(value: unknown): value is NestFastifyInstance {
  return (
    typeof value === "object" &&
    value !== null &&
    "server" in value &&
    value.server instanceof Server &&
    "addHook" in value &&
    typeof value.addHook === "function"
  );
}

function asFastifyError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error("Hosting request failed", { cause });
}
