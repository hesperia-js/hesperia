import { Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { TargetedHostResource } from "../targeted-host.ts";
import type { ExpressNativeMiddleware } from "./express-node.ts";
import { attachNodeHttpHost, type NodeHttpAttachment } from "./node-http.ts";

type ServerTargetedHostResource = Extract<TargetedHostResource, { readonly kind: "server" }>;

/** The Express instance surface exposed by Nest's ExpressAdapter. */
export interface NestExpressInstance {
  /**
   * Add a middleware to the adapter's actual Express application.
   * @param middleware - Middleware that receives the original Node request and response.
   * @returns The value returned by Express.
   */
  use(middleware: ExpressNativeMiddleware): unknown;
}

/** The structural Nest Express adapter surface used by Hosting. */
export interface NestExpressAdapter {
  /**
   * Return the adapter's actual Express application.
   * @returns The Express instance used by Nest for this adapter.
   */
  getInstance(): unknown;

  /**
   * Return the native server owned by the Nest adapter.
   * @returns The exact Node HTTP server that Nest will initialize and listen on.
   */
  getHttpServer(): unknown;
}

/**
 * Check the runtime method surface returned by Nest ExpressAdapter.
 * @param value - The adapter value returned by the actual Nest instance.
 * @returns Whether the value accepts Hosting middleware.
 */
function isNestExpressInstance(value: unknown): value is NestExpressInstance {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    "use" in value &&
    typeof value.use === "function"
  );
}

/** The structural Nest application surface used by the Hosting lifecycle owner. */
export interface NestExpressApplication {
  /**
   * Return the adapter installed in this Nest application.
   * @returns The application's actual adapter object.
   */
  getHttpAdapter(): unknown;

  /**
   * Return the native server used by Nest for this application.
   * @returns The server that receives requests for this application.
   */
  getHttpServer(): unknown;

  /**
   * Close the Nest application through its public lifecycle.
   * @returns The original Nest close operation.
   */
  close(): Promise<void>;
}

/** A provider that registers the same lifecycle owner returned by the factory. */
export interface NestExpressHostProvider {
  /** A per-owner Nest provider token. */
  readonly provide: symbol;
  /** The lifecycle owner Nest invokes during application shutdown. */
  readonly useValue: NestExpressHost;
}

/** The Hosting owner attached to one Nest Express application and Node server. */
export interface NestExpressHost {
  /** Register this exact owner as a normal Nest useValue provider. */
  readonly provider: NestExpressHostProvider;

  /**
   * Attach Hosting to the exact adapter and server owned by the Nest application.
   * Call after NestFactory.create returns and before app.init or app.listen.
   * @param app - The Nest application that was created with the adapter passed to the factory.
   * @returns Nothing.
   * @throws {TypeError} If the application or server differs from the supplied adapter, the
   * server is not an actual unlistened Node HTTP server, or the owner was already attached.
   */
  attach(app: NestExpressApplication): void;

  /**
   * Close the Nest application and the attached Hosting resource once, retaining observed failures.
   * Repeated calls return the same public promise. If Nest shutdown was started outside this
   * method, it joins Hosting's observed resource close without claiming the external close promise.
   * @returns The cached integration close operation.
   */
  close(): Promise<void>;

  /**
   * Fence Hosting requests and start its resource close during Nest's pre-shutdown lifecycle phase.
   * This hook returns without waiting for the resource drain.
   * @param signal - Optional operating-system shutdown signal supplied by Nest.
   * @returns Nothing.
   */
  beforeApplicationShutdown(signal?: string): void;

  /**
   * Observe native server closure and join the same Hosting resource close after Nest shutdown.
   * @param signal - Optional operating-system shutdown signal supplied by Nest.
   * @returns A promise that settles with the Hosting resource close.
   */
  onApplicationShutdown(signal?: string): Promise<void>;
}

/**
 * Create a Hosting lifecycle owner for an existing Nest Express adapter.
 *
 * Register owner.provider in the Nest module before NestFactory.create, then call owner.attach(app)
 * before application initialization or listening. The adapter never replaces Nest's server, patches
 * app.close, or changes Nest lifecycle hooks.
 *
 * @param resource - The actual admitted server Host resource and its matching runtime lifetime.
 * @param actualAdapter - The Express adapter that Nest will use to create the application.
 * @returns A lifecycle owner with a normal Nest useValue provider.
 * @throws {TypeError} If the resource or adapter is invalid.
 */
export function createNestExpressHost(
  resource: ServerTargetedHostResource,
  actualAdapter: NestExpressAdapter,
): NestExpressHost {
  if (!resource || resource.kind !== "server" || typeof resource.close !== "function")
    throw new TypeError("Nest Express Hosting requires an actual server resource");

  if (
    !actualAdapter ||
    typeof actualAdapter.getInstance !== "function" ||
    typeof actualAdapter.getHttpServer !== "function"
  )
    throw new TypeError("Nest Express Hosting requires an actual Nest Express adapter");

  let application: NestExpressApplication | undefined;
  let attachment: NodeHttpAttachment | undefined;
  let frameworkCloseStarted = false;
  let frameworkClosing = false;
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

      for (const outcome of outcomes) {
        if (
          outcome.status === "rejected" &&
          !failures.some((failure) => Object.is(failure, outcome.reason))
        )
          failures.push(outcome.reason);
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Nest Express Hosting close did not complete");
    });
  }

  let owner!: NestExpressHost;
  const provider: NestExpressHostProvider = Object.freeze({
    provide: Symbol("hesperia.nest-express-host"),
    get useValue(): NestExpressHost {
      return owner;
    },
  });

  owner = {
    provider,
    attach(app: NestExpressApplication): void {
      if (attached) throw new TypeError("The Nest Express Hosting owner is already attached");

      if (
        !app ||
        typeof app.getHttpAdapter !== "function" ||
        typeof app.getHttpServer !== "function" ||
        typeof app.close !== "function"
      )
        throw new TypeError("Nest Express Hosting requires a Nest application");

      const actualInstance = actualAdapter.getInstance();
      const actualServer = actualAdapter.getHttpServer();

      if (!isNestExpressInstance(actualInstance))
        throw new TypeError("The Nest Express adapter has no Express application");

      if (!(actualServer instanceof Server))
        throw new TypeError("The Nest Express adapter does not expose an actual Node HTTP server");

      if (app.getHttpAdapter() !== actualAdapter)
        throw new TypeError("The Nest application uses a different HTTP adapter");

      if (app.getHttpServer() !== actualServer)
        throw new TypeError("The Nest application uses a different Node HTTP server");

      application = app;
      attachment = attachNodeHttpHost(resource, actualServer, startFrameworkCloseFromTransport);

      const hostingMiddleware: ExpressNativeMiddleware = (
        incoming: IncomingMessage,
        outgoing: ServerResponse,
        next,
      ): void => {
        attachment?.handle(incoming, outgoing, next, () => undefined);
      };

      try {
        actualInstance.use(hostingMiddleware);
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
          "The Nest Express Hosting owner was not attached before shutdown",
        );

        void resource.close().catch(() => undefined);
        throw cause;
      }

      attachment.beginClose();
      void startResourceClose().catch(() => undefined);
    },
    async onApplicationShutdown(_signal?: string): Promise<void> {
      if (!attachment)
        throw new TypeError("The Nest Express Hosting owner was not attached before shutdown");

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
