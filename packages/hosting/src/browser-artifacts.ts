import type { BrowserModulePreloads } from "./browser-module-preloads.ts";
import type { ResolvedGeneratedAssets } from "hesperia/runtime";
import type { HostingRouteLoadProgramV1 } from "./index.ts";

/**
 * Original Tooling preparation for one managed browser-development startup.
 * The Tooling reader that returns this record supplies its source and build authority.
 */
export interface ManagedBrowserDevelopmentPreparation {
  readonly version: 1;
  readonly requestId: string;
  readonly assetAttemptId: string;
  readonly startupAsset: string;
  readonly runtimeEntry: {
    readonly artifactPath: string;
    readonly mediaType: string;
    readonly sha256: string;
    readonly source: {
      readonly filename: string;
      readonly digest: string;
    };
  };
}

/** Host-bound route-data capability passed to the existing application startup. */
export interface RouteDataBootstrapV1 {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeLoadPrograms: readonly HostingRouteLoadProgramV1[];
}

/** Shared browser document and startup bytes for a validated captured application. */
export interface BrowserArtifacts {
  /** Resolved deployment binding passed to the actual browser startup. */
  readonly generatedAssets: ResolvedGeneratedAssets;
  /** Managed namespace beneath the selected canonical mount. */
  readonly assetPath: string;
  /** Managed source-serving pathname of the generated startup wrapper. */
  readonly managedStartupURL: string;
  /** Selected pathname or absolute URL referenced by the generated document. */
  readonly startupURL: string;
  /** Module that starts the captured application at the selected mount. */
  readonly startupWrapper: Blob;
  /** Complete browser startup document. */
  readonly document: Blob;
}

/** Source coordinates and exact bytes retained by the genuine managed artifact producer. */
export interface ManagedBrowserArtifactSource {
  readonly assetAttemptId: string;
  readonly startupAsset: string;
  readonly startupAssetURL: string;
  readonly startupURL: string;
  readonly managedStartupURL: string;
  readonly startupWrapper: {
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    readonly sourceCoordinateUnit: "utf16";
    readonly moduleSpecifier: {
      readonly value: string;
      readonly start: number;
      readonly end: number;
    };
    readonly imports: readonly {
      readonly name: "start" | "Runtime";
      readonly sourceCoordinateUnit: "utf16";
      readonly start: number;
      readonly end: number;
    }[];
    readonly exports: readonly {
      readonly name: "Runtime" | "boot";
      readonly sourceCoordinateUnit: "utf16";
      readonly targetBinding: "Runtime" | "start";
      readonly start: number;
      readonly end: number;
      readonly initializerStart?: number;
      readonly initializerEnd?: number;
      readonly callStart?: number;
      readonly callEnd?: number;
    }[];
  };
  readonly document: {
    readonly url: null;
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    readonly sourceCoordinateUnit: "utf16";
    readonly scriptAttribute: {
      readonly attribute: "src";
      readonly value: string;
      readonly escapedValue: string;
      readonly start: number;
      readonly end: number;
      readonly valueStart: number;
      readonly valueEnd: number;
    };
  };
  readonly runtimeEntry: ManagedBrowserDevelopmentPreparation["runtimeEntry"];
}

const managedBrowserArtifactSources = new WeakMap<BrowserArtifacts, ManagedBrowserArtifactSource>();
const managedBrowserArtifactSourceBytes = new WeakMap<
  BrowserArtifacts,
  { readonly startupWrapper: Uint8Array; readonly document: Uint8Array }
>();

/**
 * Generate the canonical browser host and static export artifacts.
 * @param mountPathname - Already validated canonical application mount pathname.
 * @param startupAsset - Already validated captured logical `/assets/...` startup key.
 * @param generatedAssets - Binding resolved by the Hosting deployment authority.
 * @param managedPreparation - Original Tooling preparation for its managed development branch.
 * @param routeDataBootstrap - Exact Host-bound data capability for a selected server entry.
 * @returns Immutable artifact metadata with the shared HTML and JavaScript bytes.
 * @internal
 */
export function createBrowserArtifacts(
  mountPathname: string,
  startupAsset: string,
  generatedAssets: ResolvedGeneratedAssets,
  managedPreparation?: ManagedBrowserDevelopmentPreparation,
  routeDataBootstrap?: RouteDataBootstrapV1,
  modulePreloads?: BrowserModulePreloads,
): BrowserArtifacts {
  const assetPath = `${mountPathname === "/" ? "" : mountPathname}/_hesperia`;
  const wrapperName = managedPreparation
    ? `boot-${startupAsset.slice(startupAsset.lastIndexOf("/") + 1)}`
    : "startup.js";
  const managedStartupURL = `${assetPath}/${wrapperName}`;
  const root = generatedAssets.root;
  const generatedRootURL = root.kind === "path" ? root.pathname : root.href;
  const startupURL = `${generatedRootURL}${wrapperName}`;
  const startupAssetURL = `${generatedRootURL}assets/${startupAsset.slice("/assets/".length)}`;
  const startupImport = `./assets/${startupAsset.slice("/assets/".length)}`;
  const importLiteral = JSON.stringify(startupImport);
  const wrapperImport = managedPreparation
    ? `import { start, Runtime } from ${importLiteral};`
    : `import { start } from ${importLiteral};`;
  const startInvocation =
    "start(" +
    JSON.stringify(mountPathname) +
    ", " +
    JSON.stringify(generatedAssets) +
    (routeDataBootstrap
      ? ", " + JSON.stringify(routeDataBootstrap)
      : modulePreloads?.imports
        ? ", " + JSON.stringify(modulePreloads.imports)
        : "") +
    ")";
  const runtimeExport = "export { Runtime };";
  const bootExport = `export const boot = await ${startInvocation};`;
  const wrapper = [
    wrapperImport,
    ...(managedPreparation ? [runtimeExport, bootExport] : [`await ${startInvocation};`]),
    "",
  ].join("\n");
  const wrapperBytes = new TextEncoder().encode(wrapper);
  const preloadLinks = (modulePreloads?.modules ?? [])
    .map(
      (path) =>
        `<link rel="modulepreload" crossorigin="${generatedAssets.moduleCredentials}" href="${escapeAttribute(generatedRootURL + path.slice(1))}">`,
    )
    .join("");
  const documentPrefix =
    ["<!doctype html>", `<html><head><meta charset="utf-8">${preloadLinks}</head><body>`].join(
      "\n",
    ) + "\n";
  const escapedStartupURL = escapeAttribute(startupURL);
  const scriptPrefix = `<script type="module" crossorigin="${generatedAssets.moduleCredentials}" `;
  const scriptAttribute = `src="${escapedStartupURL}"`;
  const documentScript = `${scriptPrefix}${scriptAttribute}></script>`;
  const document = `${documentPrefix}${documentScript}\n</body></html>\n`;
  const documentBytes = new TextEncoder().encode(document);
  const artifacts = Object.freeze({
    generatedAssets,
    assetPath,
    managedStartupURL,
    startupURL,
    startupWrapper: new Blob([wrapperBytes], { type: "text/javascript; charset=utf-8" }),
    document: new Blob([documentBytes], { type: "text/html; charset=utf-8" }),
  });

  if (managedPreparation) {
    const importSpecifierStart = "import { start, Runtime } from ".length;
    const runtimeExportStart = wrapperImport.length + 1;
    const bootExportStart = runtimeExportStart + runtimeExport.length + 1;
    const startImportStart = "import { ".length;
    const runtimeImportStart = "import { start, ".length;
    const runtimeExportNameStart = runtimeExportStart + "export { ".length;
    const bootExportNameStart = bootExportStart + "export const ".length;
    const bootInitializerStart = bootExportStart + "export const boot = ".length;
    const bootCallStart = bootExportStart + "export const boot = await ".length;
    const scriptAttributeStart = documentPrefix.length + scriptPrefix.length;
    const scriptValueStart = scriptAttributeStart + 'src="'.length;
    const source = Object.freeze({
      assetAttemptId: managedPreparation.assetAttemptId,
      startupAsset,
      startupAssetURL,
      startupURL,
      managedStartupURL,
      startupWrapper: Object.freeze({
        source: wrapper,
        bytes: wrapperBytes,
        mediaType: artifacts.startupWrapper.type,
        sourceCoordinateUnit: "utf16" as const,
        moduleSpecifier: Object.freeze({
          value: startupImport,
          start: importSpecifierStart,
          end: importSpecifierStart + importLiteral.length,
        }),
        imports: Object.freeze([
          Object.freeze({
            name: "start" as const,
            sourceCoordinateUnit: "utf16" as const,
            start: startImportStart,
            end: startImportStart + "start".length,
          }),
          Object.freeze({
            name: "Runtime" as const,
            sourceCoordinateUnit: "utf16" as const,
            start: runtimeImportStart,
            end: runtimeImportStart + "Runtime".length,
          }),
        ]),
        exports: Object.freeze([
          Object.freeze({
            name: "Runtime" as const,
            sourceCoordinateUnit: "utf16" as const,
            targetBinding: "Runtime" as const,
            start: runtimeExportNameStart,
            end: runtimeExportNameStart + "Runtime".length,
          }),
          Object.freeze({
            name: "boot" as const,
            sourceCoordinateUnit: "utf16" as const,
            targetBinding: "start" as const,
            start: bootExportNameStart,
            end: bootExportNameStart + "boot".length,
            initializerStart: bootInitializerStart,
            initializerEnd: bootExportStart + bootExport.length - 1,
            callStart: bootCallStart,
            callEnd: bootCallStart + startInvocation.length,
          }),
        ]),
      }),
      document: Object.freeze({
        url: null,
        source: document,
        bytes: documentBytes,
        mediaType: artifacts.document.type,
        sourceCoordinateUnit: "utf16" as const,
        scriptAttribute: Object.freeze({
          attribute: "src" as const,
          value: startupURL,
          escapedValue: escapedStartupURL,
          start: scriptAttributeStart,
          end: scriptAttributeStart + scriptAttribute.length,
          valueStart: scriptValueStart,
          valueEnd: scriptValueStart + escapedStartupURL.length,
        }),
      }),
      runtimeEntry: Object.freeze({
        artifactPath: managedPreparation.runtimeEntry.artifactPath,
        mediaType: managedPreparation.runtimeEntry.mediaType,
        sha256: managedPreparation.runtimeEntry.sha256,
        source: Object.freeze({
          filename: managedPreparation.runtimeEntry.source.filename,
          digest: managedPreparation.runtimeEntry.source.digest,
        }),
      }),
    });

    managedBrowserArtifactSources.set(artifacts, source);
    managedBrowserArtifactSourceBytes.set(
      artifacts,
      Object.freeze({
        startupWrapper: new Uint8Array(wrapperBytes),
        document: new Uint8Array(documentBytes),
      }),
    );
  }

  return artifacts;
}

export function readManagedBrowserArtifactSource(
  actualArtifacts: BrowserArtifacts,
): ManagedBrowserArtifactSource | undefined {
  const source = managedBrowserArtifactSources.get(actualArtifacts);
  const originalBytes = managedBrowserArtifactSourceBytes.get(actualArtifacts);

  if (
    !source ||
    !originalBytes ||
    !sameBytes(source.startupWrapper.bytes, originalBytes.startupWrapper) ||
    !sameBytes(source.document.bytes, originalBytes.document)
  )
    return undefined;

  return source;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
