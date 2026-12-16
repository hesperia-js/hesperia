import type { ConcreteRoutePlan } from "./route-capabilities.ts";
import type {
  InProcessTargetedCapturedBuild,
  InProcessTargetedDeploymentCapturedBuildV4,
  TargetedStaticCapturedBuildV1,
} from "./build-control.ts";
import type {
  ResolvedGeneratedAssets,
  ResolvedProgressivePolicyV1,
  ResumeGraph,
  ServerErrorProjection,
} from "hesperia/runtime";
import type { RouteParams } from "hesperia/routing";
import type { GeneratedAssetSelection } from "./generated-assets.ts";

export { createHost } from "./application-host.ts";
export { createGeneratedAssetHost } from "./generated-asset-host.ts";
export type { GeneratedAssetHost } from "./generated-asset-host.ts";
export type { GeneratedAssetSelection } from "./generated-assets.ts";
export type { ConcreteRoutePlan, RoutePlanCapabilitiesV1 } from "./route-capabilities.ts";
export { snapshotProductionTarget } from "./target.ts";
export { createTargetedHost } from "./targeted-host.ts";
export type { TargetedHostResource } from "./targeted-host.ts";
export type {
  ProductionTargetV1,
  CapturedProductionTargetV1,
  BrowserStaticBinding,
} from "./target.ts";
export type {
  BrowserControlProvenanceV1,
  BrowserControlV3,
  ServerControlV3,
  TargetedControlRecordV3,
  PersistedBrowserV3,
  PersistedServerV3,
  PersistedTargetedBuildV3,
  PersistedTargetedDeploymentV4,
  TargetedCapturedBuild,
  InProcessTargetedCapturedBuild,
  TargetedStaticCapturedBuildV1,
  StaticControlV1,
  PersistedTargetedStaticBuildV1,
  TargetedDeploymentCapturedBuildV4,
  InProcessTargetedDeploymentCapturedBuildV4,
  WorkerCaptureDataV1,
  WorkerCaptureDataV2,
} from "./build-control.ts";

/** A verified browser artifact inventory in the legacy captured record format. */
export interface HostingRecordV1 {
  /** The legacy captured record version. */
  readonly version: 1;
  /** The build mode that produced the captured assets. */
  readonly mode: "development" | "production";
  /** The canonical mount path saved with the standalone build. */
  readonly standaloneMountURL: string;
  /** The full logical `/assets/...` key of the browser startup module. */
  readonly startupAsset: string;
  /** The complete immutable asset inventory and its expected SHA-256 digests. */
  readonly assets: readonly HostingAssetRecord[];
}

/** One unimported public file captured for exact requests under the application mount. */
export interface HostingPublicFileRecord {
  /** Raw slash-separated path relative to the public source directory, without a leading slash. */
  readonly relativePath: string;
  /** Canonical application-relative URL path for this file. */
  readonly urlPath: string;
  /** Lowercase, unprefixed SHA-256 digest of the captured file bytes. */
  readonly sha256: string;
  /** Response media type for this file. */
  readonly contentType: string;
}

/** A captured hosting record with a separate inventory for public files. */
export interface HostingRecordV2 {
  /** The public-file captured record version. */
  readonly version: 2;
  /** The build mode that produced the captured assets. */
  readonly mode: "development" | "production";
  /** The canonical mount path saved with the standalone build. */
  readonly standaloneMountURL: string;
  /** The full logical `/assets/...` key of the browser startup module. */
  readonly startupAsset: string;
  /** The complete immutable managed-asset inventory and its expected digests. */
  readonly assets: readonly HostingAssetRecord[];
  /** The complete immutable public-file inventory and its expected digests. */
  readonly publicFiles: readonly HostingPublicFileRecord[];
}

/** Resolved rendering choices recorded for one request-time SSR route. */
export type ResolvedSSRRouteProjection = Extract<ConcreteRoutePlan, { readonly producer: "ssr" }>;

/** Captured selection for one request-served static route. */
export interface HostingStaticServingPagePlanV1 {
  /** Static-serving record version. */
  readonly version: 1;
  /** Page identity selected from the captured route tree. */
  readonly routeId: string;
  /** Build identity shared with the generated request dispatcher. */
  readonly buildIdentity: string;
  /** Render identity selected by the paired compiler capture. */
  readonly renderIdentity: string;
  /** SHA-256 identity of the selected route manifest. */
  readonly routeTreeIdentity: string;
  /** Selected complete, non-hydrating static page projection. */
  readonly projection: Extract<ConcreteRoutePlan, { readonly producer: "ssg" }> & {
    readonly activation: "none";
    readonly delivery: "complete";
    readonly hydrationMismatch: "client-remount";
  };
  /** Captured dispatcher path and its default export. */
  readonly serverEntry: { readonly path: string; readonly exportName: "default" };
}

/** Shared identity and entry metadata for one generated request-time page plan. */
export interface HostingServerPagePlanBase {
  /** Page-plan record version. */
  readonly version: 1 | 2;
  /** Canonical route identity selected from the captured route manifest. */
  readonly routeId: string;
  /** Selected route view. Legacy records without this field represent a page. */
  readonly view?: "page" | "not-found";
  /** Build identity shared by the plan, generated entry and resume module. */
  readonly buildIdentity: string;
  /** Server renderer output format. */
  readonly format: "document";
  /** Generated server-entry module and export selected for this page plan. */
  readonly serverEntry: {
    /** Private capture-relative module path. */
    readonly path: string;
    /** Named export that implements the captured request dispatcher. */
    readonly exportName: string;
  };
}

/** One route's resolved SSR projection and generated browser resume asset. */
export type HostingServerPagePlan = HostingServerPagePlanBase &
  (
    | {
        /** Complete plans retain their existing version and carry no progressive policy. */
        readonly version: 1;
        readonly projection: ResolvedSSRRouteProjection & { readonly delivery: "complete" };
        readonly progressivePolicy?: never;
      }
    | {
        /** Progressive plans require a complete captured deployment resource policy. */
        readonly version: 2;
        readonly projection: ResolvedSSRRouteProjection & { readonly delivery: "progressive" };
        readonly progressivePolicy: ResolvedProgressivePolicyV1;
      }
  ) &
  (
    | {
        /** Hydrated output has an exact managed resume module. */
        readonly projection: ResolvedSSRRouteProjection & {
          readonly activation: "hydrate";
        };
        /** Canonical managed `/assets/...` path for the generated resume module. */
        readonly resumeAsset: string;
      }
    | {
        /** Non-hydrated output does not carry a browser resume module. */
        readonly projection: ResolvedSSRRouteProjection & {
          readonly activation: "none";
        };
        /** No resume asset belongs to a non-hydrated route. */
        readonly resumeAsset?: never;
      }
  );

/** Digest inventory row for a non-servable generated server artifact. */
export interface HostingServerArtifactRecord {
  /** Slash-separated path relative to the private server capture directory. */
  readonly path: string;
  /** Lowercase, unprefixed SHA-256 digest of the captured artifact bytes. */
  readonly sha256: string;
}

/** The fixed generated-page location associated with one captured static route. */
export interface HostingStaticPageRecordV1 {
  /** Canonical route identity selected from the captured manifest. */
  readonly routeId: string;
  /** Producer-issued canonical variant identity; Hosting validates and retains it. */
  readonly variantId: string;
  /** Canonical application-relative URL pathname for the generated document. */
  readonly logicalPathname: string;
  /** Fixed path below the captured static directory. */
  readonly path: string;
  /** SHA-256 of the exact generated document or terminal-response body bytes. */
  readonly sha256: string;
  /** Explicit tags captured from this output; absent on records created before tag capture. */
  readonly tags?: readonly string[];
  /** Exact terminal Response metadata; absent records are legacy generated HTML documents. */
  readonly terminalResponse?: {
    /** Route whose requestless StaticLoad returned the terminal Response. */
    readonly producingRouteId: string;
    /** Original native Response status. */
    readonly status: number;
    /** Original native Response status text, including an empty string. */
    readonly statusText: string;
    /** Original native Headers entries, retaining separate Set-Cookie values. */
    readonly headers: readonly (readonly [string, string])[];
    /** Distinguishes a null body from a present body containing zero bytes. */
    readonly body: "null" | "present";
  };
}

/** One private closure reference captured with the static entry's qualified pair. */
export interface HostingStaticClosureReferenceV1 {
  /** The member of the server/resume pair identified by this record. */
  readonly target: "server" | "resume";
  /** Private evidence-file path present in the server artifact inventory. */
  readonly evidenceRef: string;
  /** Producer-captured resolver-graph digest using the sha256- prefix and full digest. */
  readonly resolverGraphDigest: string;
}

/** Production SSG metadata with generated HTML separate from managed and authored files. */
export interface HostingStaticRecordV1 {
  /** Version of this distinct static hosting record. */
  readonly version: 1;
  /** Build identity shared with the admitted static entry and closure pair. */
  readonly buildIdentity: string;
  /** Static output is production only. */
  readonly mode: "production";
  /** Canonical application mount path retained with the capture. */
  readonly standaloneMountURL: string;
  /** Managed assets keyed by canonical /assets paths; no startup asset is implied. */
  readonly managedFiles: readonly HostingAssetRecord[];
  /** Authored public files, kept separate from generated documents. */
  readonly publicFiles: readonly HostingPublicFileRecord[];
  /** Generated document or terminal-response mappings and exact body byte digests. */
  readonly staticPages: readonly HostingStaticPageRecordV1[];
  /** Complete private non-servable artifact inventory. */
  readonly serverArtifacts: readonly HostingServerArtifactRecord[];
  /** Captured server/resume reference metadata; this readback record does not issue qualification. */
  readonly privateQualification: {
    readonly serverClosure: HostingStaticClosureReferenceV1;
    readonly resumeClosure: HostingStaticClosureReferenceV1;
  };
}

/** Checked route-loader action identities for one captured route view. */
export interface HostingRouteLoadProgramV1 {
  /** Route view whose root-to-leaf loaders were checked. */
  readonly view: "page" | "not-found";
  /** Canonical route identity selected from the captured route manifest. */
  readonly routeId: string;
  /** Route files with loaders, in root-to-leaf execution order. An empty list proves no loader. */
  readonly actionRouteIds: readonly string[];
}

/** Actual captured dispatcher for route-data requests that have no selected SSR page plan. */
export interface HostingRouteDataEntryV1 {
  /** Render identity emitted by the checked server/resume pair. */
  readonly renderIdentity: string;
  /** Actual emitted server dispatcher selected by the Host. */
  readonly serverEntry: {
    readonly path: string;
    readonly exportName: "default";
  };
}

/** A captured hosting record with a separate, non-servable server-artifact inventory. */
export interface HostingRecordV3 extends Omit<HostingRecordV2, "version"> {
  /** The request-time SSR or route-data captured record version. */
  readonly version: 3;
  /** Build identity shared by this server entry and its checked source capture, when present. */
  readonly buildIdentity?: string;
  /** Resolved SSR plans; empty when only static serving or route-data is selected. */
  readonly serverPages: readonly HostingServerPagePlan[];
  /** Separate captured request-served static plans, when selected for this build. */
  readonly staticServingPages?: readonly HostingStaticServingPagePlanV1[];
  /** Complete private server-artifact inventory and expected digests. */
  readonly serverArtifacts: readonly HostingServerArtifactRecord[];
  /** Actual data-only server dispatcher when this build has route-data capability. */
  readonly routeData?: HostingRouteDataEntryV1;
  /** Checked route-loader action identities for the complete captured route-view population. */
  readonly routeLoadPrograms?: readonly HostingRouteLoadProgramV1[];
}

/** Host-issued route-data intention bound to the exact Fetch Accept request. */
export interface RouteDataRequestV1 {
  readonly version: 1;
  readonly mediaType: "application/vnd.hesperia.route-data+json;version=1";
}

/** A hosting record version accepted by this package. */
export type HostingRecord = HostingRecordV1 | HostingRecordV2 | HostingRecordV3;

/** One browser asset in a captured hosting record. */
export interface HostingAssetRecord {
  /** Canonical logical asset key, beginning with `/assets/`. */
  readonly path: string;
  /** Lowercase, unprefixed SHA-256 digest of the captured file bytes. */
  readonly sha256: string;
  /** Response media type for this asset. */
  readonly contentType: string;
}

/** The host's input projection of a browser build; no source or control files belong here. */
export interface CapturedBrowserBuild {
  /** Versioned deployment settings and browser asset inventory. */
  readonly hosting: HostingRecordV1;
  /** Browser asset bytes keyed by the exact logical path in `hosting.assets`. */
  readonly files: ReadonlyMap<string, Blob>;
}

/** A captured build with separate managed-asset and public-file byte maps. */
export interface CapturedPublicBuild {
  /** Versioned deployment settings and both captured inventories. */
  readonly hosting: HostingRecordV2;
  /** Managed browser asset bytes keyed by the exact logical path in `hosting.assets`. */
  readonly files: ReadonlyMap<string, Blob>;
  /** Public-file bytes keyed by the exact application URL path in `hosting.publicFiles`. */
  readonly publicFiles: ReadonlyMap<string, Blob>;
}

/** A request-time SSR build with separate managed, public, and private server maps. */
export interface CapturedServerBuild {
  /** Versioned deployment settings and the resolved server-page plans. */
  readonly hosting: HostingRecordV3;
  /** Managed browser asset bytes keyed by the exact logical path in `hosting.assets`. */
  readonly files: ReadonlyMap<string, Blob>;
  /** Public-file bytes keyed by the exact application URL path in `hosting.publicFiles`. */
  readonly publicFiles: ReadonlyMap<string, Blob>;
  /** Private server artifact bytes keyed by the exact path in `hosting.serverArtifacts`. */
  readonly serverFiles: ReadonlyMap<string, Blob>;
}

/** A source-free SSG capture with four separate, exact byte maps. */
export interface CapturedStaticBuildV1 {
  /** Versioned production static metadata, separate from the SSR record. */
  readonly hosting: HostingStaticRecordV1;
  /** Managed browser assets keyed by the exact path in hosting.managedFiles. */
  readonly files: ReadonlyMap<string, Blob>;
  /** Authored public files keyed by the exact URL in hosting.publicFiles. */
  readonly publicFiles: ReadonlyMap<string, Blob>;
  /** Private native source and qualification artifacts keyed by path. */
  readonly serverFiles: ReadonlyMap<string, Blob>;
  /** Generated HTML bytes keyed by the exact path in hosting.staticPages. */
  readonly staticFiles: ReadonlyMap<string, Blob>;
}

/** A captured build version accepted by this package. */
export type CapturedBuild = CapturedBrowserBuild | CapturedPublicBuild;

export type {
  ResolvedDeployment,
  ResolvedDeploymentV1,
  ResolvedDeploymentV2,
} from "./deployment.ts";

/** Optional per-host deployment selection. */
export interface HostSelection {
  /** Path-only mount override; raw Unicode is canonicalized before use. */
  readonly mountURL?: string;

  /** Generated-resource references and native module credentials, bound once per host. */
  readonly generatedAssets?: GeneratedAssetSelection;

  /** Single canonical application origin for browser deployment. */
  readonly applicationOrigin?: string;
}

/** A mounted application and its synchronous Fetch request handler. */
export interface ApplicationHost {
  /** Frozen deployment binding used by generated documents and browser startup. */
  readonly generatedAssets: ResolvedGeneratedAssets;

  /** Canonical application and managed asset namespace paths. */
  readonly mount: {
    /** Application path prefix, with `/` representing the origin root. */
    readonly pathname: string;
    /** Managed namespace path that serves the wrapper and captured assets. */
    readonly assetPath: string;
  };

  /**
   * Serve the wrapper or captured assets in the managed namespace, exact public
   * file GET/HEAD requests under the application mount, and HTML GET/HEAD
   * document requests. Managed namespace misses return 404. Public-file misses
   * follow the HTML document fallback or backend fallthrough policy. Other
   * methods for known managed resources return 405; other public-file methods
   * return `undefined` so another host can try them.
   */
  handle(request: Request): Response | undefined;
}

/** A loaded, build-bound generated entry that owns one request render or route-data operation. */
export interface ServerRequestEntry {
  /** Identity shared by its selected server-page plan or route-data dispatcher. */
  readonly buildIdentity: string;

  /**
   * Resolve the request against the captured route and guard program, then return a completed
   * semantic outcome or leave the request unclaimed before response commitment.
   *
   * @param request - The original Web request for this single server render.
   * @param context - The canonical selected mount and complete captured route-plan list.
   * @returns A terminal route outcome, a buffered document, or `undefined` when unclaimed.
   */
  renderRequest(
    request: Request,
    context: {
      /** Canonical selected application mount path. */
      readonly mountPath: string;
      /** Build identity shared by the selected captured entry. */
      readonly buildIdentity?: string;
      /** Same resolved deployment binding exposed by the application host. */
      readonly generatedAssets: ResolvedGeneratedAssets;
      /** Complete set of captured route plans used by the generated dispatcher. */
      readonly serverPages: readonly HostingServerPagePlan[];
      /** Complete separate set of request-served static plans when selected. */
      readonly staticServingPages?: readonly HostingStaticServingPagePlanV1[];
      /** Exact checked route-loader capability retained by the selected Host, when available. */
      readonly routeLoadPrograms?: readonly HostingRouteLoadProgramV1[];
      /** Actual server-side data-only entry captured by this Host, when selected. */
      readonly routeDataCapability?: HostingRouteDataEntryV1;
      /** Present only when the Host selected the exact route-data Accept representation. */
      readonly routeDataRequest?: RouteDataRequestV1;
    },
  ): Promise<ServerRequestOutcome | undefined>;
}

/** Load one verified captured server-entry artifact for repeated requests on a host. */
export type ServerEntryExecutor = (input: {
  /** Selected generated module reference and export. */
  readonly entry: HostingServerPagePlan["serverEntry"];
  /** Full private server-artifact map, verified and snapshotted by `createHost`. */
  readonly verifiedServerFiles: ReadonlyMap<string, Blob>;
}) => Promise<ServerRequestEntry>;

/** Complete document bytes returned by a request-time SSR entry before HTTP commitment. */
export interface BufferedServerDocument {
  /** Semantic outcome discriminant. */
  readonly kind: "document";
  /** Captured route identity represented by this document. */
  readonly routeId: string;
  /** Selected route view. Legacy outcomes without this field represent a page. */
  readonly view?: "page" | "not-found";
  /** Fully assembled document, including resume data and script when activation is `hydrate`. */
  readonly html: string;
  /** Optional status selected by the page-route transaction before response commitment. */
  readonly status?: number;
  /** Optional headers selected by the page-route transaction before response commitment. */
  readonly headers?: HeadersInit;
}

/** A progressive page whose genuine producer supplies its already constructed native response. */
export interface ProgressiveServerDocument {
  /** Page outcome, distinct from a terminal raw-response action. */
  readonly kind: "progressive-document";
  /** Captured route identity represented by the response. */
  readonly routeId: string;
  /** Selected route view. Legacy outcomes without this field represent a page. */
  readonly view?: "page" | "not-found";
  /** Actual response created by the progressive producer for this route plan. */
  readonly response: Response;
}

/** One ordinary graph containing the complete matched route-loader value population. */
export interface ServerRouteDataTransferV1 {
  /** Route-data transfer format version. */
  readonly version: 1;
  /** Ordinary loader values encoded with the existing resumable graph codec. */
  readonly graph: ResumeGraph;
}

/** Data-only route outcome produced without rendering a Page, layout, or document. */
export interface ServerRouteDataOutcomeV1 {
  /** Framework route-data response discriminant. */
  readonly kind: "route-data";
  /** Captured build whose checked program produced this transfer. */
  readonly buildIdentity: string;
  /** Captured route render identity selected for this request. */
  readonly renderIdentity: string;
  /** Exact selected route view. */
  readonly view: "page" | "not-found";
  /** Exact route matched by the captured manifest. */
  readonly routeId: string;
  /** Actual route match parameters. */
  readonly params: RouteParams;
  /** Search portion of the original request URL, including its leading question mark. */
  readonly querySearch: string;
  /** HTTP status for page data, a valid not-found view, or a loader error outcome. */
  readonly status: 200 | 404 | 500;
  /** Ordinary route-loader values and their producing route identities. */
  readonly transfer: ServerRouteDataTransferV1;
  /** Safe projection of the actual loader failure, with successful-prefix values retained. */
  readonly failure?: {
    readonly producingRouteId: string;
    readonly error: ServerErrorProjection;
  };
  /** Root-to-leaf route response headers applied by Hosting outside the body envelope. */
  readonly headers?: HeadersInit;
}

/** Closed result of the page-route transaction before host HTTP projection. */
export type ServerRequestOutcome =
  | BufferedServerDocument
  | ProgressiveServerDocument
  | ServerRouteDataOutcomeV1
  | {
      /** Response produced by the selected static-serving operation. */
      readonly kind: "static-response";
      readonly routeId: string;
      readonly view: "page";
      readonly response: Response;
    }
  | {
      /** A valid page-route redirect terminal outcome. */
      readonly kind: "redirect";
      /** Captured route identity represented by this outcome. */
      readonly routeId: string;
      /** Selected route view. Legacy outcomes without this field represent a page. */
      readonly view?: "page" | "not-found";
      /** Redirect status validated by the route contract. */
      readonly status: number;
      /** Redirect destination selected by the route transaction. */
      readonly location: string;
    }
  | {
      /** A safe not-found terminal outcome for a captured route view. */
      readonly kind: "not-found";
      /** Captured route identity represented by this outcome. */
      readonly routeId: string;
      /** Selected route view. Legacy outcomes without this field represent a page. */
      readonly view?: "page" | "not-found";
    }
  | {
      /** A safe failure terminal outcome for a captured route view. */
      readonly kind: "failure";
      /** Captured route identity represented by this outcome. */
      readonly routeId: string;
      /** Selected route view. Legacy outcomes without this field represent a page. */
      readonly view?: "page" | "not-found";
      /** Original server-side failure supplied by the route transaction. */
      readonly error: unknown;
      /** Header program selected for the failing route view. */
      readonly headers?: HeadersInit;
    }
  | {
      /** Terminal native response, permitted only for a request-time SSR projection. */
      readonly kind: "raw-response";
      /** Captured route identity represented by this outcome. */
      readonly routeId: string;
      /** Selected route view. Legacy outcomes without this field represent a page. */
      readonly view?: "page" | "not-found";
      /** Native response returned by the route transaction. */
      readonly response: Response;
    };

/** A mounted application host whose page renderer completes before returning a response. */
export interface AsyncServerApplicationHost {
  /** Frozen deployment binding passed to each actual server render. */
  readonly generatedAssets: ResolvedGeneratedAssets;

  /** Canonical application and managed asset namespace paths. */
  readonly mount: ApplicationHost["mount"];

  /**
   * Serve managed/public files first, then await a complete page or route-data outcome.
   *
   * @param request - Web request to resolve against the captured host.
   * @returns A promise for the complete response, or `undefined` when the host does not claim it.
   */
  handle(request: Request): Promise<Response | undefined>;
}

/**
 * Load and validate a completed production build directory, without its source tree.
 * Returns the saved hosting metadata and maps containing the verified bytes for
 * each inventory. Version 1 builds return the legacy managed-asset map; version 2
 * builds return separate managed-asset and public-file maps. Rejects missing,
 * modified, unsafe, or development builds before returning. The build directory
 * must be real; the build record and captured paths must not contain symbolic links.
 * If publication retires a capture while it is being read, retries only when the
 * published record changed, for at most three attempts. Unchanged corruption fails.
 */
export async function readBuild(buildDirectory: string): Promise<CapturedBuild> {
  return (await import("./read-build.ts")).readBuildDirectory(buildDirectory);
}

/**
 * Load a completed outer-V3 legacy or outer-V4 deployment capture without its source tree.
 *
 * This reader returns the validated control and its matching verified inventory. It does not
 * evaluate application entries. Static V3 captures keep generated HTML separate from managed,
 * authored-public, and private maps. It does not upgrade legacy captures or invent deployment
 * defaults. Workerd captures remain rejected; recognized non-Workerd profiles can still be
 * unavailable to `createTargetedHost`. If publication changes while bytes are read, the shared
 * reader retries only after observing that change, with at most three attempts.
 *
 * @param buildDirectory - Completed build directory containing `hesperia-build.json`.
 * @returns The correlated V3 legacy/static or V4 deployment capture for an in-process owner.
 * @throws {TypeError} If the record is not supported targeted data, selects Workerd, or has
 * invalid controls, deployment binding, capture directories, inventories, paths, or artifact
 * bytes. Record parsing, filesystem, and digest failures retain their original rejection.
 */
export async function readTargetedBuild(
  buildDirectory: string,
): Promise<
  | InProcessTargetedCapturedBuild
  | TargetedStaticCapturedBuildV1
  | InProcessTargetedDeploymentCapturedBuildV4
> {
  return (await import("./read-build.ts")).readTargetedBuildDirectory(buildDirectory);
}

/**
 * Load and validate a completed production SSR build without its source tree.
 *
 * This reader accepts only the outer version 2 and hosting version 3 record shape. It validates
 * the private server-artifact inventory and returns its bytes separately from browser and public
 * files; it does not execute a generated server entry.
 *
 * @param buildDirectory - Completed build directory containing `hesperia-build.json`.
 * @returns A captured build with separate managed, public, and private server maps.
 * @throws {TypeError} If the record, capture directories, inventories, paths, or digests are invalid.
 */
export async function readServerBuild(buildDirectory: string): Promise<CapturedServerBuild> {
  return (await import("./read-build.ts")).readServerBuildDirectory(buildDirectory);
}
