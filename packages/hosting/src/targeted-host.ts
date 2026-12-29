import { snapshotDeployment, type ResolvedDeployment } from "./deployment.ts";
import { relativeGeneratedRequestPath } from "./generated-assets.ts";
import type {
  InProcessTargetedCapturedBuild,
  InProcessTargetedDeploymentCapturedBuildV4,
  TargetedStaticCapturedBuildV1,
} from "./build-control.ts";
import {
  captureInput,
  resolveMountPath,
  validateAssets,
  validateTargetedCapturedBuild,
  validateTargetedDeploymentCapturedBuild,
  validateTargetedStaticCapturedBuild,
  isRecord,
} from "./captured-build.ts";
import { snapshotHostSelection } from "./host-selection.ts";
import { resolveCapturedDeployment } from "./captured-deployment.ts";
import { createHostForDeployment } from "./application-host.ts";
import { canonicalizeMountURL } from "./internal/mount.ts";
import { assertCanonicalAssetPath } from "./hosting-record.ts";
import { resolveGeneratedAssets } from "./generated-assets.ts";
import {
  type ApplicationHost,
  type AsyncServerApplicationHost,
  type CapturedBrowserBuild,
  type HostSelection,
} from "./index.ts";
import { resolveCapturedProductionTarget } from "./target-profile.ts";
import type { LoadedNativeStaticEntryV1 } from "./native-target-host.ts";
import {
  classifyBrowserStaticPath,
  readBrowserStaticRouting,
  type BrowserStaticRoutingV1,
} from "./static-routing.ts";

/** A gated target host and the lifetime of its admitted response work. */
export type TargetedHostResource =
  | {
      /** Browser artifacts served without evaluating an application server entry. */
      readonly kind: "browser";
      /** Host whose copied handler references share this resource's admission gate. */
      readonly host: ApplicationHost;
      /**
       * Close admission synchronously and await response completion or cancellation.
       * Repeated calls return the same promise, including a retained drain failure.
       * Callers must consume or cancel returned bodies before awaiting completion.
       * @returns The cached drain promise, rejecting with original cleanup failures.
       */
      close(): Promise<void>;
    }
  | {
      /** Server resource reserved for an implemented owned native target. */
      readonly kind: "server";
      /** Host whose admitted requests and bodies belong to the selected native owner. */
      readonly host: AsyncServerApplicationHost;
      /**
       * Close admission synchronously. Successful completion requires the owned request,
       * response and module work to drain. Missing lifetime proof rejects and retains
       * resources; settled handlers or response bodies alone cannot supply that proof.
       * @returns The cached drain outcome, including retained lifetime or cleanup failure.
       */
      close(): Promise<void>;
    };

type StaticTerminalResponseV1 = NonNullable<
  TargetedStaticCapturedBuildV1["control"]["hosting"]["staticPages"][number]["terminalResponse"]
>;

interface StandaloneStaticPageV1 {
  readonly routeId: string;
  readonly blob: Blob;
  readonly terminalResponse?: StaticTerminalResponseV1;
}

/**
 * Validate an in-process production capture and construct its owned target host.
 * @param build - Correlated browser, server or standalone static capture, excluding
 * Workerd packages.
 * @param selection - Optional deployment selection, captured before verification. Browser and
 * server captures retain their existing selection rules. Static captures use their saved mount and
 * reject a different mount or generated-assets override because their HTML bytes are already
 * fixed.
 * @returns The admitted browser-artifact or native resource for the selected available profile.
 * @throws TypeError through rejection for malformed captures, unavailable profiles or selections,
 * a captured server-page projection that the selected descriptor does not support, or a static
 * selection that cannot preserve the captured document bindings. Artifact verification failures
 * retain their original rejection. Standalone static delivery verifies and loads its captured
 * Native selector, then serves the selected prebuilt page. Native evaluation requires the matching
 * available profile and actual runtime after verification.
 */
export async function createTargetedHost(
  build:
    | InProcessTargetedCapturedBuild
    | TargetedStaticCapturedBuildV1
    | InProcessTargetedDeploymentCapturedBuildV4,
  selection?: HostSelection,
): Promise<TargetedHostResource> {
  const selected = snapshotHostSelection(selection);

  if (hasStaticControl(build)) {
    const captured = await validateTargetedStaticCapturedBuild(build);
    const profile = resolveCapturedProductionTarget(captured.control.productionTarget);

    if (profile.kind === "unavailable")
      throw new TypeError(
        `production-target-unavailable: ${profile.binding.descriptorIdentity}: ` +
          profile.missingImplementation,
      );

    if (
      !profile.capabilities.supportedPlans.some(
        (plan) =>
          plan.producer === "ssg" &&
          plan.delivery === "complete" &&
          ((plan.activation === "none" && plan.hydrationMismatch === "client-remount") ||
            (plan.activation === "hydrate" && plan.hydrationMismatch === "fatal")),
      )
    )
      throw new TypeError(
        `production-target-plan-unavailable: ${profile.binding.descriptorIdentity}: ` +
          "standalone static delivery requires a supported complete SSG projection",
      );

    return standaloneStaticResource(captured, selected);
  }

  const deployed =
    isRecord(build) && Object.hasOwn(build, "version")
      ? await validateTargetedDeploymentCapturedBuild(build)
      : undefined;
  const captured = deployed ?? (await validateTargetedCapturedBuild(build));
  const deployment = deployed
    ? resolveCapturedDeployment(captured.inventory, selected, deployed.deployment)
    : undefined;
  const binding = captured.control.productionTarget;

  if (binding.declaration.runtime === "workerd")
    throw new TypeError("workerd builds require their separate worker package and preview owner");

  const profile = resolveCapturedProductionTarget(binding);

  if (profile.kind === "unavailable")
    throw new TypeError(
      `production-target-unavailable: ${profile.binding.descriptorIdentity}: ${profile.missingImplementation}`,
    );

  if (binding.declaration.runtime !== "browser") {
    if (selected?.applicationOrigin !== undefined || deployment?.version === 2)
      throw new TypeError("Application origin requires a browser deployment");

    if (captured.control.kind !== "server")
      throw new TypeError("A native production target requires a captured server control");

    for (const page of captured.control.hosting.serverPages) {
      const projection = page.projection;
      const supported = profile.capabilities.supportedPlans.some(
        (plan) =>
          plan.producer === projection.producer &&
          plan.activation === projection.activation &&
          plan.delivery === projection.delivery &&
          plan.hydrationMismatch === projection.hydrationMismatch,
      );

      if (!supported)
        throw new TypeError(
          `production-target-plan-unavailable: ${profile.binding.descriptorIdentity}: route ${page.routeId} has unsupported ${projection.producer}/${projection.activation}/${projection.delivery}/${projection.hydrationMismatch} projection`,
        );
    }

    const { createOrdinaryNativeTargetedHost: createNativeTargetedHost } =
      await import("./native-target-host.ts");

    return createNativeTargetedHost(
      { control: captured.control, inventory: captured.inventory },
      selected,
      deployment,
    );
  }

  if (
    captured.control.kind !== "browser" ||
    "serverFiles" in captured.inventory ||
    profile.moduleABI !== "browser-static-directory-v1" ||
    !profile.capabilities.clientRender ||
    !profile.capabilities.supportedPlans.some(
      (plan) =>
        plan.producer === "csr" && plan.activation === "mount" && plan.delivery === "complete",
    )
  )
    throw new TypeError(
      "browser/static requires its complete CSR/mount capability and browser inventory",
    );

  const routing = await readBrowserStaticRouting(captured.inventory);

  const resolved = deployment ?? resolveCapturedDeployment(captured.inventory, selected);
  const host = await createHostForDeployment(captured.inventory, resolved, routing);

  return browserResource(host, routing);
}

function hasStaticControl(value: unknown): value is TargetedStaticCapturedBuildV1 {
  if (!isRecord(value)) return false;

  const controlDescriptor = Object.getOwnPropertyDescriptor(value, "control");

  if (!controlDescriptor || !("value" in controlDescriptor) || !isRecord(controlDescriptor.value))
    return false;

  const kindDescriptor = Object.getOwnPropertyDescriptor(controlDescriptor.value, "kind");

  return !!kindDescriptor && "value" in kindDescriptor && kindDescriptor.value === "static";
}

async function standaloneStaticResource(
  build: TargetedStaticCapturedBuildV1,
  selection: HostSelection | undefined,
): Promise<Extract<TargetedHostResource, { readonly kind: "server" }>> {
  const hosting = build.control.hosting;
  const savedMount = canonicalizeMountURL(hosting.standaloneMountURL);

  if (savedMount !== hosting.standaloneMountURL)
    throw new TypeError("standalone static mount must already be canonical");

  if (selection?.applicationOrigin !== undefined)
    throw new TypeError("Application origin requires a browser deployment");

  if (selection?.mountURL !== undefined && selection.mountURL !== savedMount)
    throw new TypeError("standalone static delivery requires its captured mountURL");

  if (
    selection?.generatedAssets?.baseURL !== undefined ||
    selection?.generatedAssets?.moduleCredentials !== undefined
  )
    throw new TypeError("standalone static delivery does not accept a generated-assets override");

  const assetPath = `${savedMount === "/" ? "" : savedMount}/_hesperia`;
  const managed = new Map<string, { readonly blob: Blob; readonly contentType: string }>();
  const publicFiles = new Map<string, { readonly blob: Blob; readonly contentType: string }>();
  const pages = new Map<string, StandaloneStaticPageV1>();

  for (const asset of hosting.managedFiles) {
    const blob = build.inventory.files.get(asset.path);

    if (!blob) throw new TypeError(`verified static managed asset is missing: ${asset.path}`);

    managed.set(asset.path, { blob, contentType: asset.contentType });
  }

  for (const file of hosting.publicFiles) {
    const blob = build.inventory.publicFiles.get(file.urlPath);

    if (!blob) throw new TypeError(`verified static public file is missing: ${file.urlPath}`);

    publicFiles.set(file.urlPath, { blob, contentType: file.contentType });
  }

  for (const page of hosting.staticPages) {
    const blob = build.inventory.staticFiles.get(page.path);

    if (!blob) throw new TypeError(`verified static page is missing: ${page.path}`);

    if (pages.has(page.variantId))
      throw new TypeError("standalone static delivery repeats a variant identity");

    pages.set(page.variantId, {
      routeId: page.routeId,
      blob,
      ...(page.terminalResponse === undefined ? {} : { terminalResponse: page.terminalResponse }),
    });
  }

  const { loadNativeStaticEntryForReadback } = await import("./native-target-host.ts");
  const native = await loadNativeStaticEntryForReadback(build);

  try {
    return standaloneStaticServerResource(
      native,
      savedMount,
      assetPath,
      managed,
      publicFiles,
      pages,
    );
  } catch (cause) {
    const failures: unknown[] = [cause];

    try {
      native.beginClose();
    } catch (cleanupFailure) {
      failures.push(cleanupFailure);
    }

    try {
      await native.release();
    } catch (cleanupFailure) {
      failures.push(cleanupFailure);
    }

    if (failures.length === 1) throw cause;

    throw new AggregateError(failures, "Static host creation and Native retirement failed");
  }
}

function standaloneStaticServerResource(
  native: LoadedNativeStaticEntryV1,
  savedMount: string,
  assetPath: string,
  managed: ReadonlyMap<string, { readonly blob: Blob; readonly contentType: string }>,
  publicFiles: ReadonlyMap<string, { readonly blob: Blob; readonly contentType: string }>,
  pages: ReadonlyMap<string, StandaloneStaticPageV1>,
): Extract<TargetedHostResource, { readonly kind: "server" }> {
  let open = true;
  let active = 0;
  let releaseStarted = false;
  let retainedNative: LoadedNativeStaticEntryV1 | undefined = native;
  let closing: Promise<void> | undefined;
  let resolveClose: (() => void) | undefined;
  let rejectClose: ((cause: unknown) => void) | undefined;
  const drainFailures: unknown[] = [];

  const finishClose = (): void => {
    if (open || active !== 0 || !resolveClose || releaseStarted) return;

    releaseStarted = true;
    const resolve = resolveClose;
    const reject = rejectClose!;

    resolveClose = undefined;
    rejectClose = undefined;
    const settle = (
      outcome:
        | { readonly kind: "fulfilled" }
        | { readonly kind: "rejected"; readonly cause: unknown },
    ): void => {
      if (outcome.kind === "rejected") drainFailures.push(outcome.cause);

      if (drainFailures.length) {
        reject(
          drainFailures.length === 1
            ? drainFailures[0]
            : new AggregateError(drainFailures, "Targeted static host drain failed"),
        );

        return;
      }

      retainedNative = undefined;
      resolve();
    };

    if (!retainedNative) {
      settle({ kind: "fulfilled" });
      return;
    }

    void Promise.resolve()
      .then(() => retainedNative!.release())
      .then(
        () => settle({ kind: "fulfilled" }),
        (cause: unknown) => settle({ kind: "rejected", cause }),
      );
  };

  const ownResponse = (response: Response, release: () => void): Response => {
    const reader = response.body!.getReader();
    let finished = false;
    let cancelling = false;

    const finish = (): void => {
      if (finished) return;

      finished = true;

      try {
        reader.releaseLock();
      } catch (cause) {
        drainFailures.push(cause);
      }

      release();
    };

    const body = new ReadableStream({
      type: "bytes",
      async pull(controller) {
        try {
          const chunk = await reader.read();

          if (cancelling) return;

          if (chunk.done) {
            controller.close();
            controller.byobRequest?.respond(0);
            finish();
          } else controller.enqueue(new Uint8Array(chunk.value));
        } catch (cause) {
          if (cancelling) return;

          controller.error(cause);
          finish();
        }
      },
      async cancel(reason) {
        cancelling = true;

        try {
          await reader.cancel(reason);
        } catch (cause) {
          drainFailures.push(cause);

          throw cause;
        } finally {
          finish();
        }
      },
    });

    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  const dispatch = async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);

    if (!isWithinPathname(url.pathname, savedMount)) return undefined;

    if (isWithinPathname(url.pathname, assetPath)) {
      const assetPrefix = `${assetPath}/assets/`;

      if (!url.pathname.startsWith(assetPrefix)) return new Response(null, { status: 404 });

      const logicalPath = `/assets/${url.pathname.slice(assetPrefix.length)}`;

      try {
        assertCanonicalAssetPath(logicalPath, "static request asset path");
      } catch {
        return new Response(null, { status: 404 });
      }

      const asset = managed.get(logicalPath);

      return asset
        ? staticArtifactResponse(request, asset.blob, asset.contentType)
        : new Response(null, { status: 404 });
    }

    const relativePath =
      savedMount === "/" ? url.pathname : url.pathname.slice(savedMount.length) || "/";
    const publicFile = publicFiles.get(relativePath);

    if (publicFile) {
      if (request.method !== "GET" && request.method !== "HEAD") return undefined;

      return staticArtifactResponse(request, publicFile.blob, publicFile.contentType);
    }

    if (request.method !== "GET" && request.method !== "HEAD") return undefined;

    const resolved = await retainedNative!.selectRequest(request, savedMount);
    const selection = resolved.selection;

    if (selection.kind === "selected") {
      const page = pages.get(selection.carrier.variantId);

      if (page?.routeId === selection.route.id && page.terminalResponse !== undefined)
        return staticTerminalResponse(request, page.blob, page.terminalResponse);
    }

    if (!acceptsHTML(request.headers.get("accept"))) return undefined;

    const capturedHeaders =
      resolved.routeId === undefined ? undefined : retainedNative!.routeHeaders(resolved.routeId);

    if (selection.kind === "selected" && !capturedHeaders)
      throw new TypeError("The selected static page has no captured route-header program");

    const headers = capturedHeaders ?? new Headers();

    mergeVary(headers, ["Accept", ...resolved.vary]);

    if (selection.kind !== "selected") return staticDocumentMiss(headers);

    const page = pages.get(selection.carrier.variantId);

    if (!page || page.routeId !== selection.route.id) return staticDocumentMiss(headers);

    return staticArtifactResponse(request, page.blob, "text/html; charset=utf-8", headers);
  };

  const host: AsyncServerApplicationHost = Object.freeze({
    generatedAssets: resolveGeneratedAssets(savedMount),
    mount: Object.freeze({ pathname: savedMount, assetPath }),
    async handle(request: Request): Promise<Response | undefined> {
      if (!open) throw new TypeError("The targeted host is closed");

      active++;
      let released = false;
      let transferred = false;

      const release = (): void => {
        if (released) return;

        released = true;
        active--;
        finishClose();
      };

      try {
        const response = await dispatch(request);

        if (!response || response.body === null) return response;

        const tracked = ownResponse(response, release);

        transferred = true;

        return tracked;
      } finally {
        if (!transferred) release();
      }
    },
  });

  return Object.freeze({
    kind: "server" as const,
    host,
    close(): Promise<void> {
      if (closing) return closing;

      open = false;
      closing = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      try {
        retainedNative!.beginClose();
      } catch (cause) {
        drainFailures.push(cause);
      }

      finishClose();

      return closing;
    },
  });
}

function staticTerminalResponse(
  request: Request,
  blob: Blob,
  terminalResponse: StaticTerminalResponseV1,
): Response {
  const headers = new Headers(
    terminalResponse.headers.map(([name, value]) => [name, value] as [string, string]),
  );
  const body = request.method === "HEAD" || terminalResponse.body === "null" ? null : blob;

  return new Response(body, {
    status: terminalResponse.status,
    statusText: terminalResponse.statusText,
    headers,
  });
}

function mergeVary(headers: Headers, additions: readonly string[]): void {
  const fields = (headers.get("vary") ?? "")
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);
  const seen = new Set(fields.map((field) => field.toLowerCase()));

  if (seen.has("*")) return;

  for (const field of additions) {
    const normalized = field.toLowerCase();

    if (seen.has(normalized)) continue;

    fields.push(field);
    seen.add(normalized);
  }

  headers.set("vary", fields.join(", "));
}

function staticDocumentMiss(headers: Headers): Response {
  return new Response(null, {
    status: 404,
    headers,
  });
}

function staticArtifactResponse(
  request: Request,
  blob: Blob,
  contentType: string,
  authoredHeaders?: Headers,
): Response {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });

  const headers = new Headers(authoredHeaders);

  if (!headers.has("content-type")) headers.set("content-type", contentType);
  if (!headers.has("content-length")) headers.set("content-length", String(blob.size));

  return new Response(request.method === "HEAD" ? null : blob, { status: 200, headers });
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

function isWithinPathname(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Own retained production bytes without claiming old documents or public files.
 * @param build - Strict managed-only V1 projection from the retained capture reader.
 * @param selection - Optional explicit mount, captured before byte verification.
 * @returns A browser resource claiming only the selected reserved managed namespace.
 * @throws TypeError through rejection for invalid or non-production V1 inventories.
 * Byte failures retain their original cause. No application entry is evaluated.
 * @internal
 */
export async function createRetainedManagedHost(
  build: CapturedBrowserBuild,
  selection?: HostSelection,
  deployment?: ResolvedDeployment,
): Promise<Extract<TargetedHostResource, { readonly kind: "browser" }>> {
  const selected = snapshotHostSelection(selection);
  const captured = captureInput(build, selected);

  if (captured.version !== 1 || captured.mode !== "production")
    throw new TypeError("Retained managed hosting requires a production V1 inventory projection");

  resolveMountPath(captured);

  const assets = await validateAssets(captured);
  const inventory: CapturedBrowserBuild = {
    hosting: {
      version: 1,
      mode: "production",
      standaloneMountURL: captured.standaloneMountURL as string,
      startupAsset: captured.startupAsset as string,
      assets: captured.assets.map((asset) => ({
        path: asset.path as string,
        sha256: asset.sha256 as string,
        contentType: asset.contentType as string,
      })),
    },
    files: new Map([...assets].map(([path, asset]) => [path, asset.blob])),
  };

  const inherited = deployment === undefined ? undefined : snapshotDeployment(deployment);
  const resolved = resolveCapturedDeployment(inventory, selected, inherited);

  return browserResource(await createHostForDeployment(inventory, resolved), "managed");
}

function browserResource(
  host: ApplicationHost,
  routing: BrowserStaticRoutingV1 | "managed",
): Extract<TargetedHostResource, { readonly kind: "browser" }> {
  const mount = host.mount;
  let open = true;
  let active = 0;
  let retained: ApplicationHost | undefined = host;
  let closing: Promise<void> | undefined;
  let resolveClose: (() => void) | undefined;
  let rejectClose: ((cause: unknown) => void) | undefined;
  const drainFailures: unknown[] = [];

  const finishClose = (): void => {
    if (open || active !== 0 || !resolveClose) return;

    const resolve = resolveClose;
    const reject = rejectClose!;

    resolveClose = undefined;
    rejectClose = undefined;

    if (drainFailures.length) {
      reject(
        drainFailures.length === 1
          ? drainFailures[0]
          : new AggregateError(drainFailures, "Targeted browser host drain failed"),
      );

      return;
    }

    retained = undefined;

    resolve();
  };

  const ownResponse = (response: Response, release: () => void): Response => {
    const reader = response.body!.getReader();
    let finished = false;
    let cancelling = false;

    const finish = (): void => {
      if (finished) return;

      finished = true;

      try {
        reader.releaseLock();
      } catch (cause) {
        drainFailures.push(cause);
      }

      release();
    };

    const body = new ReadableStream({
      type: "bytes",
      async pull(controller) {
        try {
          const chunk = await reader.read();

          if (cancelling) return;

          if (chunk.done) {
            controller.close();

            // A pending BYOB read needs its terminal response after close.
            controller.byobRequest?.respond(0);

            finish();
          } else controller.enqueue(new Uint8Array(chunk.value));
        } catch (cause) {
          if (cancelling) return;

          controller.error(cause);

          finish();
        }
      },
      async cancel(reason) {
        cancelling = true;

        try {
          await reader.cancel(reason);
        } catch (cause) {
          drainFailures.push(cause);

          throw cause;
        } finally {
          finish();
        }
      },
    });

    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  const gated: ApplicationHost = Object.freeze({
    generatedAssets: host.generatedAssets,
    mount,
    handle(request: Request): Response | undefined {
      if (!open) throw new TypeError("The targeted host is closed");

      active++;
      let released = false;
      let transferred = false;

      const release = (): void => {
        if (released) return;

        released = true;
        active--;

        finishClose();
      };

      try {
        const url = new URL(request.url);
        const generated = relativeGeneratedRequestPath(url, host.generatedAssets);
        const path =
          generated === "startup.js" || generated?.startsWith("assets/")
            ? { kind: "managed" as const }
            : routing === "managed"
              ? { kind: "outside" as const }
              : classifyBrowserStaticPath(routing, url, mount.pathname);

        if (path.kind === "outside") return undefined;

        let response = retained!.handle(request);

        if (path.kind === "missing-page" && response !== undefined)
          response = new Response(response.body, {
            status: path.status,
            statusText: "Not Found",
            headers: response.headers,
          });

        if (response === undefined || response.body === null) return response;

        const tracked = ownResponse(response, release);

        transferred = true;

        return tracked;
      } finally {
        if (!transferred) release();
      }
    },
  });

  return Object.freeze({
    kind: "browser" as const,
    host: gated,
    close(): Promise<void> {
      if (closing) return closing;

      open = false;
      closing = new Promise<void>((resolve, reject) => {
        resolveClose = resolve;
        rejectClose = reject;
      });

      finishClose();

      return closing;
    },
  });
}
