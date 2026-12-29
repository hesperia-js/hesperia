import type { ApplicationHost, AsyncServerApplicationHost, ServerRequestEntry } from "./index.ts";
import { createBrowserFetchHost, createServerFetchHost } from "./fetch-host.ts";
import { isRecord } from "./hosting-record.ts";
import type { DecodedWorkerCaptureDataV2 } from "./worker-capture.ts";

export { decodeWorkerCaptureDataV2 } from "./worker-capture.ts";
export type { DecodedWorkerCaptureDataV2 } from "./worker-capture.ts";

/**
 * Compose a browser-only Fetch host from the result of `decodeWorkerCaptureDataV2`.
 *
 * The fixed generated main must await decoding before it performs any selected literal
 * application import. This composition helper neither performs nor proves that ordering.
 *
 * @param decoded - The owned capture returned by `decodeWorkerCaptureDataV2`.
 * @returns A host whose `handle` method synchronously returns a response or `undefined` when
 * unclaimed, using the exact decoded deployment and asset maps.
 * @throws {TypeError} Synchronously when the capture contains Hosting V3 or its public-file map
 * presence does not match the Hosting version, or host artifacts cannot be composed. Errors during
 * request handling are thrown synchronously by the returned host's `handle` method.
 */
export function createWorkerBrowserHost(decoded: DecodedWorkerCaptureDataV2): ApplicationHost {
  if (decoded.hosting.version === 3)
    throw new TypeError("Worker browser hosting does not accept server-page records");

  if (decoded.hosting.version === 1 && decoded.publicFiles !== undefined)
    throw new TypeError("Hosting V1 worker captures do not include a public-file map");

  if (decoded.hosting.version === 2 && decoded.publicFiles === undefined)
    throw new TypeError("Hosting V2 worker captures require a public-file map");

  return createBrowserFetchHost({
    mountPathname: decoded.deployment.mountPathname,
    generatedAssets: decoded.deployment.generatedAssets,
    startupAsset: decoded.hosting.startupAsset,
    assets: decoded.managedAssets,
    publicFiles: decoded.publicFiles,
  });
}

/**
 * Compose an SSR Fetch host from a decoded worker capture and its already loaded entry export.
 *
 * The fixed generated main must await `decodeWorkerCaptureDataV2` before it performs the selected
 * literal import for the selected server or static-serving page entry. The package owner must authenticate the
 * exact registered source bytes and closed module graph before launching that main. The caller
 * must supply the selected export. This function performs no import,
 * package-closure verification, or proof that the required pre-import order was followed.
 *
 * @param decoded - The owned Hosting V3 capture returned by `decodeWorkerCaptureDataV2`.
 * @param actualEntry - The already loaded `ServerRequestEntry` export selected by the captured
 * first page's `serverEntry`; its build identity and `renderRequest` callable are checked here.
 * Supplying the matching export is the caller's responsibility; this function cannot establish
 * its module provenance.
 * @returns A host whose `handle` method resolves to a response or `undefined` when unclaimed,
 * using the exact decoded deployment and asset maps.
 * @throws {TypeError} Synchronously when Hosting V3, the public-file map, the captured entry
 * correspondence, the supplied entry shape/build identity, or host artifact composition is
 * invalid.
 * @throws Errors from `renderRequest` or later request handling reject the host's `handle` promise.
 */
export function createWorkerServerHost(
  decoded: DecodedWorkerCaptureDataV2,
  actualEntry: unknown,
): AsyncServerApplicationHost {
  if (decoded.hosting.version !== 3)
    throw new TypeError("Worker server hosting requires a Hosting V3 record");

  const { publicFiles } = decoded;

  if (publicFiles === undefined)
    throw new TypeError("Hosting V3 worker captures require a public-file map");

  const firstPage = decoded.hosting.serverPages[0] ?? decoded.hosting.staticServingPages?.[0];

  if (!firstPage)
    throw new TypeError("Worker server hosting requires a captured server-page entry");

  if (!decoded.serverModules.some((module) => module.path === firstPage.serverEntry.path))
    throw new TypeError("Worker server entry is absent from the captured module correspondence");

  if (!isRecord(actualEntry))
    throw new TypeError("Worker server entry must be an already loaded entry record");

  const buildIdentity = actualEntry.buildIdentity;
  const renderMethod = actualEntry.renderRequest;

  if (buildIdentity !== firstPage.buildIdentity)
    throw new TypeError("Worker server entry build identity does not match the captured plan");

  assertWorkerServerRenderMethod(renderMethod);
  assertWorkerServerEntry(actualEntry, buildIdentity, renderMethod);

  return createServerFetchHost({
    mountPathname: decoded.deployment.mountPathname,
    generatedAssets: decoded.deployment.generatedAssets,
    startupAsset: decoded.hosting.startupAsset,
    assets: decoded.managedAssets,
    publicFiles,
    serverPages: decoded.hosting.serverPages,
    ...(decoded.hosting.staticServingPages
      ? { staticServingPages: decoded.hosting.staticServingPages }
      : {}),
    ...(decoded.hosting.buildIdentity ? { buildIdentity: decoded.hosting.buildIdentity } : {}),
    ...(decoded.hosting.routeData ? { routeData: decoded.hosting.routeData } : {}),
    ...(decoded.hosting.routeLoadPrograms
      ? { routeLoadPrograms: decoded.hosting.routeLoadPrograms }
      : {}),
    entry: actualEntry,
    renderRequest: renderMethod,
  });
}

function assertWorkerServerEntry(
  value: unknown,
  buildIdentity: unknown,
  renderRequest: unknown,
): asserts value is ServerRequestEntry {
  if (!isRecord(value) || typeof buildIdentity !== "string" || typeof renderRequest !== "function")
    throw new TypeError("Worker server entry must be an already loaded entry record");
}

function assertWorkerServerRenderMethod(
  value: unknown,
): asserts value is ServerRequestEntry["renderRequest"] {
  if (typeof value !== "function")
    throw new TypeError("Worker server entry must provide a renderRequest function");
}
