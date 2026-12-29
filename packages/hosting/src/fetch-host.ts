import { relativeGeneratedRequestPath } from "./generated-assets.ts";
import { classifyBrowserStaticPath, type BrowserStaticRoutingV1 } from "./static-routing.ts";
import type {
  ApplicationHost,
  AsyncServerApplicationHost,
  HostingRouteDataEntryV1,
  HostingRouteLoadProgramV1,
  HostingServerPagePlan,
  HostingStaticServingPagePlanV1,
  ServerRouteDataOutcomeV1,
  ServerRequestEntry,
} from "./index.ts";
import { createBrowserArtifacts } from "./browser-artifacts.ts";
import type { BrowserArtifacts, RouteDataBootstrapV1 } from "./browser-artifacts.ts";
import { projectServerError, type ResolvedGeneratedAssets } from "hesperia/runtime";
import { assertCanonicalAssetPath, digestHex } from "./hosting-record.ts";
import type { NativeHttpRequestUse } from "./native-http-lifetime.ts";

const routeDataMediaType = "application/vnd.hesperia.route-data+json;version=1";

const nativeReflectApply = Reflect.apply;
const nativeObjectFreeze = Object.freeze;
const nativeResponseBodyGetter = Object.getOwnPropertyDescriptor(Response.prototype, "body")?.get;
const nativeResponseStatusGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "status",
)?.get;
const nativeResponseStatusTextGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "statusText",
)?.get;
const nativeResponseHeadersGetter = Object.getOwnPropertyDescriptor(
  Response.prototype,
  "headers",
)?.get;
const nativeReadableStreamCancel = ReadableStream.prototype.cancel;
const nativeHeadersConstructor = Headers;
const nativeHeadersForEach = Headers.prototype.forEach;
const nativeHeadersAppend = Headers.prototype.append;
const nativeHeadersGetSetCookie = Headers.prototype.getSetCookie;

/** @internal Captured before authored entry evaluation for the V3 fixed Host construction path. */
export type NativeHostSealV1 = <T extends object>(value: T) => T;

/** @internal Capture the intrinsic used to seal the exact native entry and Host objects. */
export function captureNativeHostSealV1(): NativeHostSealV1 {
  return <T extends object>(value: T): T => nativeObjectFreeze(value) as T;
}

/** @internal Keep V2's dynamic Object.freeze path while allowing V3 to use its captured sealer. */
export function sealNativeHostValueV1<T extends object>(value: T, hostSeal?: NativeHostSealV1): T {
  return hostSeal ? hostSeal(value) : Object.freeze(value);
}

export interface FetchHostAsset {
  readonly blob: Blob;
  readonly contentType: string;
}

export interface BrowserFetchHostInput {
  readonly mountPathname: string;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly startupAsset: string;
  readonly assets: ReadonlyMap<string, FetchHostAsset>;
  readonly publicFiles?: ReadonlyMap<string, FetchHostAsset>;
  readonly deploymentRoutes?: {
    readonly applicationOrigin: string | undefined;
    readonly routing: BrowserStaticRoutingV1 | undefined;
  };
}

export interface ServerFetchHostInput extends Omit<BrowserFetchHostInput, "publicFiles"> {
  readonly publicFiles: ReadonlyMap<string, FetchHostAsset>;
  readonly serverPages: readonly HostingServerPagePlan[];
  readonly staticServingPages?: readonly HostingStaticServingPagePlanV1[];
  readonly buildIdentity?: string;
  readonly routeData?: HostingRouteDataEntryV1;
  readonly routeLoadPrograms?: readonly HostingRouteLoadProgramV1[];
  readonly entry: ServerRequestEntry;
  readonly renderRequest: ServerRequestEntry["renderRequest"];
}

/** Compose the Fetch handler over an already validated browser capture. */
export function createBrowserFetchHost(
  input: BrowserFetchHostInput,
  browserArtifacts?: BrowserArtifacts,
): ApplicationHost {
  const artifacts =
    browserArtifacts ??
    createBrowserArtifacts(input.mountPathname, input.startupAsset, input.generatedAssets);
  const { assetPath, managedStartupURL, startupWrapper, document } = artifacts;
  const mount = Object.freeze({ pathname: input.mountPathname, assetPath });

  return Object.freeze({
    generatedAssets: input.generatedAssets,
    mount,

    handle(request: Request): Response | undefined {
      const routes = input.deploymentRoutes;
      const resourceResponse = routes
        ? respondToBrowserDeployment(request, input, mount.assetPath, startupWrapper)
        : respondToStaticRequest(
            request,
            input.mountPathname,
            assetPath,
            managedStartupURL,
            startupWrapper,
            input.assets,
            input.publicFiles,
          );

      if (resourceResponse !== undefined) return resourceResponse;

      const url = new URL(request.url);

      if (routes?.applicationOrigin !== undefined && url.origin !== routes.applicationOrigin)
        return undefined;

      if (!isWithinPathname(url.pathname, input.mountPathname)) return undefined;

      if (
        (request.method !== "GET" && request.method !== "HEAD") ||
        !acceptsHTML(request.headers.get("accept"))
      )
        return undefined;

      return staticResponse(request, document);
    },
  });
}

function respondToBrowserDeployment(
  request: Request,
  input: BrowserFetchHostInput,
  assetPath: string,
  wrapperBlob: Blob,
): Response | undefined {
  const { mountPathname, generatedAssets, assets, publicFiles, deploymentRoutes } = input;
  const { applicationOrigin, routing } = deploymentRoutes ?? {};
  const url = new URL(request.url);
  const pathname = url.pathname;
  const onApplicationOrigin = applicationOrigin === undefined || url.origin === applicationOrigin;
  const generated =
    generatedAssets.root.kind === "path" && !onApplicationOrigin
      ? undefined
      : relativeGeneratedRequestPath(url, generatedAssets);

  if (generated === "startup.js") return staticResponse(request, wrapperBlob);

  if (generated?.startsWith("assets/")) {
    const logicalPath = `/${generated}`;

    try {
      assertCanonicalAssetPath(logicalPath, "asset path");
    } catch {
      return new Response(null, { status: 404 });
    }

    const asset = assets.get(logicalPath);

    if (asset) return staticResponse(request, asset.blob, asset.contentType);

    if (onApplicationOrigin && !isWithinPathname(pathname, assetPath)) {
      if (isWithinPathname(pathname, mountPathname)) {
        const publicPath = mountPathname === "/" ? pathname : pathname.slice(mountPathname.length);
        const publicFile = publicFiles?.get(publicPath);

        if (publicFile)
          return request.method === "GET" || request.method === "HEAD"
            ? staticResponse(request, publicFile.blob, publicFile.contentType)
            : undefined;
      }

      if (routing && classifyBrowserStaticPath(routing, url, mountPathname).kind === "page")
        return undefined;
    }

    return new Response(null, { status: 404 });
  }

  if (!onApplicationOrigin) return undefined;

  if (isWithinPathname(pathname, assetPath)) return new Response(null, { status: 404 });

  if (!isWithinPathname(pathname, mountPathname)) return undefined;

  const publicPath = mountPathname === "/" ? pathname : pathname.slice(mountPathname.length);
  const publicFile = publicFiles?.get(publicPath);

  if (publicFile && (request.method === "GET" || request.method === "HEAD"))
    return staticResponse(request, publicFile.blob, publicFile.contentType);

  return undefined;
}

/**
 * Compose the Fetch handler over an already validated server capture and loaded entry.
 * The caller owns module loading and closure proof; this function performs no import or registration.
 */
export function createServerFetchHost(
  input: ServerFetchHostInput,
  hostSeal?: NativeHostSealV1,
): AsyncServerApplicationHost {
  const buildIdentity =
    input.buildIdentity ??
    input.serverPages[0]?.buildIdentity ??
    input.staticServingPages?.[0]?.buildIdentity;

  if (input.serverPages.length === 0 && !input.staticServingPages?.length && !input.routeData)
    throw new TypeError("A server Fetch Host requires a page or route-data entry");

  if (input.routeData && (!buildIdentity || !input.routeLoadPrograms))
    throw new TypeError(
      "A route-data Host requires its build identity and checked loader population",
    );

  const routePlans = new Map<string, HostingServerPagePlan>();

  for (const page of input.serverPages) {
    const identity = serverRouteIdentity(
      readServerRouteView(page, "captured server page plan"),
      page.routeId,
    );

    if (routePlans.has(identity))
      throw new TypeError("captured server route-view identity is duplicated");

    routePlans.set(identity, page);
  }

  const staticPlans = new Map<string, HostingStaticServingPagePlanV1>();

  for (const page of input.staticServingPages ?? []) {
    if (
      staticPlans.has(page.routeId) ||
      routePlans.has(serverRouteIdentity("page", page.routeId)) ||
      page.buildIdentity !== buildIdentity
    )
      throw new TypeError("captured static route identity or build is inconsistent");

    staticPlans.set(page.routeId, page);
  }

  const context = sealNativeHostValueV1(
    {
      mountPath: input.mountPathname,
      buildIdentity,
      generatedAssets: input.generatedAssets,
      serverPages: input.serverPages,
      ...(input.staticServingPages ? { staticServingPages: input.staticServingPages } : {}),
      ...(input.routeData ? { routeDataCapability: input.routeData } : {}),
      ...(input.routeLoadPrograms ? { routeLoadPrograms: input.routeLoadPrograms } : {}),
    },
    hostSeal,
  );
  const routeDataBootstrap: RouteDataBootstrapV1 | undefined =
    input.routeData && input.routeLoadPrograms && buildIdentity
      ? sealNativeHostValueV1(
          {
            buildIdentity,
            renderIdentity: input.routeData.renderIdentity,
            routeLoadPrograms: input.routeLoadPrograms,
          },
          hostSeal,
        )
      : undefined;
  const { assetPath, managedStartupURL, startupWrapper, document } = createBrowserArtifacts(
    input.mountPathname,
    input.startupAsset,
    input.generatedAssets,
    undefined,
    routeDataBootstrap,
  );
  const mount = sealNativeHostValueV1({ pathname: input.mountPathname, assetPath }, hostSeal);

  return sealNativeHostValueV1(
    {
      generatedAssets: input.generatedAssets,
      mount,

      async handle(
        request: Request,
        nativeUse?: NativeHttpRequestUse,
      ): Promise<Response | undefined> {
        const resourceResponse = respondToStaticRequest(
          request,
          input.mountPathname,
          assetPath,
          managedStartupURL,
          startupWrapper,
          input.assets,
          input.publicFiles,
          nativeUse,
        );

        if (resourceResponse !== undefined) return resourceResponse;

        if (!isWithinPathname(new URL(request.url).pathname, input.mountPathname)) return undefined;

        const methodAllowed = request.method === "GET" || request.method === "HEAD";
        const routeDataRequested =
          methodAllowed &&
          acceptsRouteData(request.headers.get("accept")) &&
          input.routeData !== undefined;
        const htmlRequested = methodAllowed && acceptsHTML(request.headers.get("accept"));

        if (!routeDataRequested && !htmlRequested) return undefined;

        if (
          !routeDataRequested &&
          input.routeData &&
          input.serverPages.length === 0 &&
          staticPlans.size === 0
        )
          return routeDataBrowserDocumentResponse(request, document, nativeUse);

        const requestContext: Parameters<ServerRequestEntry["renderRequest"]>[1] =
          routeDataRequested
            ? sealNativeHostValueV1(
                {
                  ...context,
                  routeDataRequest: sealNativeHostValueV1(
                    { version: 1 as const, mediaType: routeDataMediaType },
                    hostSeal,
                  ),
                },
                hostSeal,
              )
            : context;
        const outcome = await (hostSeal
          ? nativeReflectApply(input.renderRequest, input.entry, [request, requestContext])
          : input.renderRequest.call(input.entry, request, requestContext));

        if (outcome === undefined)
          return htmlRequested && input.routeData
            ? routeDataBrowserDocumentResponse(request, document, nativeUse)
            : undefined;

        if (
          typeof outcome !== "object" ||
          outcome === null ||
          Array.isArray(outcome) ||
          typeof outcome.kind !== "string"
        )
          throw new TypeError("server entry returned an invalid outcome");

        const routeId = outcome.routeId;

        if (typeof routeId !== "string")
          throw new TypeError("server outcome route identity is not captured");

        const view = readServerRouteView(outcome, "server outcome");
        const routePlan = routePlans.get(serverRouteIdentity(view, routeId));
        const staticPlan = view === "page" ? staticPlans.get(routeId) : undefined;

        if (routeDataRequested) {
          const capability = input.routeLoadPrograms?.find(
            (program) => program.view === view && program.routeId === routeId,
          );

          if (!capability || capability.actionRouteIds.length === 0)
            throw new TypeError("A route-data response has no checked Host loader capability");

          if (outcome.kind === "route-data")
            return routeDataResponse(
              request,
              outcome,
              buildIdentity!,
              input.routeData!,
              capability,
              nativeUse,
            );

          if (outcome.kind !== "raw-response")
            throw new TypeError("A data-only request returned a page or document outcome");
        } else if (!routePlan && !staticPlan)
          throw new TypeError("server outcome route identity is not captured");

        if (
          !routePlan &&
          !(routeDataRequested && outcome.kind === "raw-response") &&
          !(staticPlan && (outcome.kind === "static-response" || outcome.kind === "failure"))
        )
          throw new TypeError("server outcome route identity is not captured");

        switch (outcome.kind) {
          case "static-response": {
            const explicitView = Object.getOwnPropertyDescriptor(outcome, "view");

            if (
              routeDataRequested ||
              !staticPlan ||
              view !== "page" ||
              !explicitView ||
              !("value" in explicitView) ||
              explicitView.value !== "page" ||
              !(outcome.response instanceof Response)
            )
              throw new TypeError(
                "static response requires its captured static page and native Response",
              );

            if (request.method === "HEAD") return withoutResponseBody(outcome.response, nativeUse);
            if (nativeUse) nativeUse.enrollResponseBody(outcome.response);
            return outcome.response;
          }
          case "document": {
            if (!routePlan) throw new TypeError("A server document has no captured page plan");

            if (routePlan.projection.delivery !== "complete")
              throw new TypeError("a progressive route cannot return a buffered document");

            const html = outcome.html;
            const status =
              outcome.status === undefined
                ? view === "not-found"
                  ? 404
                  : undefined
                : outcome.status;
            const routeHeaders = outcome.headers;

            if (typeof html !== "string")
              throw new TypeError("server document outcome must include HTML text");

            if (status !== undefined && typeof status !== "number")
              throw new TypeError("server document status must be a number");

            if (view === "not-found" && status !== 404 && status !== 500)
              throw new TypeError("a not-found document status must be 404 or 500");

            const body = new Blob([html]);
            const headers = new Headers(routeHeaders);

            if (!headers.has("content-type"))
              headers.set("content-type", "text/html; charset=utf-8");

            if (!headers.has("content-length")) headers.set("content-length", String(body.size));

            const responseInit = { status, headers };
            const response = nativeUse
              ? nativeUse.createBlobResponse(body, responseInit)
              : new Response(body, responseInit);

            return request.method === "HEAD" ? withoutResponseBody(response, nativeUse) : response;
          }

          case "progressive-document": {
            if (!routePlan) throw new TypeError("A progressive response has no captured page plan");

            if (routePlan.projection.delivery !== "progressive")
              throw new TypeError("a complete route cannot return a progressive document");

            const response = outcome.response;

            if (!(response instanceof Response))
              throw new TypeError("progressive-document outcome must include its native Response");

            if (view === "not-found")
              assertNotFoundResponseStatus(readNativeResponseStatus(response));

            return request.method === "HEAD" ? withoutResponseBody(response, nativeUse) : response;
          }

          case "redirect": {
            if (typeof outcome.status !== "number")
              throw new TypeError("server redirect outcome must include a numeric status");

            const validatedRedirect = Response.redirect(request.url, outcome.status);

            if (typeof outcome.location !== "string")
              throw new TypeError("server redirect outcome must include a location");

            const headers = new Headers(validatedRedirect.headers);

            headers.set("location", outcome.location);

            return bodylessResponse({ status: outcome.status, headers }, nativeUse);
          }

          case "not-found":
            assertTerminalServerOutcome(outcome, "not-found");

            return frameworkDocumentResponse(
              request,
              404,
              "<!doctype html><html><head></head><body><h1>Not Found</h1></body></html>",
              nativeUse,
            );

          case "failure": {
            assertTerminalServerOutcome(outcome, "failure");

            const errorDescriptor = Object.getOwnPropertyDescriptor(outcome, "error")!;
            const headersDescriptor = Object.getOwnPropertyDescriptor(outcome, "headers");
            const selectedHeaders =
              headersDescriptor && "value" in headersDescriptor
                ? (headersDescriptor.value as HeadersInit | undefined)
                : undefined;
            const projection = projectServerError(errorDescriptor.value);

            if (projection.status !== 500 || projection.message !== "Internal Server Error")
              throw new TypeError("server error projector returned an unsupported projection");

            const serializedProjection = JSON.stringify(projection, null, 2);

            if (typeof serializedProjection !== "string")
              throw new TypeError("server error projector returned a nonserializable projection");

            const html =
              "<!doctype html><html><head></head><body><h1>" +
              escapeErrorProjectionText(projection.message) +
              "</h1><pre>" +
              escapeErrorProjectionText(serializedProjection) +
              "</pre></body></html>";

            return frameworkDocumentResponse(
              request,
              projection.status,
              html,
              nativeUse,
              selectedHeaders,
            );
          }

          case "raw-response": {
            if (!(outcome.response instanceof Response))
              throw new TypeError("raw-response outcome must include a native Response");

            if (request.method === "HEAD") return withoutResponseBody(outcome.response, nativeUse);

            if (nativeUse) nativeUse.enrollResponseBody(outcome.response);

            return outcome.response;
          }

          default:
            throw new TypeError("server entry returned an unrecognized outcome");
        }
      },
    },
    hostSeal,
  );
}

async function routeDataBrowserDocumentResponse(
  request: Request,
  document: Blob,
  nativeUse?: NativeHttpRequestUse,
): Promise<Response> {
  const headers = new Headers({
    "content-type": document.type || "text/html; charset=utf-8",
    "content-length": String(document.size),
  });

  addAcceptToVary(headers);
  const response = nativeUse
    ? nativeUse.createBlobResponse(document, { status: 200, headers })
    : new Response(document, { status: 200, headers });

  return request.method === "HEAD" ? await withoutResponseBody(response, nativeUse) : response;
}

function acceptsRouteData(accept: string | null): boolean {
  return accept?.trim().toLowerCase() === routeDataMediaType;
}

async function routeDataResponse(
  request: Request,
  outcome: ServerRouteDataOutcomeV1,
  buildIdentity: string,
  routeData: HostingRouteDataEntryV1,
  capability: HostingRouteLoadProgramV1,
  nativeUse?: NativeHttpRequestUse,
): Promise<Response> {
  request.signal.throwIfAborted();

  if (
    outcome.buildIdentity !== buildIdentity ||
    outcome.renderIdentity !== routeData.renderIdentity ||
    outcome.routeId !== capability.routeId ||
    outcome.view !== capability.view ||
    capability.actionRouteIds.length === 0 ||
    !isRouteParams(outcome.params) ||
    typeof outcome.querySearch !== "string" ||
    outcome.querySearch !== new URL(request.url).search
  )
    throw new TypeError("server route-data outcome differs from the captured Host capability");

  if (
    (outcome.view === "page" && outcome.status !== 200 && outcome.status !== 500) ||
    (outcome.view === "not-found" && outcome.status !== 404 && outcome.status !== 500) ||
    (outcome.status === 500) !== (outcome.failure !== undefined)
  )
    throw new TypeError("server route-data status and failure outcome do not agree");

  if (outcome.failure) {
    if (
      typeof outcome.failure.producingRouteId !== "string" ||
      !capability.actionRouteIds.includes(outcome.failure.producingRouteId) ||
      !isSafeErrorProjection(outcome.failure.error)
    )
      throw new TypeError("server route-data failure has no safe Error projection");
  }

  const graph = outcome.transfer.graph;

  if (
    outcome.transfer.version !== 1 ||
    typeof graph !== "object" ||
    graph === null ||
    Array.isArray(graph) ||
    graph.version !== 1 ||
    graph.root === undefined ||
    !Array.isArray(graph.objects) ||
    graph.objects.some(
      (entry) =>
        entry === null ||
        typeof entry !== "object" ||
        entry.type === "native-reference" ||
        entry.type === "render-reference",
    )
  )
    throw new TypeError("server route-data transfer is invalid");

  const envelope = {
    version: 1,
    kind: "route-data",
    buildIdentity: outcome.buildIdentity,
    renderIdentity: outcome.renderIdentity,
    view: outcome.view,
    routeId: outcome.routeId,
    params: outcome.params,
    querySearch: outcome.querySearch,
    status: outcome.status,
    transfer: outcome.transfer,
    ...(outcome.failure ? { failure: outcome.failure } : {}),
  };
  const serialized = JSON.stringify(envelope);

  if (typeof serialized !== "string")
    throw new TypeError("server route-data outcome is not JSON serializable");

  const body = new Blob([serialized]);
  const headers = new Headers(outcome.headers);

  headers.set("content-type", routeDataMediaType);
  headers.set("content-length", String(body.size));
  addAcceptToVary(headers);

  if (!headers.has("etag")) {
    const digest = await digestHex(await body.arrayBuffer());

    headers.set("etag", String.fromCharCode(34) + digest + String.fromCharCode(34));
  }

  request.signal.throwIfAborted();

  const conditionalStatus =
    outcome.status === 200 ? routeDataPreconditionStatus(request, headers) : undefined;

  if (conditionalStatus === 304 || conditionalStatus === 412) {
    headers.delete("content-length");

    return bodylessResponse({ status: conditionalStatus, headers }, nativeUse);
  }

  if (request.method === "HEAD")
    return bodylessResponse({ status: outcome.status, headers }, nativeUse);

  const response = nativeUse
    ? nativeUse.createBlobResponse(body, { status: outcome.status, headers })
    : new Response(body, { status: outcome.status, headers });

  try {
    request.signal.throwIfAborted();
  } catch (reason) {
    const failures: unknown[] = [reason];

    try {
      if (nativeUse) await nativeUse.cancelResponseBody(response, reason);
      else await response.body?.cancel(reason);
    } catch (cleanupError) {
      failures.push(cleanupError);
    }

    if (failures.length > 1)
      throw new AggregateError(failures, "Route-data response cancellation and cleanup failed");

    throw reason;
  }

  return response;
}

function isRouteParams(value: unknown): value is Readonly<Record<string, string>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;

  const descriptors = Object.getOwnPropertyDescriptors(value);

  return Object.entries(descriptors).every(
    ([key, descriptor]) =>
      key.length > 0 &&
      descriptor.enumerable &&
      "value" in descriptor &&
      typeof descriptor.value === "string",
  );
}

function isSafeErrorProjection(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const status = descriptors.status;
  const message = descriptors.message;

  return Boolean(
    status &&
    "value" in status &&
    status.value === 500 &&
    message &&
    "value" in message &&
    message.value === "Internal Server Error",
  );
}

function addAcceptToVary(headers: Headers): void {
  const current = headers.get("vary");

  if (current === "*") return;

  if (current?.split(",").some((value) => value.trim().toLowerCase() === "accept")) return;

  headers.set("vary", current ? current + ", Accept" : "Accept");
}

function routeDataPreconditionStatus(request: Request, headers: Headers): 304 | 412 | undefined {
  const currentTag = headers.get("etag");
  const ifMatch = request.headers.get("if-match");

  if (ifMatch !== null && !matchesEntityTagCondition(ifMatch, currentTag, false)) return 412;

  const lastModified = parseHttpDate(headers.get("last-modified"));
  const ifUnmodifiedSince = request.headers.get("if-unmodified-since");

  if (
    ifMatch === null &&
    lastModified !== undefined &&
    ifUnmodifiedSince !== null &&
    (parseHttpDate(ifUnmodifiedSince) ?? Number.POSITIVE_INFINITY) < lastModified
  )
    return 412;

  const ifNoneMatch = request.headers.get("if-none-match");

  if (ifNoneMatch !== null)
    return matchesEntityTagCondition(ifNoneMatch, currentTag, true) ? 304 : undefined;

  const ifModifiedSince = request.headers.get("if-modified-since");

  if (
    lastModified !== undefined &&
    ifModifiedSince !== null &&
    (parseHttpDate(ifModifiedSince) ?? Number.NEGATIVE_INFINITY) >= lastModified
  )
    return 304;

  return undefined;
}

function matchesEntityTagCondition(
  condition: string,
  currentTag: string | null,
  weakComparison: boolean,
): boolean {
  if (condition.trim() === "*") return true;
  if (!currentTag) return false;

  const candidates: string[] = [];
  let start = 0;
  let quoted = false;

  for (let index = 0; index < condition.length; index++) {
    if (condition.charCodeAt(index) === 34) quoted = !quoted;
    else if (condition[index] === "," && !quoted) {
      candidates.push(condition.slice(start, index).trim());
      start = index + 1;
    }
  }

  candidates.push(condition.slice(start).trim());

  const normalize = (tag: string): string => (tag.startsWith("W/") ? tag.slice(2) : tag);

  return candidates.some((candidate) => {
    if (weakComparison) return normalize(candidate) === normalize(currentTag);

    return !candidate.startsWith("W/") && !currentTag.startsWith("W/") && candidate === currentTag;
  });
}

function parseHttpDate(value: string | null): number | undefined {
  if (value === null) return undefined;

  const parsed = Date.parse(value);

  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
}

type ServerRouteView = "page" | "not-found";

function readNativeResponseStatus(response: Response): number {
  if (!nativeResponseStatusGetter)
    throw new TypeError("The native Response status getter is unavailable");

  return nativeReflectApply(nativeResponseStatusGetter, response, []) as number;
}

function assertNotFoundResponseStatus(status: number): void {
  if (status !== 404 && status !== 500)
    throw new TypeError("a not-found progressive response status must be 404 or 500");
}

function escapeErrorProjectionText(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}

function serverRouteIdentity(view: ServerRouteView, routeId: string): string {
  return JSON.stringify([view, routeId]);
}

function readServerRouteView(value: unknown, label: string): ServerRouteView {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a record");

  const descriptor = Object.getOwnPropertyDescriptor(value, "view");

  if (!descriptor) {
    if ("view" in value) throw new TypeError(label + ".view must be an own data field");

    return "page";
  }

  if (!("value" in descriptor) || !descriptor.enumerable)
    throw new TypeError(label + ".view must be an own data field");

  if (descriptor.value !== "page" && descriptor.value !== "not-found")
    throw new TypeError(label + ".view is unsupported");

  return descriptor.value;
}

function assertTerminalServerOutcome(outcome: object, kind: "not-found" | "failure"): void {
  const prototype = Object.getPrototypeOf(outcome);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("server terminal outcome must be a plain record");

  const required = kind === "failure" ? ["kind", "routeId", "error"] : ["kind", "routeId"];
  const allowed = new Set([...required, "view", ...(kind === "failure" ? ["headers"] : [])]);
  const keys = Reflect.ownKeys(outcome);

  if (
    keys.length < required.length ||
    keys.some((key) => typeof key !== "string" || !allowed.has(key))
  )
    throw new TypeError("server terminal outcome has unexpected fields");

  for (const key of required) {
    const descriptor = Object.getOwnPropertyDescriptor(outcome, key);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError("server terminal outcome fields must be own data fields");
  }

  const view = Object.getOwnPropertyDescriptor(outcome, "view");

  if (view && (!("value" in view) || !view.enumerable))
    throw new TypeError("server terminal outcome view must be an own data field");

  if (kind === "failure") {
    const headers = Object.getOwnPropertyDescriptor(outcome, "headers");

    if (!headers) {
      if ("headers" in outcome)
        throw new TypeError("server failure headers must be an own data field");
    } else if (!("value" in headers) || !headers.enumerable)
      throw new TypeError("server failure headers must be an own data field");
  }
}

async function frameworkDocumentResponse(
  request: Request,
  status: 404 | 500,
  html: string,
  nativeUse?: NativeHttpRequestUse,
  selectedHeaders?: HeadersInit,
): Promise<Response> {
  const body = new Blob([html]);
  const headers = new Headers(selectedHeaders);

  if (!headers.has("content-type")) headers.set("content-type", "text/html; charset=utf-8");
  if (!headers.has("content-length")) headers.set("content-length", String(body.size));

  const responseInit = { status, headers };
  const response = nativeUse
    ? nativeUse.createBlobResponse(body, responseInit)
    : new Response(body, responseInit);

  return request.method === "HEAD" ? withoutResponseBody(response, nativeUse) : response;
}

function respondToStaticRequest(
  request: Request,
  mountPathname: string,
  assetPath: string,
  startupURL: string,
  wrapperBlob: Blob,
  assets: ReadonlyMap<string, FetchHostAsset>,
  publicFiles: ReadonlyMap<string, FetchHostAsset> | undefined,
  nativeUse?: NativeHttpRequestUse,
): Response | undefined {
  const pathname = new URL(request.url).pathname;

  if (isWithinPathname(pathname, assetPath)) {
    if (pathname === startupURL)
      return staticResponse(request, wrapperBlob, wrapperBlob.type, nativeUse);

    const assetPrefix = `${assetPath}/assets/`;

    if (pathname.startsWith(assetPrefix)) {
      const logicalPath = `/assets/${pathname.slice(assetPrefix.length)}`;

      try {
        assertCanonicalAssetPath(logicalPath, "asset path");
      } catch {
        return bodylessResponse({ status: 404 }, nativeUse);
      }

      const asset = assets.get(logicalPath);

      return asset
        ? staticResponse(request, asset.blob, asset.contentType, nativeUse)
        : bodylessResponse({ status: 404 }, nativeUse);
    }

    return bodylessResponse({ status: 404 }, nativeUse);
  }

  if (!isWithinPathname(pathname, mountPathname)) return undefined;

  const publicPath = mountPathname === "/" ? pathname : pathname.slice(mountPathname.length);
  const publicFile = publicFiles?.get(publicPath);

  if (publicFile && (request.method === "GET" || request.method === "HEAD"))
    return staticResponse(request, publicFile.blob, publicFile.contentType, nativeUse);

  return undefined;
}

async function withoutResponseBody(
  response: Response,
  nativeUse?: NativeHttpRequestUse,
): Promise<Response> {
  const body = nativeUse
    ? nativeUse.enrollResponseBody(response)
    : readNativeResponseBody(response);

  if (body === null) return response;

  let metadata: { readonly status: number; readonly statusText: string; readonly headers: Headers };

  try {
    if (
      !nativeResponseStatusGetter ||
      !nativeResponseStatusTextGetter ||
      !nativeResponseHeadersGetter
    )
      throw new TypeError("The native Response metadata getters are unavailable");

    metadata = {
      status: nativeReflectApply(nativeResponseStatusGetter, response, []) as number,
      statusText: nativeReflectApply(nativeResponseStatusTextGetter, response, []) as string,
      headers: copyNativeResponseHeaders(response),
    };
  } catch (failure) {
    if (nativeUse) {
      try {
        await nativeUse.cancelResponseBody(response, failure);
      } catch {
        // The request use retains this cancellation outcome on its retirement join.
      }
    } else {
      try {
        await nativeReflectApply(nativeReadableStreamCancel, body, [failure]);
      } catch (cleanupFailure) {
        throw new AggregateError(
          [failure, cleanupFailure],
          "HEAD response metadata capture and body cleanup failed",
        );
      }
    }

    throw failure;
  }

  if (nativeUse) await nativeUse.cancelResponseBody(response);
  else await nativeReflectApply(nativeReadableStreamCancel, body, []);

  return bodylessResponse(metadata, nativeUse);
}

function copyNativeResponseHeaders(response: Response): Headers {
  if (!nativeResponseHeadersGetter)
    throw new TypeError("The native Response headers getter is unavailable");

  if (typeof nativeHeadersGetSetCookie !== "function")
    throw new TypeError("The native Headers getSetCookie operation is unavailable");

  const source = nativeReflectApply(nativeResponseHeadersGetter, response, []) as Headers;
  const copy = new nativeHeadersConstructor();

  nativeReflectApply(nativeHeadersForEach, source, [
    (value: string, name: string): void => {
      if (name !== "set-cookie") nativeReflectApply(nativeHeadersAppend, copy, [name, value]);
    },
  ]);

  const setCookies = nativeReflectApply(nativeHeadersGetSetCookie, source, []) as string[];

  for (let index = 0; index < setCookies.length; index++)
    nativeReflectApply(nativeHeadersAppend, copy, ["set-cookie", setCookies[index]]);

  return copy;
}

function readNativeResponseBody(response: Response): ReadableStream<Uint8Array> | null {
  if (!nativeResponseBodyGetter)
    throw new TypeError("The native Response body getter is unavailable");

  return nativeReflectApply(
    nativeResponseBodyGetter,
    response,
    [],
  ) as ReadableStream<Uint8Array> | null;
}

function bodylessResponse(init: ResponseInit, nativeUse?: NativeHttpRequestUse): Response {
  return nativeUse ? nativeUse.createBodylessResponse(init) : new Response(null, init);
}

function isWithinPathname(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function acceptsHTML(accept: string | null): boolean {
  if (!accept) return false;

  return accept.split(",").some((range) => {
    const [mediaType, ...parameters] = range.trim().split(";");

    if (mediaType?.trim().toLowerCase() !== "text/html") return false;

    const quality = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.toLowerCase().startsWith("q="));

    if (!quality) return true;

    const value = Number(quality.slice(2));

    return Number.isFinite(value) && value > 0;
  });
}

function staticResponse(
  request: Request,
  blob: Blob,
  contentType = blob.type,
  nativeUse?: NativeHttpRequestUse,
): Response {
  if (request.method !== "GET" && request.method !== "HEAD")
    return bodylessResponse({ status: 405, headers: { allow: "GET, HEAD" } }, nativeUse);

  const headers = new Headers({ "content-type": contentType, "content-length": String(blob.size) });
  const init = { status: 200, headers };

  if (request.method === "HEAD") return bodylessResponse(init, nativeUse);

  return nativeUse ? nativeUse.createBlobResponse(blob, init) : new Response(blob, init);
}
