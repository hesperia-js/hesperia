import {
  assertCanonicalPublicFilePath,
  canonicalizeMountURL,
  canonicalizePublicFilePath,
} from "./internal/mount.ts";
import type {
  HostingAssetRecord,
  HostingPublicFileRecord,
  HostingRecordV1,
  HostingRecordV2,
  HostingRecordV3,
  HostingServerArtifactRecord,
  HostingServerPagePlan,
  HostingStaticServingPagePlanV1,
  HostingRouteLoadProgramV1,
  HostingRouteDataEntryV1,
  HostingStaticClosureReferenceV1,
  HostingStaticPageRecordV1,
  HostingStaticRecordV1,
} from "./index.ts";
import { snapshotProgressivePolicy } from "./progressive-policy.ts";

type HostingServerArtifactSnapshot = HostingServerArtifactRecord;

export const sha256Pattern = /^[0-9a-f]{64}$/u;

export interface HostingPublicFileMetadataSnapshot {
  readonly relativePath: string;
  readonly urlPath: string;
  readonly sha256: unknown;
  readonly contentType: unknown;
}

export function assertCanonicalAssetPath(path: string, label: string): void {
  if (!path.startsWith("/assets/")) throw new TypeError(`${label} must begin with /assets/`);

  let canonical: string;

  try {
    if (
      path.includes("?") ||
      path.includes("#") ||
      path.includes("\\") ||
      containsControlCharacters(path)
    )
      throw new TypeError();

    const segments = path
      .slice(1)
      .split("/")
      .map((segment) => {
        const decoded = decodeURIComponent(segment);

        if (
          !decoded ||
          decoded === "." ||
          decoded === ".." ||
          decoded.includes("/") ||
          decoded.includes("\\") ||
          containsControlCharacters(decoded)
        )
          throw new TypeError();

        encodeURIComponent(decoded);

        return decoded.replaceAll("%", "%25");
      });
    const url = new URL("https://hesperia.invalid");

    url.pathname = `/${segments.join("/")}`;
    canonical = url.pathname;
  } catch {
    throw new TypeError(`${label} is not a safe canonical path`);
  }

  if (canonical !== path) throw new TypeError(`${label} must already be canonical`);
}

export function snapshotPublicFileMetadata(value: unknown): HostingPublicFileMetadataSnapshot[] {
  if (!Array.isArray(value)) throw new TypeError("hosting.publicFiles must be an array");

  const files = value.map((file, index): HostingPublicFileMetadataSnapshot => {
    if (!isRecord(file)) throw new TypeError(`hosting.publicFiles[${index}] must be a record`);

    assertExactKeys(
      file,
      ["relativePath", "urlPath", "sha256", "contentType"],
      `hosting.publicFiles[${index}]`,
    );

    return {
      relativePath: file.relativePath as string,
      urlPath: file.urlPath as string,
      sha256: file.sha256,
      contentType: file.contentType,
    };
  });

  if (
    files.some((file) => typeof file.relativePath !== "string" || typeof file.urlPath !== "string")
  )
    throw new TypeError("public file paths must be strings");

  validatePublicFileRecords(files);

  return files;
}

/** Snapshot the distinct static record without adding an SSR startup or resume asset. */
export function snapshotTargetedStaticHosting(value: unknown): HostingStaticRecordV1 {
  const hosting = jsonRecord(snapshotJsonData(value, "hosting"), "hosting");

  assertExactKeys(
    hosting,
    [
      "version",
      "buildIdentity",
      "mode",
      "standaloneMountURL",
      "managedFiles",
      "publicFiles",
      "staticPages",
      "serverArtifacts",
      "privateQualification",
    ],
    "static hosting record",
  );

  if (hosting.version !== 1 || hosting.mode !== "production")
    throw new TypeError("static hosting requires production record version 1");

  assertString(hosting.buildIdentity, "static buildIdentity");
  if (!hosting.buildIdentity) throw new TypeError("static buildIdentity must be non-empty");
  assertString(hosting.standaloneMountURL, "static standaloneMountURL");

  if (canonicalizeMountURL(hosting.standaloneMountURL) !== hosting.standaloneMountURL)
    throw new TypeError("static standaloneMountURL must already be canonical");

  const managedFiles = Object.freeze(
    dataArray(hosting.managedFiles, "hosting.managedFiles").map((item, index) => {
      const asset = jsonRecord(item, "hosting.managedFiles[" + index + "]");

      assertExactKeys(
        asset,
        ["path", "sha256", "contentType"],
        "hosting.managedFiles[" + index + "]",
      );
      assertString(asset.path, "static managed asset path");
      assertCanonicalAssetPath(asset.path, "static managed asset path");
      assertDigest(asset.sha256, "static managed asset digest: " + asset.path);
      const contentType = validateContentType(asset.contentType, asset.path);

      return Object.freeze({ path: asset.path, sha256: asset.sha256, contentType });
    }),
  );
  const managedPaths = managedFiles.map((asset) => asset.path);

  if (new Set(managedPaths).size !== managedPaths.length)
    throw new TypeError("static managed asset paths must be unique");

  validateFilePathSet(
    managedPaths.map((path) => path.slice("/assets/".length)),
    "static managed asset paths",
  );

  const publicFiles = Object.freeze(
    snapshotPublicFileMetadata(hosting.publicFiles).map((file) => {
      assertDigest(file.sha256, "public file digest: " + file.urlPath);
      return Object.freeze({
        relativePath: file.relativePath,
        urlPath: file.urlPath,
        sha256: file.sha256,
        contentType: validateContentType(file.contentType, file.urlPath, "public file"),
      });
    }),
  );

  const staticPages = snapshotStaticPages(hosting.staticPages);

  validateFilePathSet(
    staticPages.map((page) => page.path),
    "static page paths",
  );

  const serverArtifacts = snapshotServerArtifacts(hosting.serverArtifacts);
  const artifactPaths = new Set(serverArtifacts.map((artifact) => artifact.path));
  const privateQualification = snapshotStaticQualification(
    hosting.privateQualification,
    artifactPaths,
  );

  validateStaticURLNamespace(managedFiles, publicFiles, staticPages);

  return Object.freeze({
    version: 1,
    buildIdentity: hosting.buildIdentity,
    mode: "production",
    standaloneMountURL: hosting.standaloneMountURL,
    managedFiles,
    publicFiles,
    staticPages,
    serverArtifacts,
    privateQualification,
  });
}

function assertCanonicalStaticPagePath(value: string, label: string): void {
  if (value === "/") return;

  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.endsWith("/") ||
    value.includes("?") ||
    value.includes("#")
  )
    throw new TypeError(label + " must be a canonical application pathname");

  const encodedSegments = value.slice(1).split("/");

  for (const segment of encodedSegments) {
    if (!segment) throw new TypeError(label + " contains an unsafe path segment");

    let decoded: string;

    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new TypeError(label + " contains malformed percent encoding");
    }

    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      Array.from(decoded).some((part) => {
        const code = part.codePointAt(0)!;

        return code === 0 || (code >= 1 && code <= 31) || code === 127;
      })
    )
      throw new TypeError(label + " contains an unsafe path segment");

    let canonical: string;

    try {
      canonical = encodeURIComponent(decoded);
    } catch {
      throw new TypeError(label + " contains invalid Unicode");
    }

    if (canonical !== segment) throw new TypeError(label + " must already be canonical");
  }
}

function snapshotStaticPages(value: unknown): readonly HostingStaticPageRecordV1[] {
  const pages = dataArray(value, "hosting.staticPages").map((item, index) => {
    const page = jsonRecord(item, "hosting.staticPages[" + index + "]");
    const label = "hosting.staticPages[" + index + "]";
    const keys = ["routeId", "variantId", "logicalPathname", "path", "sha256"];

    if (Object.hasOwn(page, "tags")) keys.push("tags");
    if (Object.hasOwn(page, "terminalResponse")) keys.push("terminalResponse");
    assertExactKeys(page, keys, label);

    const routeId = page.routeId;
    const variantId = page.variantId;
    const logicalPathname = page.logicalPathname;
    const path = page.path;
    const sha256 = page.sha256;

    assertString(routeId, "static page routeId");
    assertString(variantId, "static page variantId");
    assertString(logicalPathname, "static page logicalPathname");
    assertString(path, "static page path");

    if (!routeId)
      throw new TypeError("hosting.staticPages[" + index + "].routeId must be non-empty");

    if (!variantId)
      throw new TypeError("hosting.staticPages[" + index + "].variantId must be non-empty");

    if (
      variantId.includes("/") ||
      variantId.includes("\\") ||
      variantId === "." ||
      variantId === ".."
    )
      throw new TypeError(
        "hosting.staticPages[" + index + "].variantId must be one safe path segment",
      );

    if (path !== "pages/" + variantId + ".html")
      throw new TypeError(
        "hosting.staticPages[" + index + "].path must match its fixed variant layout",
      );

    assertSafeServerArtifactPath(path, "hosting.staticPages[" + index + "].path");
    assertCanonicalStaticPagePath(
      logicalPathname,
      "hosting.staticPages[" + index + "].logicalPathname",
    );
    assertDigest(sha256, "hosting.staticPages[" + index + "].sha256");

    const terminalResponse = Object.hasOwn(page, "terminalResponse")
      ? snapshotStaticTerminalResponse(page.terminalResponse, label + ".terminalResponse")
      : undefined;
    const tags = Object.hasOwn(page, "tags")
      ? Object.freeze(
          Array.from(dataArray(page.tags, label + ".tags"), (value) => {
            assertString(value, label + ".tags element");
            if (!value) throw new TypeError(label + ".tags must contain nonempty strings");

            return value;
          }),
        )
      : undefined;

    if (tags && new Set(tags).size !== tags.length)
      throw new TypeError(label + ".tags must not contain duplicates");

    if (logicalPathname === "/_hesperia" || logicalPathname.startsWith("/_hesperia/"))
      throw new TypeError("static page path is reserved: " + logicalPathname);

    return Object.freeze({
      routeId,
      variantId,
      logicalPathname,
      path,
      sha256,
      ...(tags === undefined ? {} : { tags }),
      ...(terminalResponse === undefined ? {} : { terminalResponse }),
    });
  });

  if (new Set(pages.map((page) => page.variantId)).size !== pages.length)
    throw new TypeError("static page variant IDs must be unique");

  return Object.freeze(pages);
}

function snapshotStaticTerminalResponse(
  value: unknown,
  label: string,
): NonNullable<HostingStaticPageRecordV1["terminalResponse"]> {
  const response = jsonRecord(value, label);

  assertExactKeys(response, ["producingRouteId", "status", "statusText", "headers", "body"], label);

  const producingRouteId = response.producingRouteId;
  const status = response.status;
  const statusText = response.statusText;
  const body = response.body;

  assertString(producingRouteId, label + ".producingRouteId");
  assertString(statusText, label + ".statusText");

  if (!producingRouteId) throw new TypeError(label + ".producingRouteId must be non-empty");

  if (typeof status !== "number" || !Number.isSafeInteger(status) || status < 200 || status > 599)
    throw new TypeError(label + ".status must be an integer from 200 through 599");

  if (!/^[\t\x20-\x7e\x80-\xff]*$/u.test(statusText))
    throw new TypeError(label + ".statusText is not a native Response status text");

  if (body !== "null" && body !== "present")
    throw new TypeError(label + ".body must be null or present");

  if ([204, 205, 304].includes(status) && body !== "null")
    throw new TypeError(label + ".body must be null for a bodyless Response status");

  const headers = dataArray(response.headers, label + ".headers").map((item, index) => {
    if (!Array.isArray(item) || item.length !== 2)
      throw new TypeError(label + ".headers[" + index + "] must be a name/value pair");

    const [name, headerValue] = item;

    assertString(name, label + ".headers[" + index + "][0]");
    assertString(headerValue, label + ".headers[" + index + "][1]");

    const nativeHeaders = new Headers();

    nativeHeaders.append(name, headerValue);

    return Object.freeze([name, headerValue] as const);
  });

  return Object.freeze({
    producingRouteId,
    status,
    statusText,
    headers: Object.freeze(headers),
    body,
  });
}

function snapshotStaticQualification(
  value: unknown,
  artifactPaths: ReadonlySet<string>,
): HostingStaticRecordV1["privateQualification"] {
  const qualification = jsonRecord(value, "hosting.privateQualification");

  assertExactKeys(
    qualification,
    ["serverClosure", "resumeClosure"],
    "hosting.privateQualification",
  );

  const readReference = (
    value: unknown,
    expectedTarget: "server" | "resume",
  ): HostingStaticClosureReferenceV1 => {
    const reference = jsonRecord(value, "privateQualification." + expectedTarget);

    assertExactKeys(
      reference,
      ["target", "evidenceRef", "resolverGraphDigest"],
      "privateQualification." + expectedTarget,
    );

    if (reference.target !== expectedTarget)
      throw new TypeError("privateQualification." + expectedTarget + ".target is invalid");

    assertString(reference.evidenceRef, "privateQualification." + expectedTarget + ".evidenceRef");
    assertSafeServerArtifactPath(
      reference.evidenceRef,
      "privateQualification." + expectedTarget + ".evidenceRef",
    );

    if (!artifactPaths.has(reference.evidenceRef))
      throw new TypeError(
        "private qualification evidence is missing from server artifacts: " + reference.evidenceRef,
      );

    if (
      typeof reference.resolverGraphDigest !== "string" ||
      !/^sha256-[0-9a-f]{64}$/u.test(reference.resolverGraphDigest)
    )
      throw new TypeError(
        "privateQualification." + expectedTarget + ".resolverGraphDigest is invalid",
      );

    return Object.freeze({
      target: expectedTarget,
      evidenceRef: reference.evidenceRef,
      resolverGraphDigest: reference.resolverGraphDigest,
    });
  };

  const serverClosure = readReference(qualification.serverClosure, "server");
  const resumeClosure = readReference(qualification.resumeClosure, "resume");

  return Object.freeze({ serverClosure, resumeClosure });
}

function validateFilePathSet(paths: readonly string[], label: string): void {
  const files = new Set(paths);

  if (files.size !== paths.length) throw new TypeError(label + " must contain unique paths");

  for (const path of files) {
    const segments = path.split("/");
    let ancestor = "";

    for (const segment of segments.slice(0, -1)) {
      ancestor = ancestor === "" ? segment : ancestor + "/" + segment;

      if (files.has(ancestor))
        throw new TypeError(label + " conflict as a file and directory: " + path);
    }
  }
}

function validateStaticURLNamespace(
  managedFiles: readonly HostingAssetRecord[],
  publicFiles: readonly HostingPublicFileRecord[],
  pages: readonly HostingStaticPageRecordV1[],
): void {
  const managedPaths = new Set(managedFiles.map((file) => file.path));
  const publicPaths = new Set(publicFiles.map((file) => file.urlPath));

  for (const path of publicPaths) {
    if (path === "/assets" || path.startsWith("/assets/"))
      throw new TypeError("static public file conflicts with the managed asset namespace: " + path);
  }

  for (const page of pages) {
    if (page.logicalPathname === "/assets" || page.logicalPathname.startsWith("/assets/"))
      throw new TypeError(
        "static page conflicts with the managed asset namespace: " + page.logicalPathname,
      );

    if (publicPaths.has(page.logicalPathname))
      throw new TypeError(
        "static page conflicts with an authored public file: " + page.logicalPathname,
      );

    if (managedPaths.has(page.logicalPathname))
      throw new TypeError("static page conflicts with a managed asset: " + page.logicalPathname);
  }
}

/** Read and freeze the captured server-page plans without applying a target-mode policy. */
export function snapshotServerPages(
  value: unknown,
  allowEmpty = false,
): readonly HostingServerPagePlan[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0))
    throw new TypeError(
      "hosting.serverPages must be a non-empty array unless a data-only entry is captured",
    );

  return Object.freeze(value.map((page, index) => snapshotServerPage(page, index)));
}

/** Read and freeze the separately selected request-served static page plans. */
export function snapshotStaticServingPages(
  value: unknown,
): readonly HostingStaticServingPagePlanV1[] {
  const pages = dataArray(value, "hosting.staticServingPages");
  const seen = new Set<string>();

  return Object.freeze(
    pages.map((value, index) => {
      const label = `hosting.staticServingPages[${index}]`;
      const page = jsonRecord(value, label);

      assertExactKeys(
        page,
        [
          "version",
          "routeId",
          "buildIdentity",
          "renderIdentity",
          "routeTreeIdentity",
          "projection",
          "serverEntry",
        ],
        label,
      );

      if (
        page.version !== 1 ||
        typeof page.routeId !== "string" ||
        page.routeId.length === 0 ||
        typeof page.buildIdentity !== "string" ||
        page.buildIdentity.length === 0 ||
        typeof page.renderIdentity !== "string" ||
        page.renderIdentity.length === 0 ||
        typeof page.routeTreeIdentity !== "string" ||
        !/^sha256-[0-9a-f]{64}$/u.test(page.routeTreeIdentity) ||
        seen.has(page.routeId)
      )
        throw new TypeError(`${label} has an invalid or duplicate identity`);

      seen.add(page.routeId);
      const projection = jsonRecord(page.projection, `${label}.projection`);

      assertExactKeys(
        projection,
        ["producer", "activation", "delivery", "hydrationMismatch"],
        `${label}.projection`,
      );

      if (
        projection.producer !== "ssg" ||
        projection.activation !== "none" ||
        projection.delivery !== "complete" ||
        projection.hydrationMismatch !== "client-remount"
      )
        throw new TypeError(`${label} has an unsupported static projection`);

      const entry = jsonRecord(page.serverEntry, `${label}.serverEntry`);

      assertExactKeys(entry, ["path", "exportName"], `${label}.serverEntry`);
      assertSafeServerArtifactPath(entry.path, `${label}.serverEntry.path`);

      if (entry.exportName !== "default")
        throw new TypeError(`${label} requires the default dispatcher export`);

      return Object.freeze({
        version: 1 as const,
        routeId: page.routeId,
        buildIdentity: page.buildIdentity,
        renderIdentity: page.renderIdentity,
        routeTreeIdentity: page.routeTreeIdentity,
        projection: Object.freeze({
          producer: "ssg" as const,
          activation: "none" as const,
          delivery: "complete" as const,
          hydrationMismatch: "client-remount" as const,
        }),
        serverEntry: Object.freeze({ path: entry.path, exportName: "default" as const }),
      });
    }),
  );
}

function snapshotServerPage(value: unknown, index: number): HostingServerPagePlan {
  if (!isRecord(value)) throw new TypeError(`hosting.serverPages[${index}] must be a record`);

  const viewDescriptor = Object.getOwnPropertyDescriptor(value, "view");

  if (!viewDescriptor && "view" in value)
    throw new TypeError(`hosting.serverPages[${index}].view must be an own data field`);

  if (viewDescriptor && (!("value" in viewDescriptor) || !viewDescriptor.enumerable))
    throw new TypeError(`hosting.serverPages[${index}].view must be an own data field`);

  const view = viewDescriptor ? viewDescriptor.value : "page";

  if (view !== "page" && view !== "not-found")
    throw new TypeError(`hosting.serverPages[${index}].view is unsupported`);

  const version = value.version;

  if ((version !== 1 && version !== 2) || value.format !== "document")
    throw new TypeError(`hosting.serverPages[${index}] has an unsupported plan`);

  if (typeof value.routeId !== "string" || value.routeId.length === 0)
    throw new TypeError(`hosting.serverPages[${index}].routeId must be a non-empty string`);

  if (typeof value.buildIdentity !== "string" || value.buildIdentity.length === 0)
    throw new TypeError(`hosting.serverPages[${index}].buildIdentity must be a non-empty string`);

  if (!isRecord(value.serverEntry))
    throw new TypeError(`hosting.serverPages[${index}].serverEntry must be a record`);

  assertExactKeys(
    value.serverEntry,
    ["path", "exportName"],
    `hosting.serverPages[${index}].serverEntry`,
  );

  const entryPath = value.serverEntry.path;
  const exportName = value.serverEntry.exportName;

  assertSafeServerArtifactPath(entryPath, `hosting.serverPages[${index}].serverEntry.path`);

  if (typeof exportName !== "string" || exportName.length === 0)
    throw new TypeError(`hosting.serverPages[${index}].serverEntry.exportName must be non-empty`);

  if (!isRecord(value.projection))
    throw new TypeError(`hosting.serverPages[${index}].projection must be a record`);

  assertExactKeys(
    value.projection,
    ["producer", "activation", "delivery", "hydrationMismatch"],
    `hosting.serverPages[${index}].projection`,
  );

  const expectedDelivery = version === 1 ? "complete" : "progressive";

  if (value.projection.producer !== "ssr" || value.projection.delivery !== expectedDelivery)
    throw new TypeError(`hosting.serverPages[${index}] has an unsupported route projection`);

  if (value.projection.activation !== "hydrate" && value.projection.activation !== "none")
    throw new TypeError(`hosting.serverPages[${index}] has an unsupported activation mode`);

  if (
    value.projection.hydrationMismatch !== "client-remount" &&
    value.projection.hydrationMismatch !== "fatal"
  )
    throw new TypeError(
      `hosting.serverPages[${index}] has an unsupported hydration mismatch policy`,
    );

  const base = {
    routeId: value.routeId,
    view,
    buildIdentity: value.buildIdentity,
    format: "document" as const,
    serverEntry: Object.freeze({ path: entryPath, exportName }),
  };
  const keys = ["version", "routeId", "buildIdentity", "format", "serverEntry", "projection"];

  if (viewDescriptor) keys.push("view");
  if (version === 2) keys.push("progressivePolicy");

  const policyDescriptor = Object.getOwnPropertyDescriptor(value, "progressivePolicy");

  if (version === 2 && (!policyDescriptor || !("value" in policyDescriptor)))
    throw new TypeError(
      `hosting.serverPages[${index}].progressivePolicy must be an own data field`,
    );

  if (value.projection.activation === "hydrate") {
    keys.push("resumeAsset");

    assertExactKeys(value, keys, `hosting.serverPages[${index}]`);

    if (typeof value.resumeAsset !== "string")
      throw new TypeError(`hosting.serverPages[${index}].resumeAsset must be a string`);

    if (version === 1) {
      const projection = Object.freeze({
        producer: "ssr" as const,
        activation: "hydrate" as const,
        delivery: "complete" as const,
        hydrationMismatch: value.projection.hydrationMismatch,
      });

      return Object.freeze({
        version: 1 as const,
        ...base,
        projection,
        resumeAsset: value.resumeAsset,
      });
    }

    const progressivePolicy = snapshotProgressivePolicy(policyDescriptor!.value);
    const projection = Object.freeze({
      producer: "ssr" as const,
      activation: "hydrate" as const,
      delivery: "progressive" as const,
      hydrationMismatch: value.projection.hydrationMismatch,
    });

    return Object.freeze({
      version: 2 as const,
      ...base,
      projection,
      resumeAsset: value.resumeAsset,
      progressivePolicy,
    });
  }

  assertExactKeys(value, keys, `hosting.serverPages[${index}]`);

  if (version === 1) {
    const projection = Object.freeze({
      producer: "ssr" as const,
      activation: "none" as const,
      delivery: "complete" as const,
      hydrationMismatch: value.projection.hydrationMismatch,
    });

    return Object.freeze({ version: 1 as const, ...base, projection });
  }

  const progressivePolicy = snapshotProgressivePolicy(policyDescriptor!.value);
  const projection = Object.freeze({
    producer: "ssr" as const,
    activation: "none" as const,
    delivery: "progressive" as const,
    hydrationMismatch: value.projection.hydrationMismatch,
  });

  return Object.freeze({ version: 2 as const, ...base, projection, progressivePolicy });
}

/** Read and freeze a real data-only dispatcher descriptor. */
function snapshotRouteDataEntry(value: unknown): HostingRouteDataEntryV1 {
  const row = jsonRecord(value, "hosting.routeData");

  assertExactKeys(row, ["renderIdentity", "serverEntry"], "hosting.routeData");
  assertString(row.renderIdentity, "hosting.routeData.renderIdentity");

  if (!row.renderIdentity)
    throw new TypeError("hosting.routeData.renderIdentity must be non-empty");

  const entry = jsonRecord(row.serverEntry, "hosting.routeData.serverEntry");

  assertExactKeys(entry, ["path", "exportName"], "hosting.routeData.serverEntry");
  assertSafeServerArtifactPath(entry.path, "hosting.routeData.serverEntry.path");

  if (entry.exportName !== "default")
    throw new TypeError("hosting.routeData.serverEntry.exportName must be default");

  return Object.freeze({
    renderIdentity: row.renderIdentity,
    serverEntry: Object.freeze({
      path: entry.path,
      exportName: "default" as const,
    }),
  });
}

/** Read and freeze checked data capability for its captured route-view list. */
export function snapshotServerRouteLoadPrograms(
  value: unknown,
): readonly HostingRouteLoadProgramV1[] {
  const rows = dataArray(value, "hosting.routeLoadPrograms");

  if (rows.length === 0)
    throw new TypeError(
      "hosting.routeLoadPrograms must contain the complete route-view population",
    );

  const seen = new Set<string>();
  const programs = rows.map((item, index) => {
    const label = "hosting.routeLoadPrograms[" + index + "]";
    const row = jsonRecord(item, label);

    assertExactKeys(row, ["view", "routeId", "actionRouteIds"], label);

    if (row.view !== "page" && row.view !== "not-found")
      throw new TypeError(label + ".view is unsupported");

    assertString(row.routeId, label + ".routeId");
    if (!row.routeId) throw new TypeError(label + ".routeId must be non-empty");
    const identity = JSON.stringify([row.view, row.routeId]);

    if (seen.has(identity)) throw new TypeError("hosting.routeLoadPrograms repeats a route view");

    const actionRouteIds = dataArray(row.actionRouteIds, label + ".actionRouteIds").map(
      (actionRouteId, actionIndex) => {
        assertString(actionRouteId, label + ".actionRouteIds[" + actionIndex + "]");

        if (!actionRouteId)
          throw new TypeError(label + ".actionRouteIds[" + actionIndex + "] must be non-empty");

        return actionRouteId;
      },
    );

    if (new Set(actionRouteIds).size !== actionRouteIds.length)
      throw new TypeError(label + ".actionRouteIds must be unique");

    seen.add(identity);

    return Object.freeze({
      view: row.view,
      routeId: row.routeId,
      actionRouteIds: Object.freeze(actionRouteIds),
    });
  });

  return Object.freeze(programs);
}

/** Read and freeze server-artifact metadata without reading or authenticating artifact bytes. */
export function snapshotServerArtifacts(value: unknown): readonly HostingServerArtifactSnapshot[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("hosting.serverArtifacts must be a non-empty array");

  const artifacts = value.map((artifact, index): HostingServerArtifactSnapshot => {
    if (!isRecord(artifact))
      throw new TypeError(`hosting.serverArtifacts[${index}] must be a record`);

    assertExactKeys(artifact, ["path", "sha256"], `hosting.serverArtifacts[${index}]`);

    assertSafeServerArtifactPath(artifact.path, `hosting.serverArtifacts[${index}].path`);

    if (typeof artifact.sha256 !== "string" || !sha256Pattern.test(artifact.sha256))
      throw new TypeError(`hosting.serverArtifacts[${index}].sha256 must be lowercase SHA-256 hex`);

    return Object.freeze({ path: artifact.path, sha256: artifact.sha256 });
  });
  const paths = new Set(artifacts.map((artifact) => artifact.path));

  if (paths.size !== artifacts.length) throw new TypeError("duplicate server artifact path");

  for (const path of paths) {
    const segments = path.split("/");
    let ancestor = "";

    for (const segment of segments.slice(0, -1)) {
      ancestor = ancestor === "" ? segment : `${ancestor}/${segment}`;

      if (paths.has(ancestor))
        throw new TypeError(`server artifact paths conflict as a file and directory: ${path}`);
    }
  }

  return Object.freeze(artifacts);
}

export function assertSafeServerArtifactPath(
  value: unknown,
  label: string,
): asserts value is string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);

  try {
    canonicalizePublicFilePath(value);
  } catch {
    throw new TypeError(`${label} must be a safe slash-separated relative path`);
  }

  for (const segment of value.split("/")) {
    if (/[<>:"|?*]/u.test(segment) || /[ .]$/u.test(segment))
      throw new TypeError(`${label} contains a path segment unsafe on Windows`);

    const deviceName = segment.split(".", 1)[0]!.replace(/[ .]+$/u, "");

    if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/iu.test(deviceName))
      throw new TypeError(`${label} contains a reserved Windows device name`);
  }
}

function validatePublicFileRecords(files: readonly HostingPublicFileMetadataSnapshot[]): void {
  const storagePaths = new Set<string>();
  const urlPaths = new Set<string>();

  for (const file of files) {
    const canonicalURL = canonicalizePublicFilePath(file.relativePath);

    assertCanonicalPublicFilePath(file.urlPath);

    if (canonicalURL !== file.urlPath)
      throw new TypeError(
        `public file URL path does not match its storage path: ${file.relativePath}`,
      );

    if (file.urlPath === "/_hesperia" || file.urlPath.startsWith("/_hesperia/"))
      throw new TypeError(`public file path is reserved: ${file.urlPath}`);

    if (storagePaths.has(file.relativePath))
      throw new TypeError(`duplicate public file storage path: ${file.relativePath}`);

    if (urlPaths.has(file.urlPath))
      throw new TypeError(`duplicate public file URL path: ${file.urlPath}`);

    storagePaths.add(file.relativePath);
    urlPaths.add(file.urlPath);
  }

  for (const path of storagePaths) {
    const segments = path.split("/");
    let ancestor = "";

    for (const segment of segments.slice(0, -1)) {
      ancestor = ancestor === "" ? segment : `${ancestor}/${segment}`;

      if (storagePaths.has(ancestor))
        throw new TypeError(`public file storage paths conflict as a file and directory: ${path}`);
    }
  }
}

export function validateContentType(value: unknown, path: string, label = "asset"): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    containsControlCharacters(value)
  )
    throw new TypeError(`${label} contentType is invalid: ${path}`);

  try {
    const headers = new Headers([["content-type", value]]);

    if (!headers.get("content-type")) throw new TypeError();
  } catch {
    throw new TypeError(`${label} contentType is invalid: ${path}`);
  }

  return value;
}

export function containsControlCharacters(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;

    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }

  return false;
}

export async function digestHex(bytes: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assertExactKeys(
  record: Record<PropertyKey, unknown>,
  keys: string[],
  label: string,
): void {
  const actual = Reflect.ownKeys(record);

  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  )
    throw new TypeError(`${label} has unexpected fields`);
}

export function snapshotTargetedHosting(
  value: unknown,
): (HostingRecordV1 | HostingRecordV2 | HostingRecordV3) & { readonly mode: "production" } {
  const hosting = jsonRecord(value, "hosting");
  const version = hosting.version;

  if (version !== 1 && version !== 2 && version !== 3)
    throw new TypeError("unsupported hosting record version");

  const keys = ["version", "mode", "standaloneMountURL", "startupAsset", "assets"];

  if (version !== 1) keys.push("publicFiles");

  if (version === 3) keys.push("serverPages", "serverArtifacts");
  const buildIdentityDescriptor = Object.getOwnPropertyDescriptor(hosting, "buildIdentity");
  const routeDataDescriptor = Object.getOwnPropertyDescriptor(hosting, "routeData");
  const routeLoadProgramsDescriptor = Object.getOwnPropertyDescriptor(hosting, "routeLoadPrograms");
  const staticServingPagesDescriptor = Object.getOwnPropertyDescriptor(
    hosting,
    "staticServingPages",
  );

  if (
    (!buildIdentityDescriptor && "buildIdentity" in hosting) ||
    (!routeDataDescriptor && "routeData" in hosting) ||
    (!routeLoadProgramsDescriptor && "routeLoadPrograms" in hosting) ||
    (!staticServingPagesDescriptor && "staticServingPages" in hosting)
  )
    throw new TypeError("Hosting server capability fields must be own data fields");

  if (
    version !== 3 &&
    (buildIdentityDescriptor ||
      routeDataDescriptor ||
      routeLoadProgramsDescriptor ||
      staticServingPagesDescriptor)
  )
    throw new TypeError("Server capability fields require a V3 hosting record");

  if (buildIdentityDescriptor) keys.push("buildIdentity");
  if (routeDataDescriptor) keys.push("routeData");
  if (routeLoadProgramsDescriptor) keys.push("routeLoadPrograms");
  if (staticServingPagesDescriptor) keys.push("staticServingPages");

  assertExactKeys(hosting, keys, "hosting record");

  if (hosting.mode !== "production")
    throw new TypeError("targeted hosting must use production mode");

  assertString(hosting.standaloneMountURL, "standaloneMountURL");

  if (canonicalizeMountURL(hosting.standaloneMountURL) !== hosting.standaloneMountURL)
    throw new TypeError("standaloneMountURL must already be canonical");

  assertString(hosting.startupAsset, "startupAsset");
  assertCanonicalAssetPath(hosting.startupAsset, "startupAsset");

  const assets = Object.freeze(
    dataArray(hosting.assets, "hosting.assets").map((item, index) => {
      const asset = jsonRecord(item, `hosting.assets[${index}]`);

      assertExactKeys(asset, ["path", "sha256", "contentType"], `hosting.assets[${index}]`);
      assertString(asset.path, "asset path");
      assertCanonicalAssetPath(asset.path, "asset path");
      assertDigest(asset.sha256, `asset digest: ${asset.path}`);

      return Object.freeze({
        path: asset.path,
        sha256: asset.sha256,
        contentType: validateContentType(asset.contentType, asset.path),
      });
    }),
  );
  const managedPaths = new Set(assets.map((asset) => asset.path));

  if (!assets.length || managedPaths.size !== assets.length)
    throw new TypeError("asset inventory must be non-empty and contain unique paths");

  if (!managedPaths.has(hosting.startupAsset))
    throw new TypeError("startupAsset is missing from the captured asset inventory");

  const base = {
    mode: "production" as const,
    standaloneMountURL: hosting.standaloneMountURL,
    startupAsset: hosting.startupAsset,
    assets,
  };

  if (version === 1) return Object.freeze({ version, ...base });

  const publicFiles = Object.freeze(
    snapshotPublicFileMetadata(hosting.publicFiles).map((file) => {
      assertDigest(file.sha256, `public file digest: ${file.urlPath}`);

      return Object.freeze({
        relativePath: file.relativePath,
        urlPath: file.urlPath,
        sha256: file.sha256,
        contentType: validateContentType(file.contentType, file.urlPath, "public file"),
      });
    }),
  );

  if (version === 2) return Object.freeze({ version, ...base, publicFiles });

  const routeData = routeDataDescriptor
    ? snapshotRouteDataEntry(routeDataDescriptor.value)
    : undefined;

  if (buildIdentityDescriptor) assertString(buildIdentityDescriptor.value, "hosting.buildIdentity");
  const buildIdentity = buildIdentityDescriptor
    ? (buildIdentityDescriptor.value as string)
    : undefined;
  const staticServingPages = staticServingPagesDescriptor
    ? snapshotStaticServingPages(staticServingPagesDescriptor.value)
    : undefined;
  const serverPages = snapshotServerPages(
    hosting.serverPages,
    routeData !== undefined || (staticServingPages?.length ?? 0) > 0,
  );
  const routeLoadPrograms = routeLoadProgramsDescriptor
    ? snapshotServerRouteLoadPrograms(routeLoadProgramsDescriptor.value)
    : undefined;
  const serverArtifacts = snapshotServerArtifacts(hosting.serverArtifacts);
  const artifactPaths = new Set(serverArtifacts.map((artifact) => artifact.path));

  if (serverPages.length === 0 && !routeData && !staticServingPages?.length)
    throw new TypeError("Hosting requires a server, static-serving, or route-data entry");

  if (staticServingPages?.length && !buildIdentity)
    throw new TypeError("Static serving requires the captured build identity");

  if (routeData && (!buildIdentity || !routeLoadPrograms))
    throw new TypeError(
      "hosting.routeData requires a build identity and complete route-load programs",
    );

  if (buildIdentity && serverPages.some((page) => page.buildIdentity !== buildIdentity))
    throw new TypeError("hosting.buildIdentity differs from a captured server page");

  validateServerPlanReferences(
    serverPages,
    artifactPaths,
    managedPaths,
    routeData,
    staticServingPages,
  );

  if (buildIdentity && staticServingPages?.some((page) => page.buildIdentity !== buildIdentity))
    throw new TypeError("hosting.buildIdentity differs from a static-serving page");

  return Object.freeze({
    version,
    ...base,
    publicFiles,
    ...(buildIdentity ? { buildIdentity } : {}),
    serverPages,
    ...(staticServingPages ? { staticServingPages } : {}),
    serverArtifacts,
    ...(routeData ? { routeData } : {}),
    ...(routeLoadPrograms ? { routeLoadPrograms } : {}),
  });
}

/** Check that captured page plans refer to their dispatcher and managed resume assets. */
export function validateServerPlanReferences(
  serverPages: readonly HostingServerPagePlan[],
  artifactPaths: ReadonlySet<string>,
  managedPaths: ReadonlySet<unknown>,
  routeData?: HostingRouteDataEntryV1,
  staticServingPages: readonly HostingStaticServingPagePlanV1[] = [],
): void {
  const routeIdentities = new Set<string>();
  const firstPage = serverPages[0];

  for (const page of serverPages) {
    const routeIdentity = JSON.stringify([page.view ?? "page", page.routeId]);

    if (routeIdentities.has(routeIdentity))
      throw new TypeError("duplicate server route view plan: " + routeIdentity);

    routeIdentities.add(routeIdentity);

    if (
      firstPage &&
      (page.buildIdentity !== firstPage.buildIdentity ||
        page.serverEntry.path !== firstPage.serverEntry.path ||
        page.serverEntry.exportName !== firstPage.serverEntry.exportName)
    )
      throw new TypeError("server pages must share one build identity and dispatcher entry");

    if (page.projection.activation === "hydrate") {
      const resumeAsset = page.resumeAsset;

      if (typeof resumeAsset !== "string")
        throw new TypeError(`resumeAsset for route ${page.routeId} must be a string`);

      assertCanonicalAssetPath(resumeAsset, `resumeAsset for route ${page.routeId}`);

      if (!managedPaths.has(resumeAsset))
        throw new TypeError(`resumeAsset is missing from the managed inventory: ${resumeAsset}`);
    }
  }

  if (firstPage && !artifactPaths.has(firstPage.serverEntry.path))
    throw new TypeError("server dispatcher entry is missing from the artifact inventory");

  const firstStatic = staticServingPages[0];

  for (const page of staticServingPages) {
    const identity = JSON.stringify(["page", page.routeId]);

    if (routeIdentities.has(identity))
      throw new TypeError("static and server page plans repeat a route identity: " + identity);

    routeIdentities.add(identity);

    if (
      !artifactPaths.has(page.serverEntry.path) ||
      (firstStatic &&
        (page.buildIdentity !== firstStatic.buildIdentity ||
          page.renderIdentity !== firstStatic.renderIdentity ||
          page.routeTreeIdentity !== firstStatic.routeTreeIdentity ||
          page.serverEntry.path !== firstStatic.serverEntry.path ||
          page.serverEntry.exportName !== firstStatic.serverEntry.exportName)) ||
      (firstPage &&
        (page.buildIdentity !== firstPage.buildIdentity ||
          page.serverEntry.path !== firstPage.serverEntry.path ||
          page.serverEntry.exportName !== firstPage.serverEntry.exportName))
    )
      throw new TypeError("Static pages must share the selected build and dispatcher");
  }

  if (routeData) {
    if (!artifactPaths.has(routeData.serverEntry.path))
      throw new TypeError("route-data dispatcher entry is missing from the artifact inventory");

    if (
      firstPage &&
      (firstPage.serverEntry.path !== routeData.serverEntry.path ||
        firstPage.serverEntry.exportName !== routeData.serverEntry.exportName)
    )
      throw new TypeError("SSR pages and route data must share the captured server dispatcher");

    if (
      firstStatic &&
      (firstStatic.serverEntry.path !== routeData.serverEntry.path ||
        firstStatic.serverEntry.exportName !== routeData.serverEntry.exportName ||
        firstStatic.renderIdentity !== routeData.renderIdentity)
    )
      throw new TypeError(
        "Static pages and route data must share the captured dispatcher and render identity",
      );
  }
}

export function assertString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
}

export function assertDigest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !sha256Pattern.test(value))
    throw new TypeError(`${label} must be lowercase SHA-256 hex`);
}

export function jsonRecord(value: unknown, label: string): Record<PropertyKey, unknown> {
  if (!isRecord(value)) throw new TypeError(`${label} must be a record`);

  return value;
}

export function dataArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  return value;
}

export function ownDataFields(value: unknown, label: string): Record<PropertyKey, unknown> {
  const record = jsonRecord(value, label);

  return dataProperties(record, label);
}

export function dataProperties(value: object, label: string): Record<PropertyKey, unknown> {
  const entries: [string, unknown][] = [];

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(`${label} cannot contain symbol keys`);

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`${label}.${key} must be an own data property`);

    entries.push([key, descriptor.value]);
  }

  return Object.fromEntries(entries);
}

export function snapshotJsonData(
  value: unknown,
  label: string,
  ancestors = new Set<object>(),
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;

  if (typeof value === "number" && Number.isFinite(value)) return value;

  if (typeof value !== "object" || value === null)
    throw new TypeError(`${label} must contain only JSON data`);

  if (ancestors.has(value)) throw new TypeError(`${label} cannot contain cycles`);

  ancestors.add(value);

  try {
    const fields = dataProperties(value, label);

    if (Array.isArray(value)) {
      const length = fields.length;

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        Reflect.ownKeys(fields).length !== length + 1 ||
        Array.from({ length }, (_, index) => String(index)).some(
          (key) => !Object.hasOwn(fields, key),
        )
      )
        throw new TypeError(`${label} must be a dense data array without extra fields`);

      return Object.freeze(
        Array.from({ length }, (_, index) =>
          snapshotJsonData(fields[index], `${label}[${index}]`, ancestors),
        ),
      );
    }

    return Object.freeze(
      Object.fromEntries(
        Object.entries(fields).map(([key, item]) => [
          key,
          snapshotJsonData(item, `${label}.${key}`, ancestors),
        ]),
      ),
    );
  } finally {
    ancestors.delete(value);
  }
}

export function immutableMap<K, V>(files: Map<K, V>): ReadonlyMap<K, V> {
  const view: ReadonlyMap<K, V> = Object.freeze({
    size: files.size,
    get: (key: K) => files.get(key),
    has: (key: K) => files.has(key),
    entries: () => files.entries(),
    keys: () => files.keys(),
    values: () => files.values(),
    [Symbol.iterator]: () => files[Symbol.iterator](),
    forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
      files.forEach((value, key) => callback.call(thisArg, value, key, view));
    },
  });

  return view;
}

export function immutableBlobMap(files: Map<string, Blob>): ReadonlyMap<string, Blob> {
  return immutableMap(files);
}
