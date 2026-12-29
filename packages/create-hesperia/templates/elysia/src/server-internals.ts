import { resolve } from "node:path";
import {
  createTargetedHost,
  readTargetedBuild,
  type TargetedHostResource,
} from "@hesperia/hosting";

type BrowserResource = Extract<TargetedHostResource, { readonly kind: "browser" }>;
type TargetedReadback = Awaited<ReturnType<typeof readTargetedBuild>>;

function isInProcessTargetedCapture(
  capture: TargetedReadback,
): capture is Exclude<TargetedReadback, { readonly control: { readonly kind: "static" } }> {
  return capture.control.kind !== "static";
}

let browserResource: BrowserResource | undefined;
let shuttingDown = false;
let shutdownPromise: Promise<void> | undefined;

/**
 * Route a request through the browser host while its admission gate is open.
 * @param request - Request for the browser host or the generated Elysia API.
 * @returns The browser response, or `undefined` so Elysia can handle the request; shutdown fences
 * browser hosting only and lets authored API routes continue.
 */
export function handleHesperiaRequest(request: Request): Response | undefined {
  if (shuttingDown) return undefined;

  return browserResource?.host.handle(request);
}

/**
 * Initialize the generated Elysia integration from a captured browser production build.
 * @param root - Project root containing `.hesperia/build`; defaults to the current directory.
 * @returns Resolves after the browser target host is validated and retained.
 * @throws {TypeError} Through rejection for an invalid capture or unsupported target. Read and
 * host-construction failures retain their rejection; an unexpected target close failure is
 * aggregated with the unsupported-target error.
 */
export async function initializeHesperiaHost(root = process.cwd()): Promise<void> {
  const build = await readTargetedBuild(resolve(root, ".hesperia/build"));

  if (!isInProcessTargetedCapture(build))
    throw new TypeError("The generated Elysia integration requires a browser host");

  const resource = await createTargetedHost(build);

  if (resource.kind !== "browser") {
    const error = new TypeError("The generated Elysia integration requires a browser host");

    try {
      await resource.close();
    } catch (cause) {
      throw new AggregateError([error, cause], "Could not close an unsupported Hesperia host", {
        cause: error,
      });
    }

    throw error;
  }

  browserResource = resource;
}

/**
 * Close browser admission and join the claimed-body drain with listener shutdown.
 * @param stopListener - Starts listener shutdown; synchronous throws and rejections are observed.
 * @returns The same cached promise for every call.
 * @throws Rejection with the original single failure reason, including `undefined`, or an
 * `AggregateError` ordered as browser-close then listener-stop reasons when both fail.
 */
export function shutdownHesperiaHost(
  stopListener: () => Promise<unknown> | undefined,
): Promise<void> {
  if (shutdownPromise) return shutdownPromise;

  let resolveShutdown!: () => void;
  let rejectShutdown!: (reason: unknown) => void;

  const pending = new Promise<void>((resolve, reject) => {
    resolveShutdown = resolve;
    rejectShutdown = reject;
  });

  shutdownPromise = pending;
  shuttingDown = true;

  const resourceClose = captureOperation(() => browserResource?.close());
  const listenerStop = captureOperation(stopListener);

  void Promise.allSettled([resourceClose, listenerStop]).then((results) => {
    const failures: unknown[] = [];

    if (results[0]!.status === "rejected") failures.push(results[0]!.reason);

    if (results[1]!.status === "rejected") failures.push(results[1]!.reason);

    if (failures.length === 0) resolveShutdown();
    else if (failures.length === 1) rejectShutdown(failures[0]);
    else rejectShutdown(new AggregateError(failures, "Hesperia Elysia shutdown failed"));
  });

  return pending;
}

function captureOperation(operation: () => unknown): Promise<unknown> {
  try {
    return Promise.resolve(operation());
  } catch (reason) {
    return Promise.reject(reason);
  }
}
