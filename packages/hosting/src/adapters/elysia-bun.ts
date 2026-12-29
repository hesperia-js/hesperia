import type { AnyElysia } from "elysia";
import { borrow } from "elysia/adapter/response-ownership";
import {
  admitNativeHttpRequest,
  dispatchNativeBunFetch,
  dispatchNativeHttpRequest,
  nativeHttpTransportDrain,
  registerNativeHttpTransport,
  type NativeHttpTransport,
} from "../native-http-lifetime.ts";
import type { TargetedHostResource } from "../targeted-host.ts";

type ServerResource = Extract<TargetedHostResource, { readonly kind: "server" }>;
type ElysiaServer<Application extends AnyElysia> = NonNullable<Application["server"]>;
const attachedElysiaApplications = new WeakSet<object>();

/**
 * The Hosting lifecycle entry point attached to an existing Elysia application.
 *
 * The application keeps its own `listen()`, `stop()`, and Fetch routing. Call
 * `createElysiaBunHost` before `listen()` and before registering lifecycle callbacks
 * that await Hosting close. Do not listen or relisten after this integration closes. Requests enter Hosting only when the stock Bun Fetch callback
 * forwards the Request and server object captured by the adapter through Elysia's public `wrap()` hook.
 */
export interface ElysiaBunHost<Application extends AnyElysia> {
  /** The live server exposed by the original Elysia application. */
  readonly server: Application["server"];

  /**
   * Close the Hosting resource and, when this call starts shutdown, the original Elysia stop.
   * Repeated calls return the same promise. If application.stop() started externally, Elysia
   * owns that original lifecycle promise; this method joins the Hosting resource close.
   *
   * @returns The cached Hosting close outcome, including retained native and Runtime failures.
   */
  close(): Promise<void>;
}

/**
 * Bind one loaded Hosting server resource to an existing Elysia application using its stock
 * Bun listener and public Fetch/lifecycle hooks.
 *
 * The Elysia application remains responsible for calling `listen()`; this adapter does not
 * create or replace a server. Only requests under the resource mount or managed asset path are
 * admitted to Hosting. An unclaimed Hosting request continues through Elysia's ordinary route
 * handling, and unrelated Elysia routes remain outside the Hosting request-use scope.
 *
 * Register this adapter before listening and before an earlier onStart/onStop hook can start
 * requests or await Hosting close. Do not listen or relisten after the integration closes. The public Elysia onStop hook runs after stock Bun stop and
 * request quiescence; that hook opens the native drain barrier before it joins the cached Host
 * close, so the full app.stop() promise is never used as its own transport drain.
 *
 * @param resource - The actual loaded server resource and its matching Runtime lifetime.
 * @param application - The existing Elysia application whose stock Bun listener owns requests.
 * @returns A live server view and cached Hosting close entry point without replacing application.listen() or application.stop().
 * @throws {TypeError} If the resource is not a server resource, the application lacks the public
 * hook methods, or it already has a live server.
 */
export function createElysiaBunHost<Application extends AnyElysia>(
  resource: ServerResource,
  application: Application,
): ElysiaBunHost<Application> {
  if (resource.kind !== "server")
    throw new TypeError("The Elysia Bun adapter requires a server resource");

  if (
    !application ||
    typeof application !== "object" ||
    typeof application.wrap !== "function" ||
    typeof application.onRequest !== "function" ||
    typeof application.onStart !== "function" ||
    typeof application.onStop !== "function" ||
    typeof application.stop !== "function"
  )
    throw new TypeError("The Elysia Bun adapter requires its public application hooks");

  if (application.server)
    throw new TypeError("Attach the Elysia Bun host before the application starts listening");

  if (attachedElysiaApplications.has(application))
    throw new TypeError("The Elysia application already has a Hosting attachment");

  const originalStop = application.stop;
  const nativeRequestServers = new WeakMap<Request, ElysiaServer<Application>>();
  let actualServer: ElysiaServer<Application> | undefined;
  let acceptingRequests = true;
  let frameworkStopStarted = false;
  let frameworkStopObserved = false;
  let frameworkStopPromise: Promise<void> | undefined;
  let resolveNativeDrain!: () => void;
  let rejectNativeDrain!: (cause: unknown) => void;
  let nativeDrainSettled = false;
  let hostingClosePromise: Promise<void> | undefined;

  const nativeDrain = new Promise<void>((resolve, reject) => {
    resolveNativeDrain = resolve;
    rejectNativeDrain = reject;
  });

  // The close path owns rejection reporting; this observer prevents an early unhandled rejection.
  void nativeDrain.catch(() => undefined);

  const fulfillNativeDrain = (): void => {
    if (nativeDrainSettled) return;

    nativeDrainSettled = true;
    resolveNativeDrain();
  };

  const failNativeDrain = (cause: unknown): void => {
    if (nativeDrainSettled) return;

    nativeDrainSettled = true;
    rejectNativeDrain(cause);
  };

  const fenceRequests = (): void => {
    acceptingRequests = false;
  };

  const startFrameworkStop = (): void => {
    if (frameworkStopStarted || frameworkStopObserved) return;

    frameworkStopStarted = true;
    let resolveFrameworkStop!: () => void;
    let rejectFrameworkStop!: (cause: unknown) => void;

    frameworkStopPromise = new Promise<void>((resolve, reject) => {
      resolveFrameworkStop = resolve;
      rejectFrameworkStop = reject;
    });

    // Cache the framework-stop promise before calling the original method.
    void frameworkStopPromise.catch(() => undefined);

    try {
      const original = Reflect.apply(originalStop, application, [false]) as
        | Promise<void>
        | undefined;

      if (original === undefined) {
        if (actualServer === undefined) fulfillNativeDrain();
        else failNativeDrain(new TypeError("Elysia stop returned before its native onStop hook"));

        resolveFrameworkStop();
        return;
      }

      original.then(
        () => {
          if (!frameworkStopObserved) {
            if (actualServer === undefined) fulfillNativeDrain();
            else
              failNativeDrain(
                new TypeError("Elysia stop completed without native onStop evidence"),
              );
          }

          resolveFrameworkStop();
        },
        (cause: unknown) => {
          if (!frameworkStopObserved) failNativeDrain(cause);
          rejectFrameworkStop(cause);
        },
      );
    } catch (cause) {
      if (!frameworkStopObserved) failNativeDrain(cause);
      rejectFrameworkStop(cause);
    }
  };

  const transport: NativeHttpTransport = {
    beginClose(): void {
      fenceRequests();

      if (frameworkStopObserved) return;

      // An externally started Elysia stop clears application.server before onStop. Its actual
      // post-quiescence hook will settle the barrier; do not start a second stop operation.
      if (actualServer !== undefined && application.server !== actualServer) return;

      startFrameworkStop();
    },

    drain(): Promise<void> {
      return nativeDrain;
    },
  };

  registerNativeHttpTransport(resource, transport);
  attachedElysiaApplications.add(application);

  try {
    application.wrap((fetch) => (request, ...args) => {
      const callbackServer = args[0];

      if (
        actualServer === undefined ||
        callbackServer !== actualServer ||
        !isHostingPath(request, resource)
      )
        return fetch(request, ...args);

      if (!acceptingRequests) throw new TypeError("The Elysia Hosting request fence is closed");

      admitNativeHttpRequest(resource, request, transport);
      nativeRequestServers.set(request, actualServer);

      // The outer wrapper observes Elysia's final mapped Response on this same Request.
      return dispatchNativeBunFetch(resource, request, () => fetch(request, ...args));
    });

    application.onRequest(({ request }) => {
      const requestServer = nativeRequestServers.get(request);

      if (
        requestServer === undefined ||
        requestServer !== actualServer ||
        !isHostingPath(request, resource)
      )
        return undefined;

      return dispatchElysiaRequest(resource, request);
    });

    application.onStart((startedApplication) => {
      const startedServer = startedApplication.server;

      if (!startedServer)
        throw new TypeError("Elysia onStart did not expose its actual Bun server");

      if (!acceptingRequests)
        throw new TypeError("Elysia cannot listen after its Hosting integration has closed");

      if (actualServer !== undefined && actualServer !== startedServer)
        throw new TypeError("Elysia replaced the server owned by this Hosting attachment");

      actualServer = startedServer;
    });

    application.onStop(() => {
      // Stock BunAdapter reaches onStop only after its native stop and request quiescence.
      frameworkStopObserved = true;
      fenceRequests();
      fulfillNativeDrain();

      try {
        return resource.close();
      } catch (cause) {
        return Promise.reject(cause);
      }
    });
  } catch (cause) {
    // A partial attachment owns the resource; begin its close and preserve the setup failure.
    try {
      void resource.close().catch(() => undefined);
    } catch {
      // Preserve the original Elysia hook-registration failure.
    }

    throw cause;
  }

  return Object.freeze({
    get server(): Application["server"] {
      return application.server;
    },

    close(): Promise<void> {
      if (hostingClosePromise) return hostingClosePromise;

      let resolveClose!: () => void;
      let rejectClose!: (cause: unknown) => void;

      hostingClosePromise = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      let resourceClose: Promise<void>;

      try {
        resourceClose = resource.close();
      } catch (cause) {
        resourceClose = Promise.reject(cause);
      }

      const frameworkClose = frameworkStopPromise;
      const operations = frameworkClose ? [resourceClose, frameworkClose] : [resourceClose];

      void Promise.allSettled(operations).then((results) => {
        const failures: unknown[] = [];

        for (const result of results)
          if (
            result.status === "rejected" &&
            !failures.some((failure) => Object.is(failure, result.reason))
          )
            failures.push(result.reason);

        if (failures.length === 1) rejectClose(failures[0]);
        else if (failures.length > 1)
          rejectClose(new AggregateError(failures, "Elysia and Hosting could not close cleanly"));
        else resolveClose();
      });

      return hostingClosePromise;
    },
  });
}

function isHostingPath(request: Request, resource: ServerResource): boolean {
  const pathname = new URL(request.url).pathname;

  return (
    isWithinPath(pathname, resource.host.mount.pathname) ||
    isWithinPath(pathname, resource.host.mount.assetPath)
  );
}

function isWithinPath(pathname: string, prefix: string): boolean {
  if (prefix === "/") return true;

  const canonicalPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;

  return pathname === canonicalPrefix || pathname.startsWith(canonicalPrefix + "/");
}

function dispatchElysiaRequest(
  resource: ServerResource,
  request: Request,
): Promise<Response | undefined> {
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
      if (delivered) throw new TypeError("Native Elysia dispatch delivered more than one response");

      if (response === undefined) {
        delivered = true;
        resolveResponse?.(undefined);
        resolveResponse = undefined;
        rejectResponse = undefined;
        return;
      }

      const hasResponseBody = use.enrollResponseBody(response) !== null;

      if (!bunFetchUse) {
        const cause = new TypeError("The Elysia response has no exact Runtime request-use owner");

        return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
      }

      let selectedResponse: Response;

      try {
        const envelope = await bunFetchUse.projectOriginalResponse(response);

        // Elysia maps onRequest return values. borrow() lets its mapper clone while the Runtime
        // continues owning the original Host response and body.
        selectedResponse = borrow(envelope);
      } catch (cause) {
        return rejectUndeliveredResponse(response, use, hasResponseBody, cause);
      }

      const transportDrain = nativeHttpTransportDrain(resource, request);

      delivered = true;
      const resolveNow = resolveResponse;

      resolveResponse = undefined;
      rejectResponse = undefined;
      resolveNow?.(selectedResponse);
      response = undefined;

      return transportDrain;
    },
  );

  void dispatch.catch((cause: unknown) => {
    const rejectNow = rejectResponse;

    rejectResponse = undefined;
    resolveResponse = undefined;

    if (!delivered) {
      delivered = true;
      rejectNow?.(cause);
    }
  });

  return responseReady;
}

async function rejectUndeliveredResponse(
  response: Response,
  use: import("../native-http-lifetime.ts").NativeHttpRequestUse,
  hasResponseBody: boolean,
  cause: unknown,
): Promise<never> {
  if (hasResponseBody) {
    try {
      await use.cancelResponseBody(response, cause);
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Elysia could not cancel an undelivered Host response",
      );
    }
  }

  throw cause;
}
