import { sameCapturedWire, sameRenderedTree } from "#hesperia-render-comparison";
import type { DataBindingBootstrap, DataBindingForRequestResult } from "hesperia";
import type { Route, RouteParams } from "hesperia/routing";
import {
  defaultTreeAdapter,
  html,
  parse,
  parseFragment,
  type DefaultTreeAdapterTypes,
} from "parse5";
import {
  prepareFilesystemResumeCapture,
  prepareServerStructuralOutput,
  completeServerStructuralOutput,
  projectServerMetadataHead,
  prepareOrdinaryResumeSources,
  prepareOrdinaryResumeCapture,
  canonicalProgressiveFrameText,
  createFilesystemProgressiveCapture,
  createRequestApiScope,
  createServerRenderSession,
  decodeResumeGraph,
  encodeResumeGraph,
  preflightOrdinaryServerResumeGraph,
  preflightRouteResumeCarrier,
  preflightStaticRouteResumeCapture,
  preflightStaticRouteResumeCarrier,
  PROGRESSIVE_DIGEST_ALGORITHM,
  progressiveFrameDigestInput,
  RenderFault,
  type ClosedClosureBindingsV1,
  type CompiledProjectPolicy,
  type FilesystemProgressiveCapture,
  type FilesystemProgressiveCaptureFrame,
  type ProgressiveCaptureTransactionV1,
  type NativeHttpRequestUseV1,
  type NativeModuleRuntimeV1,
  type StaticCacheAssociation,
  type StaticRouteResumeBindingV1,
  type ProgressiveBoundaryIdentityV1,
  type ProgressiveBoundaryTerminalFrameV1,
  type ProgressiveCompleteFrameV1,
  type ProgressiveErrorBoundarySelectionV1,
  type ProgressiveEncodingResultV1,
  type ProgressiveFrameV1,
  type ProgressiveInitialFrameV1,
  type ServerStructuralOutputProjection,
  type ProgressiveShellFrameV2,
  type ResolvedGeneratedAssets,
  type ResolvedProgressivePolicyV1,
  type Rendered,
  type ServerProgressiveBoundaryEvent,
  type ServerProgressiveErrorBoundaryState,
  type ServerProgressiveEvent,
  type ServerProgressiveShell,
  type ServerRenderSession,
  type ServerRenderSessionLifetime,
  type ServerResumeRecord,
  type UnsealedProducerCompletion,
  type PreparedOrdinaryResumeCapture,
} from "hesperia/runtime";
import {
  configuredStaticScopeFor,
  readClosedClosureBindingsV1,
  sameClosedClosureBindings,
  validateServerRouteLoadValue,
} from "hesperia/runtime";

import type {
  MatchedRouteLoadOutcomeV1,
  MatchedRouteLoadValueV1,
  MatchedRouteLoadProgramV1,
  MatchedStaticLoadProgramV1,
} from "./route-load-program.ts";
import type { ServerRouteDataTransferV1 } from "./index.ts";
import {
  executeMatchedRouteLoadProgram,
  executeMatchedStaticLoadProgram,
} from "./route-load-program.ts";

type StaticGenerationExecutionContextV1 = Parameters<
  Parameters<NativeModuleRuntimeV1["runServerExecution"]>[1]
>[0];
type StaticGenerationScopeV1 = ReturnType<NativeModuleRuntimeV1["staticCacheScopeFor"]>;
type StaticGenerationAssociationV1 = Exclude<
  Parameters<NativeModuleRuntimeV1["captureStaticCacheAssociation"]>[2],
  null
>;

/** Read-only context supplied to the configured requestless generation export. */
export interface DataBindingForGenerationContextV1 {
  readonly routeId: string;
  readonly params: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly inputs: Readonly<Record<string, unknown>>;
  /** Logical scope from the exact active provider-job child. */
  readonly scope: StaticGenerationScopeV1;
  /** Signal of the actual Host Owner that will own the generated document. */
  readonly signal: AbortSignal;
}

/** Exact accepted result of `dataBindingForGeneration`; null deliberately selects no Data root. */
export type DataBindingForGenerationResultV1 = null | {
  readonly data: DataBindingBootstrap;
  readonly staticCache: StaticGenerationAssociationV1;
};

/** Synchronous and asynchronous requestless generation supplier. */
export type DataBindingForGenerationV1 = (
  context: DataBindingForGenerationContextV1,
) => DataBindingForGenerationResultV1 | PromiseLike<DataBindingForGenerationResultV1>;

/** Internal requestless generation inputs for the exact configured same-entry child. */
export interface StaticGenerationDocumentBootstrapV1 {
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly executionContext: StaticGenerationExecutionContextV1;
  readonly routeId: string;
  /** Matched route parameters; absent optional segments have no key. */
  readonly params: Route.StaticLoadContext["params"];
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly dataBindingForGeneration?: DataBindingForGenerationV1;
}

/** Currentness check for one static route render, tied to its exact Host Owner. */
export interface StaticGenerationRenderContextV1 {
  readonly signal: AbortSignal;
  assertCurrent(): void;
}

type StaticProviderTerminalResponseV1 = {
  readonly kind: "terminal-response";
  readonly producingRouteId: string;
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly terminalResponse: NonNullable<
    UnsealedProducerCompletion["metadata"]["terminalResponse"]
  >;
  readonly body: Uint8Array;
};

/** Rendered output and author-declared tags from one current static generation. */
export type StaticProviderRenderResultV1 = (
  | { readonly kind: "document"; readonly html: string }
  | StaticProviderTerminalResponseV1
) & { readonly tags: readonly string[] };

/** Original Owner, loader, supplier and render settlement for one provider generation. */
export interface StaticProviderRenderSettlementV1 {
  readonly result: BufferedRouteWorkSettlement;
  readonly production: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
  readonly supplier:
    | BufferedRouteWorkSettlement
    | { readonly kind: "not-started" | "not-configured" };
  readonly composition: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
  readonly staticLoad: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
}

/** @internal One requestless provider render with its real Native child Owner and retirement. */
export interface StaticProviderRenderOperationV1 {
  readonly result: Promise<StaticProviderRenderResultV1>;
  readonly settled: Promise<StaticProviderRenderSettlementV1>;
  readonly retired: Promise<void>;
}

/** Composition values resolved only after the requestless generation Owner is bootstrapped. */
export interface StaticProviderRenderCompositionV1 {
  readonly staticLoadProgram: MatchedStaticLoadProgramV1;
  readonly render: (
    session: ServerRenderSession,
    context: StaticGenerationRenderContextV1,
    routeLoadValues: readonly MatchedRouteLoadValueV1[],
  ) => Rendered | PromiseLike<Rendered>;
}

interface StaticProviderRenderOptionsV1 {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly identity: string;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  readonly executionContext: object;
  readonly generation: StaticGenerationDocumentBootstrapV1;
  readonly canonicalMount: string;
  readonly loadComposition: (
    session: ServerRenderSession,
    context: StaticGenerationRenderContextV1,
  ) => PromiseLike<StaticProviderRenderCompositionV1>;
}

interface StaticProviderRenderStateV1 {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly cleanupFailures: unknown[];
  readonly cleanupOperations: Promise<void>[];
  readonly supplierConfigured: boolean;
  supplier?: Promise<unknown>;
  composition?: Promise<StaticProviderRenderCompositionV1>;
  staticLoad?: Promise<MatchedRouteLoadOutcomeV1>;
  production?: Promise<StaticProviderRenderResultV1>;
  session?: ServerRenderSession;
  disposed: boolean;
}

function staticGenerationTags(
  literalTags: readonly string[],
  dynamicTags: readonly string[],
  assertCurrent: () => void,
): readonly string[] {
  assertCurrent();

  if (!Array.isArray(literalTags) || !Array.isArray(dynamicTags))
    throw new TypeError("Static generation requires its checked literal and dynamic tags");

  const tags = new Set<string>();

  for (const value of [...literalTags, ...dynamicTags]) {
    if (typeof value !== "string" || value.length === 0)
      throw new TypeError("Static tags must be nonempty strings");

    tags.add(value);
  }

  assertCurrent();
  return Object.freeze([...tags]);
}

const nativeReflectApply = Reflect.apply;
const nativeEmptyArguments: [] = [];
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
const nativeHeadersForEach = Headers.prototype.forEach;
const nativeHeadersGetSetCookie = Headers.prototype.getSetCookie;
const nativeReadableStreamGetReader = ReadableStream.prototype.getReader;
const nativeReadableStreamReaderRead = ReadableStreamDefaultReader.prototype.read;
const nativeReadableStreamReaderCancel = ReadableStreamDefaultReader.prototype.cancel;
const nativeReadableStreamReaderReleaseLock = ReadableStreamDefaultReader.prototype.releaseLock;
const nativeReadableStreamCancel = ReadableStream.prototype.cancel;

const staticGenerationTerminalResponseBrand: unique symbol =
  Symbol() as typeof staticGenerationTerminalResponseBrand;
const staticGenerationTerminalResponseSources = new WeakMap<
  object,
  { readonly response: Response; readonly producingRouteId: string }
>();

/** @internal Mark the original Response returned by one matched StaticLoad action. */
export type StaticGenerationTerminalResponseSourceV1 = object & {
  readonly [staticGenerationTerminalResponseBrand]: never;
};

/** @internal Keep an original StaticLoad Response terminal distinct from a rendered tree. */
export function retainStaticGenerationTerminalResponse(
  response: Response,
  producingRouteId: string,
): StaticGenerationTerminalResponseSourceV1 {
  if (!(response instanceof Response) || typeof producingRouteId !== "string" || !producingRouteId)
    throw new TypeError("A terminal static loader result requires its original Response and route");

  const source = Object.freeze(Object.create(null)) as StaticGenerationTerminalResponseSourceV1;

  staticGenerationTerminalResponseSources.set(
    source,
    Object.freeze({ response, producingRouteId }),
  );

  return source;
}

function isStaticGenerationTerminalResponseSource(
  value: unknown,
): value is StaticGenerationTerminalResponseSourceV1 {
  return (
    typeof value === "object" &&
    value !== null &&
    staticGenerationTerminalResponseSources.has(value)
  );
}

async function readStaticGenerationTerminalResponse(
  source: StaticGenerationTerminalResponseSourceV1,
  signal: AbortSignal,
  assertCurrent: () => void,
  cancelReader: (reader: ReadableStreamDefaultReader<Uint8Array>, reason: unknown) => Promise<void>,
  cancelResponseBody: (response: Response, reason: unknown) => Promise<void>,
  cleanupFailures: unknown[],
  onReader: (reader: ReadableStreamDefaultReader<Uint8Array> | undefined) => void,
): Promise<StaticProviderTerminalResponseV1> {
  const retained = staticGenerationTerminalResponseSources.get(source);

  if (!retained)
    throw new TypeError("A static terminal response requires its exact loader-produced source");

  let readerAcquired = false;

  try {
    return await readStaticGenerationTerminalResponseBody(
      source,
      signal,
      assertCurrent,
      cancelReader,
      cleanupFailures,
      (reader) => {
        if (reader) readerAcquired = true;
        onReader(reader);
      },
    );
  } catch (reason) {
    if (!readerAcquired)
      await observeBufferedRouteWork(cancelResponseBody(retained.response, reason));

    throw reason;
  }
}

async function readStaticGenerationTerminalResponseBody(
  source: StaticGenerationTerminalResponseSourceV1,
  signal: AbortSignal,
  assertCurrent: () => void,
  cancelReader: (reader: ReadableStreamDefaultReader<Uint8Array>, reason: unknown) => Promise<void>,
  cleanupFailures: unknown[],
  onReader: (reader: ReadableStreamDefaultReader<Uint8Array> | undefined) => void,
): Promise<StaticProviderTerminalResponseV1> {
  const retained = staticGenerationTerminalResponseSources.get(source);

  if (!retained)
    throw new TypeError("A static terminal response requires its exact loader-produced source");

  if (
    !nativeResponseStatusGetter ||
    !nativeResponseStatusTextGetter ||
    !nativeResponseHeadersGetter ||
    !nativeResponseBodyGetter
  )
    throw new TypeError("Native Response metadata access is unavailable");

  const status = nativeReflectApply(nativeResponseStatusGetter, retained.response, []) as number;
  const statusText = nativeReflectApply(
    nativeResponseStatusTextGetter,
    retained.response,
    [],
  ) as string;
  const headers = nativeReflectApply(nativeResponseHeadersGetter, retained.response, []) as Headers;
  const body = nativeReflectApply(
    nativeResponseBodyGetter,
    retained.response,
    [],
  ) as ReadableStream<Uint8Array> | null;
  const headerEntries: Array<readonly [string, string]> = [];
  const setCookies =
    typeof nativeHeadersGetSetCookie === "function"
      ? (nativeReflectApply(nativeHeadersGetSetCookie, headers, []) as string[])
      : undefined;
  let hasSetCookie = false;
  let addedSetCookies = false;

  nativeReflectApply(nativeHeadersForEach, headers, [
    (value: string, name: string) => {
      if (name.toLowerCase() === "set-cookie") {
        hasSetCookie = true;

        if (!addedSetCookies && Array.isArray(setCookies)) {
          for (const cookie of setCookies)
            if (typeof cookie === "string")
              headerEntries.push(Object.freeze([name, cookie] as const));

          addedSetCookies = true;
        }

        return;
      }

      headerEntries.push(Object.freeze([name, value] as const));
    },
  ]);

  if (
    (hasSetCookie &&
      (setCookies === undefined ||
        !Array.isArray(setCookies) ||
        setCookies.some((value) => typeof value !== "string") ||
        setCookies.length === 0)) ||
    (!hasSetCookie && Array.isArray(setCookies) && setCookies.length > 0)
  ) {
    throw new TypeError(
      "The native Headers implementation cannot preserve terminal Set-Cookie values exactly",
    );
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let originalFailure: { readonly reason: unknown } | undefined;

  try {
    signal.throwIfAborted();
    assertCurrent();

    if (body !== null) {
      if (!nativeReadableStreamGetReader || !nativeReadableStreamReaderRead)
        throw new TypeError("The native static response reader is unavailable");

      reader = nativeReflectApply(
        nativeReadableStreamGetReader,
        body,
        [],
      ) as ReadableStreamDefaultReader<Uint8Array>;
      onReader(reader);

      for (;;) {
        signal.throwIfAborted();
        assertCurrent();
        const readOriginal: Promise<ReadableStreamReadResult<Uint8Array>> = nativeReflectApply(
          nativeReadableStreamReaderRead,
          reader,
          [],
        ) as Promise<ReadableStreamReadResult<Uint8Array>>;
        const part = await readOriginal;

        signal.throwIfAborted();
        assertCurrent();

        if (part.done) break;

        if (
          !(part.value instanceof Uint8Array) ||
          !Number.isSafeInteger(total + part.value.byteLength)
        )
          throw new TypeError("A static terminal response body contains invalid bytes");

        const chunk = part.value.slice();

        chunks.push(chunk);
        total += chunk.byteLength;
      }
    }
  } catch (reason) {
    originalFailure = { reason };

    if (reader) {
      await observeBufferedRouteWork(cancelReader(reader, reason));
    }
  } finally {
    if (reader && nativeReadableStreamReaderReleaseLock) {
      try {
        nativeReflectApply(nativeReadableStreamReaderReleaseLock, reader, []);
      } catch (reason) {
        cleanupFailures.push(reason);
      }
    }

    onReader(undefined);
  }

  if (originalFailure) throw originalFailure.reason;

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return Object.freeze({
    kind: "terminal-response",
    producingRouteId: retained.producingRouteId,
    status,
    headers: Object.freeze(headerEntries),
    terminalResponse: Object.freeze({
      statusText,
      body: body === null ? ("null" as const) : ("present" as const),
    }),
    body: bytes,
  });
}

/** Internal buffered producer; the caller supplies the already selected compiled route. */
export interface BufferedServerRenderOptions {
  /** Unique response namespace, separate from the compiler's stable source identity. */
  readonly identity: string;
  /** Explicit document or body-fragment context, without selecting a project rendering mode. */
  readonly format: "document" | "fragment";
  /** Produce output within this request's session, without constructing browser DOM. */
  readonly render: (session: ServerRenderSession) => Rendered | PromiseLike<Rendered>;
  /** Cancelling the request disposes its session even while the producer is pending. */
  readonly signal?: AbortSignal;
  /** Compiled project policy installed before request scope or authored rendering. */
  readonly projectPolicy?: CompiledProjectPolicy;
  /** Resolved finite bound for complete-delivery server boundaries, when admitted. */
  readonly maxBoundaryCount?: number;
  /** Request descriptor installed on the same session before API scope or authored rendering. */
  readonly dataBinding?: DataBindingBootstrap;
}

/** Complete buffered bytes; document assembly and resume-module delivery remain caller-owned. */
export interface BufferedServerRender {
  /** Response namespace carried by the encoded capture and native addresses. */
  readonly identity: string;
  /** Authored output only, without an invented document wrapper or inserted script. */
  readonly html: string;
  /** Inert encoded capture; the generated consumer must validate it before claiming DOM. */
  readonly resumeCarrier: string;
}

type FilesystemResumeCapture = ReturnType<typeof prepareFilesystemResumeCapture>;
type FilesystemResumeComposition = Parameters<typeof prepareFilesystemResumeCapture>[1];
type FilesystemResumeCarrier = FilesystemResumeCapture["carrier"];
type SourcePopulationCheck = { readonly recheck: () => void };
type PrepareSourcePopulationCheck = () => SourcePopulationCheck;
type PreparedCapturePublication = ReturnType<
  NonNullable<ProgressiveCaptureTransactionV1["preparePublication"]>
>;

interface PendingRouteCarrier {
  readonly resumeCarrier: string;
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly capture: FilesystemResumeCapture;
  readonly sourcePopulationCheck?: SourcePopulationCheck;
}
type RenderOutcome<Output> = { readonly output: Output } | { readonly error: unknown };
type RouteLoadProduction = ReturnType<NativeHttpRequestUseV1["beginRouteLoadProduction"]>;
type ActualRequestExecutionContext = Parameters<
  NativeModuleRuntimeV1["captureRequestStaticCacheAssociation"]
>[0];

/** Explicit wrapper branch of the shared Hesperia request supplier result. */
export type DataBindingForRequestAssociationV1 = Extract<
  DataBindingForRequestResult,
  { readonly data: DataBindingBootstrap }
>;

/** Dynamic request callers may keep the legacy binding result; static serving requires the wrapper. */
export type DataBindingForRequestValueV1 = DataBindingForRequestResult;

interface RequestDataBindingSnapshotV1 {
  readonly data: DataBindingBootstrap;
  readonly staticCache?: StaticCacheAssociation;
}

function requestOwnDataRecord(
  value: unknown,
  label: string,
  expectedKeys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a plain data record");

  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length !== expectedKeys.length ||
    keys.some((key) => typeof key !== "string" || !expectedKeys.includes(key))
  )
    throw new TypeError(label + " has an invalid shape");

  const snapshot: Record<string, unknown> = Object.create(null);

  for (const key of expectedKeys) {
    const descriptor = descriptors[key];

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(label + " must contain own enumerable data fields");

    snapshot[key] = descriptor.value;
  }

  return Object.freeze(snapshot);
}

function snapshotRequestStaticCacheAssociation(value: unknown): StaticCacheAssociation {
  const association = requestOwnDataRecord(value, "The request static-cache association", [
    "application",
    "security",
    "scope",
  ]);
  const application = association.application;

  if (
    application === null ||
    (typeof application !== "object" && typeof application !== "function")
  )
    throw new TypeError("The request static-cache association has no Data application identity");

  const securityRecord = association.security;
  const securityKind =
    securityRecord !== null && typeof securityRecord === "object"
      ? Object.getOwnPropertyDescriptor(securityRecord, "kind")
      : undefined;

  if (!securityKind || !("value" in securityKind))
    throw new TypeError("The request static-cache association has no Data security identity");

  let security: StaticCacheAssociation["security"];

  if (securityKind.value === "none") {
    const none = requestOwnDataRecord(securityRecord, "The request Data security identity", [
      "kind",
    ]);

    if (none.kind !== "none")
      throw new TypeError("The request Data security identity is malformed");

    security = Object.freeze({ kind: "none" });
  } else if (securityKind.value === "partition") {
    const partitioned = requestOwnDataRecord(securityRecord, "The request Data security identity", [
      "kind",
      "partition",
    ]);
    const partition = partitioned.partition;

    if (partition === null || (typeof partition !== "object" && typeof partition !== "function"))
      throw new TypeError("The request Data security partition is malformed");

    security = Object.freeze({
      kind: "partition",
      partition: partition as Extract<
        StaticCacheAssociation["security"],
        { readonly kind: "partition" }
      >["partition"],
    });
  } else {
    throw new TypeError("The request Data security identity has an unsupported kind");
  }

  const scopeRecord = requestOwnDataRecord(association.scope, "The request static-cache scope", [
    "applicationId",
    "publicationId",
    "partitionId",
  ]);
  const applicationId = scopeRecord.applicationId;
  const publicationId = scopeRecord.publicationId;
  const partitionId = scopeRecord.partitionId;

  if (
    typeof applicationId !== "string" ||
    applicationId.length === 0 ||
    typeof publicationId !== "string" ||
    publicationId.length === 0 ||
    typeof partitionId !== "string" ||
    partitionId.length === 0
  )
    throw new TypeError("The request static-cache scope contains an empty identifier");

  const scope = Object.freeze({ applicationId, publicationId, partitionId });

  return Object.freeze({
    application: application as StaticCacheAssociation["application"],
    security,
    scope,
  });
}

function snapshotRequestDataBinding(value: unknown): RequestDataBindingSnapshotV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return Object.freeze({ data: value as DataBindingBootstrap });

  const keys = Reflect.ownKeys(value);

  if (!keys.includes("data") && !keys.includes("staticCache"))
    return Object.freeze({ data: value as DataBindingBootstrap });

  const wrapper = requestOwnDataRecord(value, "The request Data binding wrapper", [
    "data",
    "staticCache",
  ]);

  if (
    wrapper.data === undefined ||
    wrapper.data === null ||
    (typeof wrapper.data !== "object" && typeof wrapper.data !== "function")
  )
    throw new TypeError("The request Data binding wrapper has no Data bootstrap");

  return Object.freeze({
    data: wrapper.data as DataBindingBootstrap,
    staticCache: snapshotRequestStaticCacheAssociation(wrapper.staticCache),
  });
}

interface StaticGenerationBindingSnapshotV1 {
  readonly data: DataBindingBootstrap | undefined;
  readonly staticCache: StaticCacheAssociation | null;
}

function snapshotStaticGenerationBinding(value: unknown): StaticGenerationBindingSnapshotV1 {
  if (value === null) return Object.freeze({ data: undefined, staticCache: null });

  const wrapper = requestOwnDataRecord(value, "The generation Data binding wrapper", [
    "data",
    "staticCache",
  ]);

  if (
    wrapper.data === undefined ||
    wrapper.data === null ||
    (typeof wrapper.data !== "object" && typeof wrapper.data !== "function")
  )
    throw new TypeError("The generation Data binding wrapper has no Data bootstrap");

  return Object.freeze({
    data: wrapper.data as DataBindingBootstrap,
    staticCache: snapshotRequestStaticCacheAssociation(wrapper.staticCache),
  });
}

interface FilesystemCompositionFailure {
  readonly kind: "failure";
  readonly error: unknown;
}

interface BufferedRouteProduction {
  readonly kind?: never;
  readonly output: Rendered;
  readonly composition: FilesystemResumeComposition;
  readonly prepareSourcePopulationCheck?: PrepareSourcePopulationCheck;
  readonly status?: 404 | 500;
}

/** Keep terminal route Responses distinct from the progressive page Response. */
interface RouteResponseResult {
  readonly kind: "route-response";
  readonly response: Response;
  readonly loadProduction: RouteLoadProduction;
}

type BufferedRouteRenderResult =
  | BufferedRouteProduction
  | RouteResponseResult
  | FilesystemCompositionFailure;

function isFilesystemCompositionFailure(value: unknown): value is FilesystemCompositionFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return false;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== 2 || keys.some((key) => key !== "kind" && key !== "error")) return false;

  const kind = Object.getOwnPropertyDescriptor(value, "kind");
  const error = Object.getOwnPropertyDescriptor(value, "error");

  return Boolean(
    kind &&
    "value" in kind &&
    kind.enumerable &&
    kind.value === "failure" &&
    error &&
    "value" in error &&
    error.enumerable,
  );
}

function isRouteResponseResult(value: unknown): value is RouteResponseResult {
  if (value instanceof Response || typeof value !== "object" || value === null) return false;

  return (
    "kind" in value &&
    value.kind === "route-response" &&
    "response" in value &&
    value.response instanceof Response &&
    "loadProduction" in value
  );
}

interface BufferedRouteDocumentOptions {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly identity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  /** Exact closure pair admitted by the fixed native entry bridge. */
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly routeRequest: {
    readonly href: string;
    readonly mountPath: string;
    readonly routeId: string;
    readonly params: RouteParams;
    readonly querySearch: string;
  };
  readonly signal?: AbortSignal;
  readonly projectPolicy?: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  readonly dataBinding?: DataBindingBootstrap;
  /** @internal Opaque request context issued by the exact native request reservation. */
  readonly requestExecutionContext?: object;
  /** @internal Opaque execution context issued by the exact native execution child. */
  readonly executionContext?: object;
  readonly resumeAsset: string;
  readonly mountPath: string;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly render: (
    session: ServerRenderSession,
  ) => BufferedRouteRenderResult | PromiseLike<BufferedRouteRenderResult>;
}

/** @internal Actual child work; retirement must not depend on the enclosing request lifetime. */
export type RequestPreflightOperation = ReturnType<
  Parameters<NativeModuleRuntimeV1["runServerExecution"]>[1]
>;

/** @internal Start a real configured dependency when needed; absence grants no authority. */
export type RequestPreflight = () => RequestPreflightOperation | undefined;

interface ObservedRequestPreflight {
  readonly operation: RequestPreflightOperation;
  readonly resultOriginal: RequestPreflightOperation["result"];
  readonly resultObservation: Promise<BufferedRouteWorkSettlement>;
  readonly settledObservation: Promise<BufferedRouteWorkSettlement>;
  readonly retiredObservation: Promise<BufferedRouteWorkSettlement>;
}

/** Inputs for one progressive document under its selected native request and route policy. */
export interface ProgressiveRequestDocumentOptions {
  /** The one-use lifetime pre-acquired for this exact native request. */
  readonly lifetime: ServerRenderSessionLifetime;
  /** @internal Opaque context issued by the exact native request session runner. */
  readonly requestExecutionContext: object;
  /** The original request whose native body and cancellation are retained by its request use. */
  readonly request: Request;
  /** Unique response identity shared by the session, route graph and progressive frames. */
  readonly identity: string;
  /** Selected build identity emitted by the verified route plan. */
  readonly buildIdentity: string;
  /** Selected render identity emitted by the verified route plan. */
  readonly renderIdentity: string;
  /** Exact closure pair admitted by the fixed native entry bridge. */
  readonly closureBindings: ClosedClosureBindingsV1;
  /** Exact immutable policy captured for the selected progressive route plan. */
  readonly progressivePolicy: ResolvedProgressivePolicyV1;
  /** Compiled project policy installed before request scope and authored rendering. */
  readonly projectPolicy: CompiledProjectPolicy;
  /** Actual request-use authority claimed for this generated entry and request. */
  readonly nativeRequestUse: NativeHttpRequestUseV1;
  /** Exact route request reused by rendering and the shell frame. */
  readonly routeRequest: {
    readonly href: string;
    readonly mountPath: string;
    readonly routeId: string;
    readonly params: RouteParams;
    readonly querySearch: string;
  };
  /** @internal Fixed first-party work, invoked before the author data supplier. */
  readonly preflight?: RequestPreflight;
  /** Resolve request-bound data before the route composition starts. */
  readonly dataBindingForRequest?: (
    request: Request,
  ) => DataBindingForRequestValueV1 | PromiseLike<DataBindingForRequestValueV1>;
  /** Canonical managed path for this route's selected resume module. */
  readonly resumeAsset: string;
  /** Canonical mount that owns the generated module URL. */
  readonly mountPath: string;
  /** Same immutable generated-asset deployment selected by the application host. */
  readonly generatedAssets: ResolvedGeneratedAssets;
  /** Exact selected route response headers copied before composition loading begins. */
  readonly headers: Headers;
  /** Produce the actual route output and its one loaded filesystem composition. */
  readonly render: (
    session: ServerRenderSession,
  ) => BufferedRouteRenderResult | PromiseLike<BufferedRouteRenderResult>;
}

/** Progressive response construction, semantic settlement and native/session retirement. */
export interface ProgressiveRequestDocumentOperation {
  /** Actual native response, route response, terminal route failure, or prompt construction failure. */
  readonly result: Promise<Response | RouteResponseResult | FilesystemCompositionFailure>;
  /** Original supplier, render and progressive source settlement, without body or owner retirement. */
  readonly settled: Promise<void>;
  /** Original render, progressive session and native request-use retirement. */
  readonly retired: Promise<void>;
}

interface ProgressiveRouteProductionState {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly cleanupFailures: unknown[];
  production?: Promise<BufferedRouteRenderResult>;
  progressiveSettled?: Promise<void>;
  lateEncodingSettled?: Promise<void>;
  sessionRetirement?: Promise<void>;
}

class ProgressiveOutputSizeLimit extends Error {
  constructor() {
    super("Progressive output exceeded its resolved finite byte limit");
    this.name = "ProgressiveOutputSizeLimit";
  }
}

class ProgressiveBoundaryWireOverflow extends Error {
  constructor() {
    super("Progressive boundary wire exceeded its resolved finite byte limit");
    this.name = "ProgressiveBoundaryWireOverflow";
  }
}

interface ResumeDeploymentBinding {
  readonly version: 2;
  readonly mountPath: string;
  readonly generatedAssets: ResolvedGeneratedAssets;
  readonly closureBindings: ClosedClosureBindingsV1;
}

interface BufferedRouteDocument {
  readonly html: string;
  readonly status?: 404 | 500;
}

type BufferedRouteDocumentResult =
  | BufferedRouteDocument
  | RouteResponseResult
  | FilesystemCompositionFailure;

/** Settlement of one actual buffered operation, retaining its original failure identity. */
export type BufferedRouteWorkSettlement =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

/** The response path and original render promise have both settled. */
export interface BufferedRouteDocumentSettlement {
  /** Includes capture, assembly and the existing synchronous session cleanup. */
  readonly result: BufferedRouteWorkSettlement;
  /** The original render promise, which can outlive an aborted response. */
  readonly production: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
}

/** Internal producer handle; it does not prove detached or native work is quiescent. */
export interface BufferedRouteDocumentOperation {
  /** Completed document, private route-response terminal, or prompt request/capture/cleanup failure. */
  readonly result: Promise<BufferedRouteDocumentResult>;
  /** Original render settlement and response cleanup, including a late render failure. */
  readonly settled: Promise<BufferedRouteDocumentSettlement>;
  /** Original render and genuine runtime-owner retirement; independent module work remains separate. */
  readonly retired: Promise<void>;
}

/** Complete generated HTML or the exact buffered terminal response for one static page. */
export type BufferedStaticDocumentV1 =
  | { readonly kind?: never; readonly html: string; readonly tags: readonly string[] }
  | (StaticProviderTerminalResponseV1 & { readonly tags: readonly string[] });

/** Genuine result and original settlement/retirement for one static document operation. */
export interface BufferedStaticDocumentOperation {
  readonly result: Promise<BufferedStaticDocumentV1>;
  readonly settled: Promise<BufferedStaticDocumentSettlement>;
  readonly retired: Promise<void>;
}

/** Original generation supplier and document settlement for one requestless static operation. */
export interface BufferedStaticDocumentSettlement extends BufferedRouteDocumentSettlement {
  readonly supplier:
    | BufferedRouteWorkSettlement
    | { readonly kind: "not-started" | "not-configured" };
}

interface BufferedStaticRenderOutput {
  readonly production: BufferedRouteProduction | StaticGenerationTerminalResponseSourceV1;
  readonly literalTags: readonly string[];
  readonly dynamicTags: readonly string[];
}

interface BufferedStaticDocumentOptions {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly identity: string;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  /** The exact requestless execution context issued by this module parent. */
  readonly executionContext: object;
  /** @internal Only configured same-entry provider renders use a requestless supplier. */
  readonly staticGeneration?: StaticGenerationDocumentBootstrapV1;
  readonly staticResume?: {
    readonly binding: StaticRouteResumeBindingV1;
    readonly buildIdentity: string;
    readonly renderIdentity: string;
    readonly request: BufferedRouteDocumentOptions["routeRequest"];
    readonly closureBindings: ClosedClosureBindingsV1;
    readonly resumeAsset: string;
    readonly generatedAssets: ResolvedGeneratedAssets;
  };
  readonly render: (
    session: ServerRenderSession,
    context?: StaticGenerationRenderContextV1,
  ) => BufferedStaticRenderOutput | PromiseLike<BufferedStaticRenderOutput>;
}

interface BufferedStaticProductionState {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly cleanupFailures: unknown[];
  readonly cleanupOperations: Promise<void>[];
  readonly supplierConfigured?: boolean;
  supplier?: Promise<unknown>;
  production?: Promise<{
    readonly production: BufferedRouteProduction | StaticProviderTerminalResponseV1;
    readonly literalTags: readonly string[];
    readonly dynamicTags: readonly string[];
  }>;
  publishedOutcome?: BufferedRouteDocument;
}

interface BufferedRequestDocumentOptions extends Omit<
  BufferedRouteDocumentOptions,
  "signal" | "dataBinding"
> {
  readonly requestExecutionContext: object;
  readonly request: Request;
  readonly preflight?: RequestPreflight;
  readonly dataBindingForRequest?: (
    request: Request,
  ) => DataBindingForRequestValueV1 | PromiseLike<DataBindingForRequestValueV1>;
}

/** Original supplier and render settlement, independent of the prompt response result. */
export interface BufferedRequestDocumentSettlement {
  /** Prompt response result, including cancellation before the supplier completes. */
  readonly result: BufferedRouteWorkSettlement;
  /** Actual original supplier outcome, distinct from the response abort. */
  readonly supplier:
    | BufferedRouteWorkSettlement
    | { readonly kind: "not-started" | "not-configured" };
  /** Underlying render and synchronous cleanup, or proof that no session was started. */
  readonly document: BufferedRouteDocumentSettlement | { readonly kind: "not-started" };
}

/** Internal request work; detached module work still requires its actual owner to join it. */
export interface BufferedRequestDocumentOperation {
  /** Completed assembled document, private route-response terminal, or prompt request failure. */
  readonly result: Promise<BufferedRouteDocumentResult>;
  /** Joins the actual supplier and original rendering, without certifying native finalizers. */
  readonly settled: Promise<BufferedRequestDocumentSettlement>;
  /** Original supplier/render contracts and actual runtime retirement, without a module-lifetime claim. */
  readonly retired: Promise<void>;
}

/** @internal Original static response whose body transfers to the native HTTP request owner. */
export interface StaticServingResponseResult {
  /** Dedicated terminal for a matched static request, independent of route-loader production. */
  readonly kind: "static-response";
  /** Original native response; this operation does not clone or buffer its body. */
  readonly response: Response;
}

/** Actual adapter response plus the original provider read and retirement channels. */
export interface StaticServingResponseOperationV1 {
  readonly result: Promise<Response>;
  readonly settled: Promise<unknown>;
  readonly retired: Promise<void>;
}

/** @internal Inputs for serving in the actual request frame after Owner and Data binding. */
export interface StaticServingRequestOptions {
  /** Actual request session lifetime supplied by its native module parent. */
  readonly lifetime: ServerRenderSessionLifetime;
  /** Identity of this request session. */
  readonly identity: string;
  /** Original request, including its cancellation signal. */
  readonly request: Request;
  /** Opaque context from the native request reservation. */
  readonly requestExecutionContext: object;
  /** Exact Runtime frame for the claimed request and entry custody. */
  readonly actualExecutionContext: ActualRequestExecutionContext;
  /** Runtime that retains the association on this request's native record. */
  readonly nativeRuntime: NativeModuleRuntimeV1;
  /** Exact claimed native HTTP use retaining this request's response production and body work. */
  readonly nativeRequestUse: NativeHttpRequestUseV1;
  /** Compiled policy selected by the actual entry. */
  readonly projectPolicy: CompiledProjectPolicy;
  /** Existing finite request-session boundary limit. */
  readonly maxBoundaryCount: number;
  /** Actual configured supplier, invoked before the session is created. */
  readonly dataBindingForRequest?: (
    request: Request,
  ) => DataBindingForRequestValueV1 | PromiseLike<DataBindingForRequestValueV1>;
  /**
   * Fixed Hosting selector/authority/cache operation, invoked with the ready request Owner.
   * It returns the exact provider Response even when cancellation occurs during its fetch;
   * this operation checks cancellation after the native producer has retained that Response.
   */
  readonly serve: (
    session: ServerRenderSession,
    assertCurrent: () => void,
  ) => StaticServingResponseOperationV1;
}

/** @internal Original supplier and static-serving work, separately from response body retirement. */
export interface StaticServingRequestOperation {
  /** Prompt response or cancellation; original asynchronous work remains observed. */
  readonly result: Promise<StaticServingResponseResult>;
  /** Joins the actual supplier and serving invocation, preserving their original failure causes. */
  readonly settled: Promise<{
    /** Prompt response or cancellation outcome. */
    readonly result: BufferedRouteWorkSettlement;
    /** Original supplier outcome, including whether it was configured or invoked. */
    readonly supplier:
      | BufferedRouteWorkSettlement
      | { readonly kind: "not-started" | "not-configured" };
    /** Original static serving outcome, independent of prompt cancellation. */
    readonly serving: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
    /** Provider authority, R2 reads and native response assembly, independently of the host body owner. */
    readonly providerServing: BufferedRouteWorkSettlement | { readonly kind: "not-started" };
  }>;
  /** Joins original work, cancellation of an unhanded response, and actual session retirement. */
  readonly retired: Promise<void>;
}

interface BufferedRouteProductionState {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly cleanupFailures: unknown[];
  publishedOutcome?: BufferedRouteDocument;
  production?: Promise<BufferedRouteRenderResult>;
}

type HtmlNode =
  | {
      readonly type: "element";
      readonly tag: string;
      readonly namespace: string;
      readonly attributes: readonly (readonly [string, string])[];
      readonly children: HtmlNode[];
      readonly templateContent?: HtmlNode[];
    }
  | { readonly type: "text" | "comment"; value: string };

interface SerializedOutput {
  readonly html: string;
  readonly nodes: HtmlNode[];
  readonly nativeLayout?: ServerStructuralOutputProjection;
}

interface ElementContext {
  readonly tag: string;
  readonly namespace: string;
}

/** Finite bounds resolved for one progressive native region. */
export interface ProgressiveNativeOutputLimits {
  readonly maxRegionNodes: number;
  readonly maxRegionTextBytes: number;
  readonly maxQueuedBytes: number;
}

interface ProgressiveFrameChain {
  sequence: number;
  previousDigest: string;
}

interface ProgressiveWireRegion {
  readonly key: string;
  readonly html: string;
}

const htmlNamespace = html.NS.HTML;
const documentDoctype = "<!doctype html>\n";
const voidElements = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const rawTextElements = new Set([
  "script",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
]);

/**
 * Render and capture one buffered candidate, returning only after its HTML and
 * transfer carrier survive parsing without losing their native addresses.
 * Rejection never returns partial output. The session is disposed on success,
 * producer/capture failure, or cancellation; pending producer settlement cannot
 * publish a second result. This function neither serves HTTP nor starts a browser.
 */
export async function renderBufferedServer(
  options: BufferedServerRenderOptions,
): Promise<BufferedServerRender> {
  const { identity, format, render, signal } = options;

  if (format !== "document" && format !== "fragment")
    return outputFault("An explicit document or fragment format is required");

  signal?.throwIfAborted();

  const session = createServerRenderSession(identity, {
    projectPolicy: options.projectPolicy,
    maxBoundaryCount: options.maxBoundaryCount,
    dataBinding: options.dataBinding,
  });
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort!(signal!.reason);
  let outcome: RenderOutcome<BufferedServerRender>;
  let pendingCapture: PreparedOrdinaryResumeCapture | undefined;
  let sources: { recheck(): void; discard(): void } | undefined;

  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    installRequestApiScope(session);

    const production = Promise.resolve().then(async () => {
      signal?.throwIfAborted();
      session.owner.assertActive();
      const rendered = await render(session);

      await session.settleBoundaries();
      signal?.throwIfAborted();
      session.owner.assertActive();
      const preparedSources = await prepareOrdinaryResumeSources(session);

      signal?.throwIfAborted();
      session.owner.assertActive();
      preparedSources.recheck();
      return { rendered, sources: preparedSources };
    });
    const result = await Promise.race([production, aborted]);

    sources = result.sources;
    const { rendered } = result;

    signal?.throwIfAborted();
    session.owner.assertActive();
    sources.recheck();
    projectServerMetadataHead(session, rendered, sources);
    sources.recheck();
    // Discovery leaves physical ranges unissued. Capture and delivery share this settled layout.
    const layout = prepareServerStructuralOutput(rendered);

    signal?.throwIfAborted();
    session.owner.assertActive();
    sources.recheck();
    pendingCapture = await prepareOrdinaryResumeCapture(session, sources);
    signal?.throwIfAborted();
    session.owner.assertActive();
    const output = serializeOutput(rendered, session.identity, undefined, layout);

    assertParsedOutput(output, format);
    const resumeCarrier = captureCarrier(session, pendingCapture.snapshot);

    sources.recheck();
    pendingCapture.recheck();
    signal?.throwIfAborted();
    session.owner.assertActive();
    pendingCapture.commit();

    outcome = {
      output: Object.freeze({ identity: session.identity, html: output.html, resumeCarrier }),
    };
  } catch (error) {
    outcome = { error };
  }

  signal?.removeEventListener("abort", onAbort);

  const cleanupFailures: unknown[] = [];
  const retainCleanupFailure = (error: unknown): void => {
    if (!cleanupFailures.some((previous) => Object.is(previous, error)))
      cleanupFailures.push(error);
  };

  if (pendingCapture) {
    try {
      pendingCapture.discard();
    } catch (error) {
      retainCleanupFailure(error);
    }
  }

  if (sources) {
    try {
      sources.discard();
    } catch (error) {
      retainCleanupFailure(error);
    }
  }

  try {
    await session.dispose("error" in outcome ? outcome.error : undefined);
  } catch (error) {
    retainCleanupFailure(error);
  }

  if (pendingCapture?.retired) {
    try {
      await pendingCapture.retired;
    } catch (error) {
      retainCleanupFailure(error);
    }
  }

  if ("error" in outcome) {
    const primaryError = outcome.error;
    const independentCleanup = cleanupFailures.filter((error) => !Object.is(error, primaryError));

    if (independentCleanup.length)
      throw new AggregateError(
        [primaryError, ...independentCleanup],
        "Server rendering and cleanup failed",
        { cause: primaryError },
      );

    throw primaryError;
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, "Server rendering cleanup failed", {
      cause: cleanupFailures[0],
    });

  return outcome.output;
}

async function digestProgressiveBytes(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));

  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Digest the native tree the browser creates from one progressive template region.
 * This uses the same fragment, element, attribute, text and comment tuples as Runtime's
 * progressive protocol, without hashing the source HTML spelling.
 * @returns A promise for the lowercase SHA-256 digest of the bounded native tree.
 */
export function digestProgressiveNativeOutput(
  htmlFragment: string,
  limits: ProgressiveNativeOutputLimits,
): Promise<string> {
  return digestProgressiveNativeOutputWithLimit(htmlFragment, limits, () =>
    outputFault("A progressive native output exceeded its resolved finite bounds"),
  );
}

async function digestProgressiveNativeOutputWithLimit(
  htmlFragment: string,
  limits: ProgressiveNativeOutputLimits,
  boundedFault: () => never,
): Promise<string> {
  type TemplateContentFragment = {
    readonly nodeName: "#document-fragment";
    readonly childNodes: readonly DefaultTreeAdapterTypes.ChildNode[];
  };

  if (
    !Number.isSafeInteger(limits.maxRegionNodes) ||
    limits.maxRegionNodes < 1 ||
    !Number.isSafeInteger(limits.maxRegionTextBytes) ||
    limits.maxRegionTextBytes < 1 ||
    !Number.isSafeInteger(limits.maxQueuedBytes) ||
    limits.maxQueuedBytes < 1
  )
    return outputFault("Progressive native output requires finite resolved region limits");

  const template = defaultTreeAdapter.createElement("template", htmlNamespace, []);
  const fragment = parseFragment(template, htmlFragment, {});
  const treeChildren: unknown[] = [];
  const tree: unknown[] = [11, treeChildren];
  const pending: {
    readonly node: DefaultTreeAdapterTypes.ChildNode | TemplateContentFragment;
    readonly parent: unknown[];
    readonly index: number;
  }[] = [];
  let nodeCount = 1;
  let textBytes = 0;
  let estimatedBytes = 32;
  let canonicalUpperBound = 80;
  const utf8Length = (value: string, maximum: number): number => {
    let bytes = 0;

    for (let index = 0; index < value.length; index++) {
      const current = value.charCodeAt(index);

      if (current <= 0x7f) bytes++;
      else if (current <= 0x7ff) bytes += 2;
      else if (
        current >= 0xd800 &&
        current <= 0xdbff &&
        index + 1 < value.length &&
        value.charCodeAt(index + 1) >= 0xdc00 &&
        value.charCodeAt(index + 1) <= 0xdfff
      ) {
        bytes += 4;
        index++;
      } else bytes += 3;

      if (bytes > maximum) boundedFault();
    }

    return bytes;
  };
  const addString = (value: string | null): void => {
    if (value === null) return;

    estimatedBytes += utf8Length(value, limits.maxQueuedBytes - estimatedBytes);
    canonicalUpperBound += value.length * 6 + 4;

    if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
      boundedFault();
  };
  const compareCodePoints = (left: string, right: string): number => {
    const a = Array.from(left, (value) => value.codePointAt(0)!);
    const b = Array.from(right, (value) => value.codePointAt(0)!);
    const length = Math.min(a.length, b.length);

    for (let index = 0; index < length; index++)
      if (a[index] !== b[index]) return a[index]! < b[index]! ? -1 : 1;

    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
  };

  const rootNodes = fragment.childNodes;

  if (nodeCount + rootNodes.length > limits.maxRegionNodes) boundedFault();

  for (let index = rootNodes.length - 1; index >= 0; index--)
    pending.push({ node: rootNodes[index]!, parent: treeChildren, index });

  while (pending.length) {
    const current = pending.pop()!;
    const node = current.node;
    let tuple: unknown[];
    let children: readonly DefaultTreeAdapterTypes.ChildNode[] | undefined;
    let templateContent: TemplateContentFragment | undefined;

    nodeCount++;
    estimatedBytes += 32;
    canonicalUpperBound += 64;

    if (
      nodeCount > limits.maxRegionNodes ||
      estimatedBytes > limits.maxQueuedBytes ||
      canonicalUpperBound > limits.maxQueuedBytes
    )
      boundedFault();

    if ("tagName" in node) {
      const element = node as DefaultTreeAdapterTypes.Element & {
        readonly content?: {
          readonly childNodes: readonly DefaultTreeAdapterTypes.ChildNode[];
        };
      };
      const namespace = element.namespaceURI;
      const localName = element.tagName;

      if (namespace === htmlNamespace && localName === "template") {
        templateContent = (
          node as DefaultTreeAdapterTypes.Element & {
            readonly content?: TemplateContentFragment;
          }
        ).content;

        if (!templateContent)
          return outputFault("A progressive HTML template has no content fragment");

        addString("template.content");
        estimatedBytes += 16;
        canonicalUpperBound += 32;

        if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
          boundedFault();
      }

      const name = [namespace, null, localName] as const;

      for (const part of name) addString(part);

      const attributes = element.attrs
        .map((attribute): readonly (string | null)[] => {
          const namespaceURI = attribute.namespace ?? null;
          const prefix = attribute.prefix ?? null;
          const local = attribute.name;
          const qualified = prefix ? `${prefix}:${local}` : local;
          const value = attribute.value;
          const item = [namespaceURI, prefix, local, qualified, value] as const;

          for (const part of item) addString(part);

          estimatedBytes += 16;
          canonicalUpperBound += 32;

          if (estimatedBytes > limits.maxQueuedBytes || canonicalUpperBound > limits.maxQueuedBytes)
            boundedFault();

          return item;
        })
        .sort((left, right) => {
          for (let index = 0; index < 5; index++) {
            const result = compareCodePoints(left[index] ?? "", right[index] ?? "");

            if (result !== 0) return result;
          }

          return 0;
        });

      tuple = [1, ...name, attributes];
      children = element.childNodes;
    } else if (node.nodeName === "#document-fragment") {
      tuple = [11];
      children = node.childNodes;
    } else if (node.nodeName === "#text") {
      const data = (node as DefaultTreeAdapterTypes.TextNode).value;
      const bytes = utf8Length(data, limits.maxRegionTextBytes - textBytes);

      textBytes += bytes;
      addString(data);

      if (textBytes > limits.maxRegionTextBytes) boundedFault();

      tuple = [3, data];
    } else if (node.nodeName === "#comment") {
      const data = (node as DefaultTreeAdapterTypes.CommentNode).data;
      const bytes = utf8Length(data, limits.maxRegionTextBytes - textBytes);

      textBytes += bytes;
      addString(data);

      if (textBytes > limits.maxRegionTextBytes) boundedFault();

      tuple = [8, data];
    } else return outputFault("A progressive template contains an unsupported native node");

    current.parent[current.index] = tuple;

    const childCount = children?.length ?? 0;
    const templateFragmentCount = templateContent ? 1 : 0;

    if (nodeCount + pending.length + childCount + templateFragmentCount > limits.maxRegionNodes)
      boundedFault();

    if (children) {
      const childTuples: unknown[] = [];

      childTuples.length = children.length;
      tuple.push(childTuples);

      for (let index = children.length - 1; index >= 0; index--)
        pending.push({ node: children[index]!, parent: childTuples, index });
    }

    if (templateContent) {
      const edge: unknown[] = ["template.content", []];

      tuple.push(edge);
      pending.push({ node: templateContent, parent: edge, index: 1 });
    }
  }

  const canonicalText = JSON.stringify(tree);

  if (utf8Length(canonicalText, limits.maxQueuedBytes) > limits.maxQueuedBytes) boundedFault();

  return digestProgressiveBytes(new TextEncoder().encode(canonicalText));
}

function progressiveShellFrame(
  shell: ServerProgressiveShell,
  capture: FilesystemProgressiveCaptureFrame,
  responseIdentity: string,
  buildIdentity: string,
  renderIdentity: string,
  request: ProgressiveRequestDocumentOptions["routeRequest"],
  closureBindings: ClosedClosureBindingsV1,
): ProgressiveShellFrameV2 {
  if (
    !capture.graphDelta ||
    !capture.asyncBoundaries ||
    !capture.boundaryHosts ||
    !capture.errorBoundaries ||
    !capture.inputAllocations
  )
    throw new RenderFault(
      "server-progressive-capture",
      "The actual shell capture omitted required route state",
    );

  return {
    kind: "shell",
    version: 2,
    sequence: 0,
    responseIdentity,
    buildIdentity,
    renderIdentity,
    request,
    closureBindings,
    graphDelta: capture.graphDelta,
    asyncBoundaries: capture.asyncBoundaries,
    boundaries: shell.boundaries.map(progressiveBoundaryIdentity),
    boundaryHosts: capture.boundaryHosts,
    errorBoundaries: progressiveErrorSelections(capture.errorBoundaries),
    inputAllocations: capture.inputAllocations,
  };
}

async function encodeProgressiveEvent(
  event: ServerProgressiveEvent,
  capture: FilesystemProgressiveCapture,
  chain: ProgressiveFrameChain,
  responseIdentity: string,
  policy: ResolvedProgressivePolicyV1,
  prepareSourcePopulationCheck: PrepareSourcePopulationCheck | undefined,
): Promise<ProgressiveEncodingResultV1> {
  if (event.kind === "complete") {
    const sourcePopulationCheck = prepareSourcePopulationCheck?.();
    const completion = capture.prepareCompletion();

    try {
      const frame: ProgressiveCompleteFrameV1 = {
        kind: "complete",
        version: 1,
        sequence: chain.sequence,
        responseIdentity,
        registeredCount: event.registeredCount,
        terminalCount: event.terminalCount,
        objectCount: completion.objectCount,
        fulfilledCount: event.fulfilledCount,
        failedCount: event.failedCount,
        cancelledCount: event.cancelledCount,
        clientDeferredCount: event.clientDeferredCount,
        digestAlgorithm: PROGRESSIVE_DIGEST_ALGORITHM,
        digest: chain.previousDigest,
      };
      const text = canonicalProgressiveFrameTextBounded(frame, policy.maxFrameBytes);
      const bytes = progressiveWireBytes(
        progressiveFrameMarkup(frame, text),
        policy.maxQueuedBytes,
      );

      if (!bytes)
        throw new RenderFault(
          "server-progressive-limit",
          "The progressive completion frame exceeded its resolved byte limit",
        );

      return {
        kind: "frame",
        bytes,
        transaction: progressiveFrameTransaction(
          completion,
          chain,
          chain.sequence,
          chain.previousDigest,
          sourcePopulationCheck,
        ),
      };
    } catch (error) {
      try {
        completion.discard();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "Progressive completion preparation and discard failed",
        );
      }

      if (error instanceof ProgressiveOutputSizeLimit)
        throw new RenderFault(
          "server-progressive-limit",
          "The progressive completion frame exceeded its resolved byte limit",
        );

      throw error;
    }
  }

  const sourcePopulationCheck = prepareSourcePopulationCheck?.();
  const selectedProgressiveOutput =
    event.outcome === "failed" && event.errorView
      ? event.errorView.output
      : event.outcome === "fulfilled"
        ? event.output
        : undefined;
  const nativeLayout =
    selectedProgressiveOutput === undefined
      ? undefined
      : prepareServerStructuralOutput(selectedProgressiveOutput);
  const candidate = capture.captureBoundary(event);

  try {
    const region = await progressiveEventRegion(
      event,
      candidate,
      responseIdentity,
      policy,
      nativeLayout,
    );
    const frame = progressiveBoundaryFrame(
      event,
      candidate,
      responseIdentity,
      chain.sequence,
      region?.digest,
    );
    const text = canonicalProgressiveFrameTextBounded(frame, policy.maxFrameBytes);
    const wire = progressiveFrameMarkup(frame, text, region?.wire);
    const boundaryLimit =
      event.outcome === "fulfilled" ? policy.maxBoundaryBytes : policy.maxQueuedBytes;
    const bytes = progressiveWireBytes(wire, boundaryLimit);

    if (!bytes) {
      if (event.outcome === "fulfilled")
        return { kind: "boundary-overflow", transaction: candidate };

      throw new RenderFault(
        "server-progressive-limit",
        "A progressive control frame exceeded its resolved byte limit",
      );
    }

    const nextDigest = await digestProgressiveBytes(
      progressiveFrameDigestInput(chain.previousDigest, text),
    );

    return {
      kind: "frame",
      bytes,
      transaction: progressiveFrameTransaction(
        candidate,
        chain,
        chain.sequence + 1,
        nextDigest,
        sourcePopulationCheck,
      ),
    };
  } catch (error) {
    if (error instanceof ProgressiveBoundaryWireOverflow && event.outcome === "fulfilled")
      return { kind: "boundary-overflow", transaction: candidate };

    try {
      candidate.discard();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Progressive capture encoding and discard failed",
      );
    }

    if (error instanceof ProgressiveOutputSizeLimit)
      throw new RenderFault(
        "server-progressive-limit",
        "A progressive boundary frame or control output exceeded its resolved byte limit",
      );

    throw error;
  }
}

async function progressiveEventRegion(
  event: ServerProgressiveBoundaryEvent,
  capture: FilesystemProgressiveCaptureFrame,
  responseIdentity: string,
  policy: ResolvedProgressivePolicyV1,
  nativeLayout?: ServerStructuralOutputProjection,
): Promise<{ readonly wire: ProgressiveWireRegion; readonly digest?: string } | undefined> {
  const errorView = event.outcome === "failed" ? event.errorView : undefined;
  const hasSelectedOutput = errorView
    ? Object.prototype.hasOwnProperty.call(errorView, "output")
    : event.outcome === "fulfilled" && Object.prototype.hasOwnProperty.call(event, "output");

  if (errorView && !hasSelectedOutput)
    throw new RenderFault(
      "server-progressive-output",
      "A selected error view has no actual native output",
    );

  if (event.outcome === "fulfilled" && !hasSelectedOutput)
    throw new RenderFault(
      "server-progressive-output",
      "A fulfilled boundary has no selected native output",
    );

  if (!hasSelectedOutput) return undefined;

  const selected = errorView ? errorView.output : event.output;
  let output: SerializedOutput;

  try {
    output = serializeOutput(
      selected,
      responseIdentity,
      event.outcome === "fulfilled" ? policy.maxBoundaryBytes : policy.maxQueuedBytes,
      nativeLayout,
    );
  } catch (error) {
    if (event.outcome === "fulfilled" && error instanceof ProgressiveOutputSizeLimit)
      throw new ProgressiveBoundaryWireOverflow();

    throw error;
  }

  assertParsedOutput(output, "fragment");

  const digest = await digestProgressiveNativeOutputWithLimit(
    output.html,
    {
      maxRegionNodes: policy.maxRegionNodes,
      maxRegionTextBytes: policy.maxRegionTextBytes,
      maxQueuedBytes: policy.maxQueuedBytes,
    },
    () => {
      throw new ProgressiveOutputSizeLimit();
    },
  );

  if (errorView) {
    const view = capture.errorView;

    if (
      !view ||
      !view.graphDelta ||
      !view.inputAllocations ||
      !view.boundaryHosts ||
      !view.asyncBoundaries ||
      !view.errorBoundaries
    )
      throw new RenderFault(
        "server-progressive-capture",
        "The selected error view omitted actual capture state",
      );

    return {
      wire: { key: errorView.boundary.key, html: output.html },
      digest,
    };
  }

  return { wire: { key: event.boundary.key, html: output.html }, digest };
}

function progressiveBoundaryFrame(
  event: ServerProgressiveBoundaryEvent,
  capture: FilesystemProgressiveCaptureFrame,
  responseIdentity: string,
  sequence: number,
  nativeOutputDigest: string | undefined,
): ProgressiveBoundaryTerminalFrameV1 {
  const fulfilled = event.outcome === "fulfilled";
  const failedWithoutView = event.outcome === "failed" && !event.errorView;

  if (
    fulfilled &&
    (!capture.graphDelta ||
      !capture.asyncBoundaries ||
      !capture.boundaryHosts ||
      !capture.errorBoundaries ||
      !capture.inputAllocations ||
      nativeOutputDigest === undefined)
  )
    throw new RenderFault(
      "server-progressive-capture",
      "A fulfilled terminal omitted required route state",
    );

  if (failedWithoutView && !capture.graphDelta)
    throw new RenderFault(
      "server-progressive-capture",
      "A failed terminal omitted its actual failure graph",
    );

  const frame: Omit<ProgressiveBoundaryTerminalFrameV1, "errorView"> = {
    kind: "boundary-terminal",
    version: 1,
    sequence,
    responseIdentity,
    boundary: progressiveBoundaryIdentity(event.boundary),
    outcome: event.outcome,
    declaredBoundaries: event.declaredBoundaries.map(progressiveBoundaryIdentity),
    ...(fulfilled ? { asyncBoundaries: capture.asyncBoundaries! } : {}),
    ...(fulfilled ? { boundaryHosts: capture.boundaryHosts! } : {}),
    ...(fulfilled ? { errorBoundaries: progressiveErrorSelections(capture.errorBoundaries!) } : {}),
    ...(fulfilled ? { inputAllocations: capture.inputAllocations! } : {}),
    ...(fulfilled || failedWithoutView ? { graphDelta: capture.graphDelta! } : {}),
    ...(fulfilled ? { nativeOutputDigest: nativeOutputDigest! } : {}),
  };

  if (event.errorView) {
    const view = capture.errorView;

    if (
      !view ||
      !view.graphDelta ||
      !view.inputAllocations ||
      !view.boundaryHosts ||
      !view.asyncBoundaries ||
      !view.errorBoundaries ||
      nativeOutputDigest === undefined
    )
      throw new RenderFault(
        "server-progressive-capture",
        "The error-view frame omitted actual capture state",
      );

    return {
      ...frame,
      errorView: {
        boundary: progressiveBoundaryIdentity(event.errorView.boundary),
        viewOwnerId: event.errorView.viewOwnerId,
        nativeOutputDigest,
        graphDelta: view.graphDelta,
        inputAllocations: view.inputAllocations,
        declaredBoundaries: view.declaredBoundaries.map(progressiveBoundaryIdentity),
        boundaryHosts: view.boundaryHosts,
        asyncBoundaries: view.asyncBoundaries,
        errorBoundaries: progressiveErrorSelections(view.errorBoundaries),
      },
    };
  }

  return frame;
}

function progressiveBoundaryIdentity(boundary: {
  readonly ownerId: string;
  readonly slot: string;
  readonly key: string;
}): ProgressiveBoundaryIdentityV1 {
  return { ownerId: boundary.ownerId, slot: boundary.slot, key: boundary.key };
}

function progressiveErrorSelections(
  entries: readonly ServerProgressiveErrorBoundaryState[],
): readonly ProgressiveErrorBoundarySelectionV1[] {
  return entries.map((entry) =>
    entry.kind === "content"
      ? {
          boundary: progressiveBoundaryIdentity(entry.boundary),
          kind: "content" as const,
          contentOwnerId: entry.contentOwnerId,
        }
      : {
          boundary: progressiveBoundaryIdentity(entry.boundary),
          kind: "error" as const,
          viewOwnerId: entry.viewOwnerId,
        },
  );
}

function canonicalProgressiveFrameTextBounded(
  frame: ProgressiveFrameV1 | ProgressiveShellFrameV2,
  maximumBytes: number,
): string {
  try {
    return canonicalProgressiveFrameText(frame, maximumBytes);
  } catch (error) {
    if (
      error instanceof RenderFault &&
      error.kind === "resume-progressive" &&
      error.message === "Progressive native data exceeded its finite byte bound"
    )
      throw new ProgressiveOutputSizeLimit();

    throw error;
  }
}

function progressiveFrameTransaction(
  candidate: ProgressiveCaptureTransactionV1,
  chain: ProgressiveFrameChain,
  nextSequence: number,
  nextDigest: string,
  sourcePopulationCheck?: SourcePopulationCheck,
): ProgressiveCaptureTransactionV1 {
  let state: "pending" | "committed" | "discarded" = "pending";
  let prepared: PreparedCapturePublication | undefined;
  const discard = candidate.discard;

  const preparePublication = (): PreparedCapturePublication => {
    if (state !== "pending")
      throw new RenderFault(
        "server-progressive-capture",
        "A progressive frame transaction is no longer pending",
      );

    if (prepared) return prepared;

    const prepare = candidate.preparePublication;

    if (typeof prepare !== "function")
      throw new RenderFault(
        "server-progressive-capture",
        "A progressive frame capture has no prepared publication phases",
      );

    const original: PreparedCapturePublication = nativeReflectApply(
      prepare,
      candidate,
      nativeEmptyArguments,
    );
    const originalRecheck = original.recheck;
    const originalSeal = original.seal;
    const originalPublish = original.publish;
    const originalNotify = original.notify;
    const sourceRecheck = sourcePopulationCheck?.recheck;

    if (
      typeof originalRecheck !== "function" ||
      typeof originalPublish !== "function" ||
      typeof originalNotify !== "function" ||
      (originalSeal !== undefined && typeof originalSeal !== "function")
    )
      throw new RenderFault(
        "server-progressive-capture",
        "A progressive frame capture lost its fixed publication phases",
      );

    prepared = Object.freeze({
      recheck() {
        if (state !== "pending")
          throw new RenderFault(
            "server-progressive-capture",
            "A progressive frame transaction is no longer pending",
          );

        nativeReflectApply(originalRecheck, original, nativeEmptyArguments);

        if (sourceRecheck)
          nativeReflectApply(sourceRecheck, sourcePopulationCheck, nativeEmptyArguments);
      },
      ...(originalSeal
        ? { seal: () => nativeReflectApply(originalSeal, original, nativeEmptyArguments) }
        : {}),
      publish() {
        nativeReflectApply(originalPublish, original, nativeEmptyArguments);
        chain.sequence = nextSequence;
        chain.previousDigest = nextDigest;
        state = "committed";
      },
      notify() {
        nativeReflectApply(originalNotify, original, nativeEmptyArguments);
      },
    });

    return prepared;
  };

  return Object.freeze({
    preparePublication,
    commit() {
      const publication = preparePublication();
      const receiver = publication;
      const recheck = publication.recheck;
      const seal = publication.seal;
      const publish = publication.publish;
      const notify = publication.notify;
      const failures: PreparedNotificationFailures = { count: 0 };
      const staleCaptureError = new RenderFault(
        "server-progressive-capture",
        "The progressive frame lost its original native participant",
      );

      nativeReflectApply(recheck, receiver, nativeEmptyArguments);
      const nativeCommit = seal
        ? (nativeReflectApply(seal, receiver, nativeEmptyArguments) as
            | NativeTransferCommit
            | undefined)
        : undefined;

      if (seal && !nativeCommit) throw staleCaptureError;

      const nativePublish = nativeCommit?.publish;
      const nativeNotifications = nativeCommit?.notifications;
      const nativeNotify = nativeNotifications?.deliver;

      if (nativePublish) nativeReflectApply(nativePublish, nativeCommit, nativeEmptyArguments);
      nativeReflectApply(publish, receiver, nativeEmptyArguments);
      deliverPreparedCaptureNotifications(
        nativeNotify,
        nativeNotifications,
        notify,
        receiver,
        failures,
        "Progressive capture notifications failed",
      );
    },
    discard() {
      if (state !== "pending") return;

      state = "discarded";
      nativeReflectApply(discard, candidate, nativeEmptyArguments);
    },
  });
}

function progressiveFrameMarkup(
  frame: ProgressiveFrameV1 | ProgressiveShellFrameV2,
  text: string,
  region?: ProgressiveWireRegion,
): string {
  const sequence = String(frame.sequence);
  const response = escapeAttribute(frame.responseIdentity);
  const regionMarkup = region
    ? `<template data-hesperia-progressive-region="${escapeAttribute(region.key)}" data-hesperia-progressive-response="${response}">${region.html}</template>`
    : "";
  const script = `<script type="application/json" data-hesperia-progressive-frame="${sequence}" data-hesperia-progressive-response="${response}">${text}</script>`;
  const commit = `<template data-hesperia-progressive-commit="${sequence}" data-hesperia-progressive-response="${response}"></template>`;

  return `${script}${regionMarkup}${commit}`;
}

function progressiveWireBytes(wire: string, maximumBytes: number): Uint8Array | undefined {
  const size = boundedUtf8ByteLength(wire, maximumBytes);

  return size === undefined ? undefined : new TextEncoder().encode(wire);
}

function boundedUtf8ByteLength(value: string, maximumBytes: number): number | undefined {
  let bytes = 0;

  for (let index = 0; index < value.length; index++) {
    const current = value.charCodeAt(index);

    if (current <= 0x7f) bytes++;
    else if (current <= 0x7ff) bytes += 2;
    else if (
      current >= 0xd800 &&
      current <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;

    if (bytes > maximumBytes) return undefined;
  }

  return bytes;
}

function requireProgressiveByteLimit(value: string, maximumBytes: number): void {
  if (boundedUtf8ByteLength(value, maximumBytes) === undefined)
    throw new ProgressiveOutputSizeLimit();
}

/**
 * @internal Render one route in its admitted request or execution session, then return only the
 * complete assembled document HTML. A request uses its Request.signal; a requestless execution
 * uses the actual Host Owner signal. Cancellation or render, capture, assembly, or cleanup failure
 * rejects the call.
 *
 * @param options Response identity, optional request signal, mounted resume URL, and session-owned producer.
 * @returns The complete document after the admitted server session has been disposed.
 */
export async function renderBufferedRouteDocument(
  options: BufferedRouteDocumentOptions,
): Promise<BufferedRouteDocument> {
  const result = await startBufferedRouteDocument(options).result;

  if (isRouteResponseResult(result))
    throw new TypeError("A route response requires the server request entry");

  if (isFilesystemCompositionFailure(result)) throw result.error;

  return result;
}

/**
 * @internal Start the route producer without hiding work that outlives its cancellation race.
 *
 * @param options The admitted request or execution, binding, and checked composition inputs.
 * @returns The document or private route-response result and settlement of its original render and cleanup.
 * Detached initialization, provider work and native finalizers need their own actual owner joins;
 * this handle is not a module-quiescence receipt.
 */
/** Start one actual requestless static document or terminal response. */
export function startBufferedStaticDocument(
  options: BufferedStaticDocumentOptions,
): BufferedStaticDocumentOperation {
  const state: BufferedStaticProductionState = {
    lifetime: options.lifetime,
    cleanupFailures: [],
    cleanupOperations: [],
    supplierConfigured: options.staticGeneration?.dataBindingForGeneration !== undefined,
  };
  const result = produceBufferedStaticDocument(options, state);
  const production = state.production;
  const settled = observeBufferedRouteWork(result).then(async (outcome) => {
    const originalProduction: BufferedRouteDocumentSettlement["production"] = state.production
      ? await observeBufferedRouteWork(state.production)
      : Object.freeze({ kind: "not-started" });

    delete state.production;

    const supplier = state.supplier
      ? await observeBufferedRouteWork(state.supplier)
      : Object.freeze({
          kind: state.supplierConfigured ? ("not-started" as const) : ("not-configured" as const),
        });

    return Object.freeze({ result: outcome, production: originalProduction, supplier });
  });

  const settlement = observeBufferedRouteWork(settled);
  const original = production ? observeBufferedRouteValue(production) : undefined;
  const prompt = observeBufferedRouteValue(result);
  const retired = settlement.then(async () => {
    if (original) {
      await original;
      await prompt;
    }

    const retirement = await observeBufferedRouteWork(state.lifetime.retire());
    const cleanupOutcomes = await Promise.all(
      state.cleanupOperations.map((operation) => observeBufferedRouteWork(operation)),
    );
    const failures = [...state.cleanupFailures];

    if (retirement.kind === "rejected") failures.push(retirement.reason);

    for (const outcome of cleanupOutcomes)
      if (outcome.kind === "rejected") failures.push(outcome.reason);

    throwBufferedRetirementFailures(failures);
  });

  return Object.freeze({ result, settled, retired });
}

/** @internal Render one authenticated provider row under the same Native static child Owner. */
export function startStaticProviderRender(
  options: StaticProviderRenderOptionsV1,
): StaticProviderRenderOperationV1 {
  const state: StaticProviderRenderStateV1 = {
    lifetime: options.lifetime,
    cleanupFailures: [],
    cleanupOperations: [],
    supplierConfigured: options.generation.dataBindingForGeneration !== undefined,
    disposed: false,
  };
  const responseReaderCancellations = new WeakMap<
    ReadableStreamDefaultReader<Uint8Array>,
    Promise<void>
  >();
  const responseBodyCancellations = new WeakMap<Response, Promise<void>>();
  const staticBootstrap = options.lifetime.createStaticRenderSession(options.identity, {
    projectPolicy: options.projectPolicy,
    maxBoundaryCount: options.maxBoundaryCount,
    executionContext: options.generation.executionContext.policyContext,
  });
  const signal = staticBootstrap.signal;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const dispose = (reason: unknown): void => {
    if (state.disposed) return;

    state.disposed = true;

    try {
      options.lifetime.dispose(reason);
    } catch (failure) {
      state.cleanupFailures.push(failure);
    }
  };
  const cancelResponseReader = (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    reason: unknown,
  ): Promise<void> => {
    const prior = responseReaderCancellations.get(reader);

    if (prior) return prior;

    try {
      const original = nativeReflectApply(nativeReadableStreamReaderCancel, reader, [
        reason,
      ]) as PromiseLike<void> | void;
      const operation = Promise.resolve(original).then(() => undefined);

      responseReaderCancellations.set(reader, operation);
      state.cleanupOperations.push(operation);
      void operation.catch(() => undefined);

      return operation;
    } catch (failure) {
      const operation = Promise.reject(failure);

      responseReaderCancellations.set(reader, operation);
      state.cleanupOperations.push(operation);
      void operation.catch(() => undefined);

      return operation;
    }
  };
  const cancelResponseBody = (response: Response, reason: unknown): Promise<void> => {
    const prior = responseBodyCancellations.get(response);

    if (prior) return prior;

    let operation: Promise<void>;

    try {
      if (!nativeResponseBodyGetter)
        throw new TypeError("Native Response body access is unavailable");

      const body = nativeReflectApply(
        nativeResponseBodyGetter,
        response,
        [],
      ) as ReadableStream<Uint8Array> | null;

      operation =
        body === null
          ? Promise.resolve()
          : Promise.resolve(
              nativeReflectApply(nativeReadableStreamCancel, body, [
                reason,
              ]) as PromiseLike<void> | void,
            );
    } catch (failure) {
      operation = Promise.reject(failure);
    }

    responseBodyCancellations.set(response, operation);
    state.cleanupOperations.push(operation);
    void operation.catch(() => undefined);
    return operation;
  };
  let activeResponseReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const onAbort = (): void => {
    rejectAbort(signal.reason);

    if (activeResponseReader) void cancelResponseReader(activeResponseReader, signal.reason);
    dispose(signal.reason);
  };

  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async (): Promise<StaticProviderRenderResultV1> => {
    signal.throwIfAborted();
    let association: StaticCacheAssociation | null = null;
    let session: ServerRenderSession | undefined;
    let capturedEnvironment: ReturnType<NativeModuleRuntimeV1["captureStaticCacheAssociation"]>;

    const bootstrapped = await staticBootstrap.bootstrapDataBinding(async () => {
      const supplier = options.generation.dataBindingForGeneration;

      if (!supplier) return undefined;

      const supplierContext = Object.freeze({
        routeId: options.generation.routeId,
        params: options.generation.params,
        inputs: options.generation.inputs,
        scope: options.generation.nativeRuntime.staticCacheScopeFor(
          options.generation.executionContext.actual,
        ),
        signal,
      });
      const original = Promise.resolve().then(() => supplier(supplierContext));

      state.supplier = original;
      const supplied = await original;

      if (supplied === undefined)
        throw new TypeError("The configured generation supplier returned undefined");

      const binding = snapshotStaticGenerationBinding(supplied);

      association = binding.staticCache;

      return binding.data;
    });

    session = bootstrapped.session;
    state.session = session;
    capturedEnvironment = options.generation.nativeRuntime.captureStaticCacheAssociation(
      options.generation.executionContext.actual,
      session.owner,
      association,
    );
    const renderContext: StaticGenerationRenderContextV1 = Object.freeze({
      signal: session.owner.signal,
      assertCurrent() {
        signal.throwIfAborted();
        session!.owner.assertActive();
        options.generation.nativeRuntime.assertCurrentStaticCacheAssociation(
          options.generation.executionContext.actual,
          session!.owner,
          association,
          capturedEnvironment,
        );
      },
    });

    renderContext.assertCurrent();
    installRequestApiScope(session);
    renderContext.assertCurrent();

    const composition = Promise.resolve().then(() =>
      options.loadComposition(session!, renderContext),
    );

    state.composition = composition;
    const loadedComposition = await composition;

    renderContext.assertCurrent();

    if (
      !loadedComposition ||
      loadedComposition.staticLoadProgram.version !== 1 ||
      !Array.isArray(loadedComposition.staticLoadProgram.actions) ||
      typeof loadedComposition.render !== "function"
    )
      throw new TypeError("The static provider composition has an invalid captured program");

    const staticLoadContext: Omit<Route.StaticLoadContext, "tags"> = Object.freeze({
      request: undefined,
      canonicalMount: options.canonicalMount,
      routeId: options.generation.routeId,
      params: options.generation.params,
      inputs: options.generation.inputs as Route.StaticLoadContext["inputs"],
    });
    const staticLoad = executeMatchedStaticLoadProgram(
      loadedComposition.staticLoadProgram,
      staticLoadContext,
      session.owner.signal,
      (value) => validateServerRouteLoadValue(session!.owner, value),
      renderContext.assertCurrent,
    );

    state.staticLoad = staticLoad;
    const loadOutcome = await staticLoad;

    if (loadOutcome.kind === "response") {
      let collectorOwnsResponse = false;

      try {
        renderContext.assertCurrent();
        const terminal = retainStaticGenerationTerminalResponse(
          loadOutcome.response,
          loadOutcome.producingRouteId,
        );

        collectorOwnsResponse = true;
        const result = await readStaticGenerationTerminalResponse(
          terminal,
          signal,
          renderContext.assertCurrent,
          cancelResponseReader,
          cancelResponseBody,
          state.cleanupFailures,
          (reader) => {
            activeResponseReader = reader;
          },
        );

        renderContext.assertCurrent();
        await session.settleBoundaries();
        renderContext.assertCurrent();

        const tags = staticGenerationTags(
          loadedComposition.staticLoadProgram.literalTags,
          loadOutcome.dynamicTags,
          renderContext.assertCurrent,
        );

        return Object.freeze({ ...result, tags });
      } catch (reason) {
        if (!collectorOwnsResponse)
          await observeBufferedRouteWork(cancelResponseBody(loadOutcome.response, reason));

        throw reason;
      }
    }

    renderContext.assertCurrent();
    if (loadOutcome.kind === "aborted") throw loadOutcome.reason;
    if (loadOutcome.kind === "failure") throw loadOutcome.cause;

    renderContext.assertCurrent();
    const rendered = await loadedComposition.render(session, renderContext, loadOutcome.values);

    renderContext.assertCurrent();
    await session.settleBoundaries();
    renderContext.assertCurrent();
    projectServerMetadataHead(session, rendered);

    const output = serializeOutput(rendered, session.identity);

    assertParsedOutput(output, "document");
    renderContext.assertCurrent();
    const html = assembleStaticServerDocument(output.html);

    renderContext.assertCurrent();
    const tags = staticGenerationTags(
      loadedComposition.staticLoadProgram.literalTags,
      loadOutcome.dynamicTags,
      renderContext.assertCurrent,
    );

    return Object.freeze({ kind: "document", html, tags });
  });

  state.production = production;
  const result = Promise.race([production, aborted]);
  const resultSettlement = observeBufferedRouteValue(result);
  const settled = resultSettlement.then(async (resultOutcome) => {
    const productionOutcome = await observeBufferedRouteValue(production);
    const supplierOutcome = state.supplier
      ? await observeBufferedRouteValue(state.supplier)
      : Object.freeze({
          kind: state.supplierConfigured ? ("not-started" as const) : ("not-configured" as const),
        });
    const compositionOutcome = state.composition
      ? await observeBufferedRouteValue(state.composition)
      : Object.freeze({ kind: "not-started" as const });
    const staticLoadOutcome = state.staticLoad
      ? await observeBufferedRouteValue(state.staticLoad)
      : Object.freeze({ kind: "not-started" as const });

    return Object.freeze({
      result:
        resultOutcome.kind === "fulfilled"
          ? Object.freeze({ kind: "fulfilled" as const })
          : Object.freeze({ kind: "rejected" as const, reason: resultOutcome.reason }),
      production:
        productionOutcome.kind === "fulfilled"
          ? Object.freeze({ kind: "fulfilled" as const })
          : Object.freeze({ kind: "rejected" as const, reason: productionOutcome.reason }),
      supplier:
        supplierOutcome.kind === "fulfilled"
          ? Object.freeze({ kind: "fulfilled" as const })
          : supplierOutcome.kind === "rejected"
            ? Object.freeze({ kind: "rejected" as const, reason: supplierOutcome.reason })
            : supplierOutcome,
      composition:
        compositionOutcome.kind === "fulfilled"
          ? Object.freeze({ kind: "fulfilled" as const })
          : compositionOutcome.kind === "rejected"
            ? Object.freeze({ kind: "rejected" as const, reason: compositionOutcome.reason })
            : compositionOutcome,
      staticLoad:
        staticLoadOutcome.kind === "fulfilled"
          ? Object.freeze({ kind: "fulfilled" as const })
          : staticLoadOutcome.kind === "rejected"
            ? Object.freeze({ kind: "rejected" as const, reason: staticLoadOutcome.reason })
            : staticLoadOutcome,
    });
  });
  const settlement = observeBufferedRouteWork(settled);
  const retirement = settlement.then(async () => {
    await observeBufferedRouteValue(production);
    if (state.composition) await observeBufferedRouteValue(state.composition);
    if (state.staticLoad) await observeBufferedRouteValue(state.staticLoad);
    await resultSettlement;

    try {
      signal.removeEventListener("abort", onAbort);
    } catch (failure) {
      state.cleanupFailures.push(failure);
    }

    dispose(signal.aborted ? signal.reason : undefined);
    const lifetimeRetirement = await observeBufferedRouteWork(options.lifetime.retire());
    const cleanupOutcomes = await Promise.all(
      state.cleanupOperations.map((operation) => observeBufferedRouteWork(operation)),
    );
    const failures = [...state.cleanupFailures];

    if (lifetimeRetirement.kind === "rejected") failures.push(lifetimeRetirement.reason);

    for (const outcome of cleanupOutcomes)
      if (outcome.kind === "rejected") failures.push(outcome.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retirement.catch(() => undefined);

  return Object.freeze({ result, settled, retired: retirement });
}

export function startBufferedRouteDocument(
  options: BufferedRouteDocumentOptions,
): BufferedRouteDocumentOperation {
  const state: BufferedRouteProductionState = {
    lifetime: options.lifetime,
    cleanupFailures: [],
  };
  const result = produceBufferedRouteDocument(options, state);
  const production = state.production;
  const settled = observeBufferedRouteWork(result).then(async (outcome) => {
    const production: BufferedRouteDocumentSettlement["production"] = state.production
      ? await observeBufferedRouteWork(state.production)
      : Object.freeze({ kind: "not-started" });

    delete state.production;

    return Object.freeze({ result: outcome, production });
  });

  const settlement = observeBufferedRouteWork(settled);
  const original = production ? observeBufferedRouteValue(production) : undefined;
  const prompt = observeBufferedRouteValue(result);
  const retired = settlement.then(async () => {
    if (original) {
      const originalOutcome = await original;
      const promptOutcome = await prompt;

      try {
        await cancelUnhandedRouteResponse(originalOutcome, promptOutcome);
      } catch (cleanupError) {
        state.cleanupFailures.push(cleanupError);
      }
    }

    const retirement = await observeBufferedRouteWork(state.lifetime.retire());
    const failures = [...state.cleanupFailures];

    if (retirement.kind === "rejected") failures.push(retirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

/**
 * @internal Await the named supplier with the original Request before creating its render session.
 * @param options Captured request policy, supplier and the deferred checked composition.
 * @returns A promptly cancellable result and the actual supplier and original render settlements.
 * No session or composition is started after a supplier settles behind cancellation.
 * These promises do not establish module initialization, provider or finalizer quiescence.
 */
export function startBufferedRequestDocument(
  options: BufferedRequestDocumentOptions,
): BufferedRequestDocumentOperation {
  const { request, dataBindingForRequest, preflight: startPreflight } = options;
  const signal = request.signal;
  const cleanupFailures: unknown[] = [];
  let preflight: ObservedRequestPreflight | undefined;
  let supplier: Promise<DataBindingForRequestValueV1> | undefined;
  let document: BufferedRouteDocumentOperation | undefined;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort(signal.reason);

  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async () => {
    signal.throwIfAborted();

    const preflightOperation = startPreflight?.();

    if (preflightOperation !== undefined) {
      preflight = observeRequestPreflight(preflightOperation);
      await preflight.resultOriginal;
    }

    signal.throwIfAborted();

    let dataBinding: DataBindingBootstrap | undefined;

    if (dataBindingForRequest) {
      supplier = Promise.resolve().then(() => {
        signal.throwIfAborted();

        return dataBindingForRequest(request);
      });
      dataBinding = snapshotRequestDataBinding(await supplier).data;

      if (dataBinding === undefined)
        throw new TypeError("The configured request supplier returned no data binding");
    }

    signal.throwIfAborted();

    document = startBufferedRouteDocument({
      lifetime: options.lifetime,
      identity: options.identity,
      buildIdentity: options.buildIdentity,
      renderIdentity: options.renderIdentity,
      closureBindings: options.closureBindings,
      routeRequest: options.routeRequest,
      signal,
      projectPolicy: options.projectPolicy,
      maxBoundaryCount: options.maxBoundaryCount,
      dataBinding,
      requestExecutionContext: options.requestExecutionContext,
      resumeAsset: options.resumeAsset,
      mountPath: options.mountPath,
      generatedAssets: options.generatedAssets,
      render: options.render,
    });

    return document.result;
  });
  const result = Promise.race([production, aborted]);
  const settled = observeBufferedRouteWork(result).then(async (outcome) => {
    signal.removeEventListener("abort", onAbort);

    await observeBufferedRouteWork(production);

    const preflightOutcome = preflight ? await preflight.settledObservation : undefined;
    const supplierOutcome: BufferedRequestDocumentSettlement["supplier"] = supplier
      ? await observeBufferedRouteWork(supplier)
      : dataBindingForRequest
        ? Object.freeze({ kind: "not-started" })
        : Object.freeze({ kind: "not-configured" });
    const documentOutcome = document
      ? await observeBufferedRouteValue(document.settled)
      : undefined;
    const failures: unknown[] = [];

    if (preflightOutcome?.kind === "rejected") failures.push(preflightOutcome.reason);
    if (documentOutcome?.kind === "rejected") failures.push(documentOutcome.reason);

    throwBufferedRetirementFailures(failures);

    const documentSettlement: BufferedRequestDocumentSettlement["document"] =
      documentOutcome?.kind === "fulfilled"
        ? documentOutcome.value
        : Object.freeze({ kind: "not-started" });

    return Object.freeze({
      result: outcome,
      supplier: supplierOutcome,
      document: documentSettlement,
    });
  });

  const original = observeBufferedRouteValue(production);
  const prompt = observeBufferedRouteValue(result);
  const settlement = observeBufferedRouteWork(settled);
  const retired = original.then(async (originalOutcome) => {
    const promptOutcome = await prompt;
    const preflightOutcomes = preflight
      ? await Promise.all([
          preflight.resultObservation,
          preflight.settledObservation,
          preflight.retiredObservation,
        ])
      : undefined;

    try {
      await cancelUnhandedRouteResponse(originalOutcome, promptOutcome);
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError);
    }

    const retirement = document ? await observeBufferedRouteWork(document.retired) : undefined;

    if (!document)
      await disposeAndRetireLifetime(
        options.lifetime,
        originalOutcome.kind === "rejected" ? originalOutcome.reason : undefined,
        cleanupFailures,
      );

    const settlementOutcome = await settlement;
    const failures = [...cleanupFailures];

    if (retirement?.kind === "rejected") failures.push(retirement.reason);
    if (settlementOutcome.kind === "rejected") failures.push(settlementOutcome.reason);

    const preflightRetirement = preflightOutcomes?.[2];

    if (
      preflightRetirement?.kind === "rejected" &&
      !failures.some((reason) => Object.is(reason, preflightRetirement.reason))
    )
      failures.push(preflightRetirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

/**
 * Serve one static request in its existing native request frame after binding its actual Owner/Data.
 *
 * @param options Actual request lifetime, supplier, policy and fixed Hosting serving operation.
 * @returns Prompt result plus the original work's settlement and session retirement.
 * A returned response body transfers separately to the native HTTP carrier; retirement does not
 * wait for a handed body to finish. A response arriving behind cancellation is cancelled here.
 * @throws Synchronous option/signal access faults. Supplier and serving faults reject `result`;
 * cleanup faults remain observable through `retired`.
 * @internal
 */
export function startStaticServingRequest(
  options: StaticServingRequestOptions,
): StaticServingRequestOperation {
  const signal = options.request.signal;
  const cleanupFailures: unknown[] = [];
  let supplier: Promise<DataBindingForRequestValueV1> | undefined;
  let serving: Promise<Response> | undefined;
  let servingOperation: StaticServingResponseOperationV1 | undefined;
  let response: Response | undefined;
  const hasConfiguredBinding = options.actualExecutionContext.binding !== undefined;
  let session: ServerRenderSession | undefined;
  let servingProduction:
    | ReturnType<NativeHttpRequestUseV1["beginStaticServingProduction"]>
    | undefined;
  let disposed = false;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const dispose = (reason: unknown): void => {
    if (disposed) return;

    disposed = true;

    try {
      options.lifetime.dispose(reason);
    } catch (error) {
      cleanupFailures.push(error);
    }
  };
  const onAbort = (): void => {
    rejectAbort(signal.reason);

    if (session) dispose(signal.reason);
  };

  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async (): Promise<StaticServingResponseResult> => {
    signal.throwIfAborted();

    let dataBinding: DataBindingBootstrap | undefined;
    let staticCacheAssociation: StaticCacheAssociation | null = null;

    if (options.dataBindingForRequest) {
      if (!hasConfiguredBinding)
        throw new TypeError(
          "A request Data supplier requires the actual configured static provider binding",
        );

      supplier = Promise.resolve().then(() => {
        signal.throwIfAborted();

        return options.dataBindingForRequest!(options.request);
      });
      const suppliedBinding = snapshotRequestDataBinding(await supplier);

      if (!suppliedBinding.staticCache)
        throw new TypeError(
          "Configured static serving requires the explicit request static-cache association",
        );

      dataBinding = suppliedBinding.data;
      staticCacheAssociation = suppliedBinding.staticCache;

      if (dataBinding === undefined)
        throw new TypeError("The configured request supplier returned no data binding");
    }

    signal.throwIfAborted();

    session = options.lifetime.create(options.identity, {
      projectPolicy: options.projectPolicy,
      maxBoundaryCount: options.maxBoundaryCount,
      dataBinding,
      requestExecutionContext: options.requestExecutionContext,
    });

    installRequestApiScope(session);
    session.owner.assertActive();

    const configuredStaticScope = configuredStaticScopeFor(options.actualExecutionContext);

    if (hasConfiguredBinding !== (configuredStaticScope !== null))
      throw new TypeError("The actual request no longer has its configured static provider scope");

    if (options.dataBindingForRequest && !staticCacheAssociation)
      throw new TypeError(
        "Configured static serving requires the explicit request static-cache association",
      );

    if (configuredStaticScope)
      options.nativeRuntime.captureRequestStaticCacheAssociation(
        options.actualExecutionContext,
        session.owner,
        staticCacheAssociation,
      );

    const assertCurrent = (): void => {
      signal.throwIfAborted();
      session!.owner.assertActive();

      if (configuredStaticScope)
        options.nativeRuntime.assertCurrentRequestStaticCacheAssociation(
          options.actualExecutionContext,
          session!.owner,
        );
    };

    assertCurrent();

    servingProduction = options.nativeRequestUse.beginStaticServingProduction();

    try {
      servingOperation = options.serve(session, assertCurrent);
      serving = servingOperation.result;
    } catch (reason) {
      servingProduction.failInvocation(reason);

      throw reason;
    }

    servingProduction.observe(serving);
    response = await serving;

    assertCurrent();

    if (!(response instanceof Response))
      throw new TypeError("The static serving operation returned no native Response");

    return Object.freeze({ kind: "static-response", response });
  });
  const result = Promise.race([production, aborted]);
  const original = observeBufferedRouteValue(production);
  const prompt = observeBufferedRouteValue(result);
  const settled = observeBufferedRouteWork(result).then(async (outcome) => {
    await original;

    signal.removeEventListener("abort", onAbort);

    return Object.freeze({
      result: outcome,
      supplier: supplier
        ? await observeBufferedRouteWork(supplier)
        : Object.freeze({
            kind: options.dataBindingForRequest
              ? ("not-started" as const)
              : ("not-configured" as const),
          }),
      serving: serving
        ? await observeBufferedRouteWork(serving)
        : Object.freeze({ kind: "not-started" as const }),
      providerServing: servingOperation
        ? await observeBufferedRouteWork(servingOperation.settled)
        : Object.freeze({ kind: "not-started" as const }),
    });
  });
  const settlement = observeBufferedRouteWork(settled);
  const retired = original.then(async (originalOutcome) => {
    const forwarded = await prompt;

    if (response && servingProduction && forwarded.kind === "rejected") {
      try {
        await servingProduction.cancelUnhanded(response, forwarded.reason);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    const responseRetirement = servingProduction
      ? await observeBufferedRouteWork(servingProduction.retired)
      : undefined;
    const providerRetirement = servingOperation
      ? await observeBufferedRouteWork(servingOperation.retired)
      : undefined;

    dispose(originalOutcome.kind === "rejected" ? originalOutcome.reason : undefined);
    const retirement = await observeBufferedRouteWork(options.lifetime.retire());
    const settlementOutcome = await settlement;
    const failures = [...cleanupFailures];

    if (retirement.kind === "rejected") failures.push(retirement.reason);
    if (responseRetirement?.kind === "rejected") failures.push(responseRetirement.reason);
    if (providerRetirement?.kind === "rejected") failures.push(providerRetirement.reason);
    if (settlementOutcome.kind === "rejected") failures.push(settlementOutcome.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

/** @internal Data-only load result; terminal native Responses retain their original body owner. */
type RouteLoadDataSessionResult =
  | {
      readonly kind: "data";
      readonly status: 200 | 404 | 500;
      readonly transfer: ServerRouteDataTransferV1;
      readonly failure?: { readonly producingRouteId: string; readonly cause: unknown };
    }
  | RouteResponseResult;

/** Inputs for one matched server loader without page, layout, or document rendering. */
export interface RouteLoadDataRequestOptions {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly requestExecutionContext: object;
  readonly request: Request;
  readonly identity: string;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  readonly nativeRequestUse: NativeHttpRequestUseV1;
  readonly routeRequest: {
    readonly href: string;
    readonly mountPath: string;
    readonly routeId: string;
    readonly params: RouteParams;
    readonly querySearch: string;
  };
  readonly loadContext: Route.LoadContext;
  readonly routeLoadProgram: MatchedRouteLoadProgramV1;
  readonly status: 200 | 404;
  readonly preflight?: RequestPreflight;
  readonly dataBindingForRequest?: (
    request: Request,
  ) => DataBindingForRequestValueV1 | PromiseLike<DataBindingForRequestValueV1>;
  readonly onRouteLoadProduction: (production: RouteLoadProduction) => void;
  readonly onRouteLoadOutcome?: (outcome: MatchedRouteLoadOutcomeV1) => void;
}

/** Original route values, settlement, and owner retirement for one data-only request. */
export interface RouteLoadDataRequestOperation {
  readonly result: Promise<RouteLoadDataSessionResult>;
  readonly settled: Promise<void>;
  readonly retired: Promise<void>;
}

interface RouteLoadDataSessionState {
  readonly lifetime: ServerRenderSessionLifetime;
  readonly cleanupFailures: unknown[];
  production?: Promise<RouteLoadDataSessionResult>;
}

/** @internal Run one checked loader program and encode its completed ordinary values. */
export function startRouteLoadDataRequest(
  options: RouteLoadDataRequestOptions,
): RouteLoadDataRequestOperation {
  const { request, dataBindingForRequest, preflight: startPreflight } = options;
  const signal = request.signal;
  const cleanupFailures: unknown[] = [];
  let preflight: ObservedRequestPreflight | undefined;
  let supplier: Promise<DataBindingForRequestValueV1> | undefined;
  let sessionOperation: RouteLoadDataRequestOperation | undefined;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort(signal.reason);

  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async () => {
    signal.throwIfAborted();

    const preflightOperation = startPreflight?.();

    if (preflightOperation !== undefined) {
      preflight = observeRequestPreflight(preflightOperation);
      await preflight.resultOriginal;
    }

    signal.throwIfAborted();

    let dataBinding: DataBindingBootstrap | undefined;

    if (dataBindingForRequest) {
      supplier = Promise.resolve().then(() => {
        signal.throwIfAborted();

        return dataBindingForRequest(request);
      });
      dataBinding = snapshotRequestDataBinding(await supplier).data;

      if (dataBinding === undefined)
        throw new TypeError("The configured request supplier returned no data binding");
    }

    signal.throwIfAborted();

    sessionOperation = startRouteLoadDataSession(options, dataBinding);

    return sessionOperation.result;
  });
  const result = Promise.race([production, aborted]);
  const original = observeBufferedRouteValue(production);
  const prompt = observeBufferedRouteValue(result);
  const settled = original.then(async (originalOutcome) => {
    const preflightOutcome = preflight ? await preflight.settledObservation : undefined;
    const supplierOutcome = supplier ? await observeBufferedRouteWork(supplier) : undefined;
    const sessionSettlement = sessionOperation
      ? await observeBufferedRouteWork(sessionOperation.settled)
      : undefined;
    const failures: unknown[] = [];

    if (preflightOutcome?.kind === "rejected") failures.push(preflightOutcome.reason);
    if (supplierOutcome?.kind === "rejected") failures.push(supplierOutcome.reason);
    if (sessionSettlement?.kind === "rejected") failures.push(sessionSettlement.reason);

    if (
      originalOutcome.kind === "rejected" &&
      !failures.some((reason) => Object.is(reason, originalOutcome.reason))
    )
      failures.push(originalOutcome.reason);

    throwBufferedRetirementFailures(failures);
  });
  const retired = original.then(async (originalOutcome) => {
    const promptOutcome = await prompt;
    const preflightOutcomes = preflight
      ? await Promise.all([
          preflight.resultObservation,
          preflight.settledObservation,
          preflight.retiredObservation,
        ])
      : undefined;

    if (originalOutcome.kind === "fulfilled" && isRouteResponseResult(originalOutcome.value)) {
      try {
        await cancelUnhandedRouteResponse(originalOutcome, promptOutcome);
      } catch (cleanupError) {
        cleanupFailures.push(cleanupError);
      }
    }

    const sessionRetirement = sessionOperation
      ? await observeBufferedRouteWork(sessionOperation.retired)
      : undefined;

    if (!sessionOperation)
      await disposeAndRetireLifetime(
        options.lifetime,
        originalOutcome.kind === "rejected" ? originalOutcome.reason : undefined,
        cleanupFailures,
      );

    const settlementOutcome = await observeBufferedRouteWork(settled);
    const failures = [...cleanupFailures];

    if (sessionRetirement?.kind === "rejected") failures.push(sessionRetirement.reason);
    if (settlementOutcome.kind === "rejected") failures.push(settlementOutcome.reason);

    const preflightRetirement = preflightOutcomes?.[2];

    if (
      preflightRetirement?.kind === "rejected" &&
      !failures.some((reason) => Object.is(reason, preflightRetirement.reason))
    )
      failures.push(preflightRetirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

function startRouteLoadDataSession(
  options: RouteLoadDataRequestOptions,
  dataBinding: DataBindingBootstrap | undefined,
): RouteLoadDataRequestOperation {
  const signal = options.request.signal;

  signal.throwIfAborted();

  const state: RouteLoadDataSessionState = {
    lifetime: options.lifetime,
    cleanupFailures: [],
  };
  const session = state.lifetime.create(options.identity, {
    projectPolicy: options.projectPolicy,
    maxBoundaryCount: options.maxBoundaryCount,
    dataBinding,
    requestExecutionContext: options.requestExecutionContext,
  });
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  let sessionDisposeStarted = false;
  const disposeSession = (reason: unknown): void => {
    if (sessionDisposeStarted) return;

    sessionDisposeStarted = true;

    try {
      session.dispose(reason);
    } catch (cleanupError) {
      state.cleanupFailures.push(cleanupError);
    }
  };
  const onAbort = (): void => {
    rejectAbort(signal.reason);
    disposeSession(signal.reason);
  };

  installRequestApiScope(session);
  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async () => {
    signal.throwIfAborted();
    session.owner.assertActive();

    const loadProduction = options.nativeRequestUse.beginRouteLoadProduction();

    options.onRouteLoadProduction(loadProduction);

    let originalLoad: Promise<MatchedRouteLoadOutcomeV1>;

    try {
      originalLoad = executeMatchedRouteLoadProgram(
        options.routeLoadProgram,
        options.loadContext,
        (value) => validateServerRouteLoadValue(session.owner, value),
      );
    } catch (reason) {
      loadProduction.failInvocation(reason);

      throw reason;
    }

    loadProduction.observe(originalLoad);

    const loadOutcome = await originalLoad;

    options.onRouteLoadOutcome?.(loadOutcome);

    if (loadOutcome.kind === "response")
      return Object.freeze({
        kind: "route-response" as const,
        response: loadOutcome.response,
        loadProduction,
      });

    if (loadOutcome.kind === "aborted") {
      signal.throwIfAborted();

      throw loadOutcome.reason;
    }

    signal.throwIfAborted();
    session.owner.assertActive();

    const graph = encodeResumeGraph(loadOutcome.values);

    if (
      graph.objects.some(
        (entry) => entry.type === "native-reference" || entry.type === "render-reference",
      )
    )
      throw new TypeError("A route-data graph cannot contain live server render references");

    signal.throwIfAborted();
    session.owner.assertActive();

    return Object.freeze({
      kind: "data" as const,
      status: loadOutcome.kind === "failure" ? (500 as const) : options.status,
      transfer: Object.freeze({ version: 1 as const, graph }),
      ...(loadOutcome.kind === "failure"
        ? {
            failure: Object.freeze({
              producingRouteId: loadOutcome.producingRouteId,
              cause: loadOutcome.cause,
            }),
          }
        : {}),
    });
  });

  state.production = production;

  const result = Promise.race([production, aborted]);
  const original = observeBufferedRouteValue(production);
  const prompt = observeBufferedRouteValue(result);
  const settled = Promise.all([
    observeBufferedRouteWork(result),
    observeBufferedRouteWork(production),
  ]).then(() => undefined);
  const retired = original.then(async (originalOutcome) => {
    const promptOutcome = await prompt;

    try {
      signal.removeEventListener("abort", onAbort);
    } catch (cleanupError) {
      state.cleanupFailures.push(cleanupError);
    }

    if (originalOutcome.kind === "fulfilled" && isRouteResponseResult(originalOutcome.value)) {
      try {
        await cancelUnhandedRouteResponse(originalOutcome, promptOutcome);
      } catch (cleanupError) {
        state.cleanupFailures.push(cleanupError);
      }
    }

    disposeSession(originalOutcome.kind === "rejected" ? originalOutcome.reason : undefined);
    const lifetimeRetirement = await observeBufferedRouteWork(state.lifetime.retire());
    const failures = [...state.cleanupFailures];

    if (lifetimeRetirement.kind === "rejected") failures.push(lifetimeRetirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

/**
 * @internal Construct one progressive response from the exact selected route policy and native
 * request-use authority. The result is prompt, settled joins supplier, rendering and source work,
 * and retirement also joins session and native request-use retirement.
 */
export function startProgressiveRequestDocument(
  options: ProgressiveRequestDocumentOptions,
): ProgressiveRequestDocumentOperation {
  const { request, dataBindingForRequest, preflight: startPreflight } = options;
  const signal = request.signal;
  const cleanupFailures: unknown[] = [];
  let preflight: ObservedRequestPreflight | undefined;
  let supplier: Promise<DataBindingForRequestValueV1> | undefined;
  let document: ProgressiveRouteDocumentOperation | undefined;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort(signal.reason);

  signal.addEventListener("abort", onAbort, { once: true });

  const production = Promise.resolve().then(async () => {
    signal.throwIfAborted();

    const preflightOperation = startPreflight?.();

    if (preflightOperation !== undefined) {
      preflight = observeRequestPreflight(preflightOperation);
      await preflight.resultOriginal;
    }

    signal.throwIfAborted();

    let dataBinding: DataBindingBootstrap | undefined;

    if (dataBindingForRequest) {
      supplier = Promise.resolve().then(() => {
        signal.throwIfAborted();

        return dataBindingForRequest(request);
      });
      dataBinding = snapshotRequestDataBinding(await supplier).data;

      if (dataBinding === undefined)
        throw new TypeError("The configured request supplier returned no data binding");
    }

    signal.throwIfAborted();

    document = startProgressiveRouteDocument(options, dataBinding);

    return document.result;
  });
  const result = Promise.race([production, aborted]);
  const originalResult = observeBufferedRouteValue(production);
  const racedResult = observeBufferedRouteValue(result);
  const settled = originalResult.then(async (originalOutcome) => {
    const preflightOutcome = preflight ? await preflight.settledObservation : undefined;
    const routeDocument = document;
    const documentOutcome = routeDocument
      ? await observeBufferedRouteWork(routeDocument.settled)
      : undefined;
    const failures: unknown[] = [];

    if (preflightOutcome?.kind === "rejected") failures.push(preflightOutcome.reason);
    if (documentOutcome?.kind === "rejected") failures.push(documentOutcome.reason);

    if (
      !routeDocument &&
      originalOutcome.kind === "rejected" &&
      !failures.some((reason) => Object.is(reason, originalOutcome.reason))
    )
      failures.push(originalOutcome.reason);

    throwBufferedRetirementFailures(failures);
  });
  const retired = originalResult.then(async (originalOutcome) => {
    const preflightOutcomes = preflight
      ? await Promise.all([
          preflight.resultObservation,
          preflight.settledObservation,
          preflight.retiredObservation,
        ])
      : undefined;

    try {
      signal.removeEventListener("abort", onAbort);
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError);
    }

    const raceOutcome = await racedResult;

    if (originalOutcome.kind === "fulfilled" && isRouteResponseResult(originalOutcome.value)) {
      try {
        await cancelUnhandedRouteResponse(originalOutcome, raceOutcome);
      } catch (cleanupError) {
        cleanupFailures.push(cleanupError);
      }
    } else if (
      originalOutcome.kind === "fulfilled" &&
      originalOutcome.value instanceof Response &&
      (raceOutcome.kind !== "fulfilled" || raceOutcome.value !== originalOutcome.value)
    ) {
      try {
        await cancelUnhandedProgressiveResponseBody(
          originalOutcome.value,
          raceOutcome.kind === "rejected" ? raceOutcome.reason : undefined,
        );
      } catch (cleanupError) {
        cleanupFailures.push(cleanupError);
      }
    }

    if (supplier) await observeBufferedRouteWork(supplier);
    const routeRetirement = document ? await observeBufferedRouteWork(document.retired) : undefined;

    if (!document)
      await disposeAndRetireLifetime(
        options.lifetime,
        originalOutcome.kind === "rejected" ? originalOutcome.reason : undefined,
        cleanupFailures,
      );

    const nativeRetirement = document
      ? undefined
      : await observeBufferedRouteWork(options.nativeRequestUse.retired);
    const failures = [...cleanupFailures];

    if (routeRetirement?.kind === "rejected") failures.push(routeRetirement.reason);
    if (nativeRetirement?.kind === "rejected") failures.push(nativeRetirement.reason);

    const preflightRetirement = preflightOutcomes?.[2];

    if (
      preflightRetirement?.kind === "rejected" &&
      !failures.some((reason) => Object.is(reason, preflightRetirement.reason))
    )
      failures.push(preflightRetirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void settled.catch(() => undefined);
  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

interface ProgressiveRouteDocumentOperation {
  readonly result: Promise<Response | RouteResponseResult | FilesystemCompositionFailure>;
  readonly settled: Promise<void>;
  readonly retired: Promise<void>;
}

function startProgressiveRouteDocument(
  options: ProgressiveRequestDocumentOptions,
  dataBinding?: DataBindingBootstrap,
): ProgressiveRouteDocumentOperation {
  const state: ProgressiveRouteProductionState = {
    lifetime: options.lifetime,
    cleanupFailures: [],
  };
  const result = produceProgressiveRouteDocument(options, dataBinding, state);
  const resultSettlement = observeBufferedRouteValue(result);
  const original = state.production ? observeBufferedRouteValue(state.production) : undefined;
  const lateEncoding = state.lateEncodingSettled
    ? observeBufferedRouteWork(state.lateEncodingSettled)
    : undefined;
  const settled = Promise.all([resultSettlement, original ?? Promise.resolve(undefined)]).then(
    async ([resultOutcome, originalOutcome]) => {
      const progressiveOutcome = state.progressiveSettled
        ? await observeBufferedRouteWork(state.progressiveSettled)
        : undefined;
      const lateEncodingOutcome = lateEncoding ? await lateEncoding : undefined;
      const failures: unknown[] = [];

      for (const outcome of [resultOutcome, originalOutcome])
        if (outcome?.kind === "rejected" && !failures.includes(outcome.reason))
          failures.push(outcome.reason);

      if (progressiveOutcome?.kind === "rejected" && !failures.includes(progressiveOutcome.reason))
        failures.push(progressiveOutcome.reason);

      if (lateEncodingOutcome?.kind === "rejected") failures.push(lateEncodingOutcome.reason);

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Progressive render settlement failed");
    },
  );
  const retired = resultSettlement.then(async (resultOutcome) => {
    if (original) {
      const originalOutcome = await original;

      try {
        await cancelUnhandedRouteResponse(originalOutcome, resultOutcome);
      } catch (cleanupError) {
        state.cleanupFailures.push(cleanupError);
      }
    }

    const sessionRetirement = state.sessionRetirement
      ? await observeBufferedRouteWork(state.sessionRetirement)
      : undefined;

    if (sessionRetirement) {
      if (sessionRetirement.kind === "rejected")
        state.cleanupFailures.push(sessionRetirement.reason);
    } else {
      if (state.progressiveSettled) await observeBufferedRouteWork(state.progressiveSettled);

      const nativeRetirement = await observeBufferedRouteWork(options.nativeRequestUse.retired);

      if (nativeRetirement.kind === "rejected") state.cleanupFailures.push(nativeRetirement.reason);
    }

    const lifetimeRetirement = await observeBufferedRouteWork(state.lifetime.retire());
    const failures = [...state.cleanupFailures];

    if (lifetimeRetirement.kind === "rejected") failures.push(lifetimeRetirement.reason);

    throwBufferedRetirementFailures(failures);
  });

  void settled.catch(() => undefined);
  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

async function produceProgressiveRouteDocument(
  options: ProgressiveRequestDocumentOptions,
  dataBinding: DataBindingBootstrap | undefined,
  state: ProgressiveRouteProductionState,
): Promise<Response | RouteResponseResult | FilesystemCompositionFailure> {
  const { request, identity, progressivePolicy, resumeAsset, mountPath, generatedAssets, render } =
    options;
  const signal = request.signal;

  signal.throwIfAborted();

  const session = state.lifetime.create(identity, {
    projectPolicy: options.projectPolicy,
    maxBoundaryCount: progressivePolicy.maxBoundaryCount,
    progressive: progressivePolicy,
    dataBinding,
    requestExecutionContext: options.requestExecutionContext,
  });

  if (session.progressive) state.lateEncodingSettled = session.progressive.lateEncodingSettled;

  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  let sessionDisposeStarted = false;
  let authoredFailureCleanupStarted = false;
  let shellTransaction: ProgressiveCaptureTransactionV1 | undefined;
  const disposeSession = (reason: unknown): void => {
    if (sessionDisposeStarted) return;

    sessionDisposeStarted = true;

    try {
      session.dispose(reason);
    } catch (cleanupError) {
      state.cleanupFailures.push(cleanupError);
    }
  };
  const onAbort = (): void => {
    rejectAbort(signal.reason);
    disposeSession(signal.reason);
  };

  signal.addEventListener("abort", onAbort, { once: true });

  try {
    installRequestApiScope(session);

    const production = Promise.resolve().then(async () => {
      signal.throwIfAborted();

      session.owner.assertActive();

      const rendered = await render(session);
      const progressive = session.progressive;

      if (progressive) state.progressiveSettled = progressive.settled;

      if (isRouteResponseResult(rendered) || isFilesystemCompositionFailure(rendered))
        return rendered;

      signal.throwIfAborted();

      session.owner.assertActive();

      if (!progressive)
        throw new RenderFault(
          "server-progressive-policy",
          "The selected session has no progressive source",
        );

      await progressive.whenShellReady();

      return rendered;
    });

    state.production = production;

    const rendered = await Promise.race([production, aborted]);

    signal.throwIfAborted();

    if (isRouteResponseResult(rendered)) {
      session.owner.assertActive();

      const progressive = session.progressive;

      if (!progressive)
        throw new RenderFault(
          "server-progressive-policy",
          "The selected session has no progressive source",
        );

      disposeSession(undefined);
      state.sessionRetirement = retireProgressiveSession(
        progressive.settled,
        options.nativeRequestUse.retired,
        signal,
        onAbort,
        disposeSession,
        state,
      );

      return rendered;
    }

    if (isFilesystemCompositionFailure(rendered)) {
      session.owner.assertActive();

      const failureProgressive = session.progressive;

      if (failureProgressive) {
        state.progressiveSettled = failureProgressive.settled;
        authoredFailureCleanupStarted = true;

        try {
          failureProgressive.cancel(rendered.error);
        } catch (cleanupError) {
          state.cleanupFailures.push(cleanupError);
        }
      }

      disposeSession(rendered.error);

      if (state.cleanupFailures.length > 0) {
        // The outer catch joins cleanup faults with the original authored cause.
        throw rendered.error;
      }

      return rendered;
    }

    session.owner.assertActive();

    const progressive = session.progressive;

    if (!progressive)
      throw new RenderFault(
        "server-progressive-policy",
        "The selected session has no progressive source",
      );

    projectServerMetadataHead(session, rendered.output);

    const shell = progressive.sealShell();
    const capture = createFilesystemProgressiveCapture(session, rendered.composition);
    const chain = {
      sequence: 0,
      previousDigest: "0".repeat(64),
    };
    const shellSourcePopulationCheck = rendered.prepareSourcePopulationCheck?.();
    const shellLayout = prepareServerStructuralOutput(shell.output);
    const captureShell = capture.captureShell(shell);

    shellTransaction = captureShell;
    const shellClosureBindings = readClosedClosureBindingsV1(captureShell.closureBindings);

    if (
      !shellClosureBindings ||
      !sameClosedClosureBindings(shellClosureBindings, options.closureBindings)
    )
      throw new RenderFault(
        "server-progressive-capture",
        "The actual shell capture differs from its admitted closure pair",
      );

    const shellFrame = progressiveShellFrame(
      shell,
      captureShell,
      session.identity,
      options.buildIdentity,
      options.renderIdentity,
      options.routeRequest,
      shellClosureBindings,
    );
    let shellText: string;

    try {
      shellText = canonicalProgressiveFrameTextBounded(shellFrame, progressivePolicy.maxFrameBytes);
    } catch (error) {
      if (error instanceof ProgressiveOutputSizeLimit)
        throw new RenderFault(
          "server-progressive-limit",
          "The progressive shell frame exceeded its resolved byte limit",
        );

      throw error;
    }

    const shellDigest = await digestProgressiveBytes(
      progressiveFrameDigestInput(chain.previousDigest, shellText),
    );

    signal.throwIfAborted();
    session.owner.assertActive();
    shellTransaction = progressiveFrameTransaction(
      captureShell,
      chain,
      1,
      shellDigest,
      shellSourcePopulationCheck,
    );
    const shellWire = progressiveFrameMarkup(shellFrame, shellText);
    const shellOutput = serializeOutput(
      shell.output,
      session.identity,
      progressivePolicy.maxQueuedBytes,
      shellLayout,
    );

    assertParsedOutput(shellOutput, "document");

    const html = assembleHydratedServerDocument(
      { identity: session.identity, html: shellOutput.html, resumeCarrier: "" },
      resumeAsset,
      {
        version: 2,
        mountPath,
        generatedAssets,
        closureBindings: shellClosureBindings,
      },
      shellWire,
    );

    requireProgressiveByteLimit(html, progressivePolicy.maxQueuedBytes);

    const initial: ProgressiveInitialFrameV1 = {
      kind: "frame",
      bytes: new TextEncoder().encode(html),
      transaction: shellTransaction,
    };
    const headers = new Headers(options.headers);

    if (!headers.has("content-type")) headers.set("content-type", "text/html; charset=utf-8");

    const response = options.nativeRequestUse.createProgressiveResponse(
      progressive.source,
      {
        maxBoundaryBytes: progressivePolicy.maxBoundaryBytes,
        maxQueuedBytes: progressivePolicy.maxQueuedBytes,
        maxQueuedEvents: progressivePolicy.maxQueuedEvents,
        initial,
        encode: (event) =>
          encodeProgressiveEvent(
            event,
            capture,
            chain,
            session.identity,
            progressivePolicy,
            rendered.prepareSourcePopulationCheck,
          ),
      },
      { headers, status: rendered.status ?? 200 },
    );

    state.sessionRetirement = retireProgressiveSession(
      progressive.settled,
      options.nativeRequestUse.retired,
      signal,
      onAbort,
      disposeSession,
      state,
    );

    return response;
  } catch (error) {
    const failure =
      error instanceof ProgressiveOutputSizeLimit
        ? new RenderFault(
            "server-progressive-limit",
            "The progressive initial document exceeded its resolved byte limit",
          )
        : error;

    if (shellTransaction) {
      try {
        shellTransaction.discard();
      } catch (cleanupError) {
        state.cleanupFailures.push(cleanupError);
      }
    }

    if (!authoredFailureCleanupStarted) {
      try {
        session.progressive?.cancel(failure);
      } catch (cleanupError) {
        state.cleanupFailures.push(cleanupError);
      }
    }

    disposeSession(failure);

    if (session.progressive) state.progressiveSettled = session.progressive.settled;

    try {
      signal.removeEventListener("abort", onAbort);
    } catch (cleanupError) {
      state.cleanupFailures.push(cleanupError);
    }

    const failures = [...state.cleanupFailures];

    if (failures.length)
      throw new AggregateError([failure, ...failures], "Progressive rendering and cleanup failed");

    throw failure;
  }
}

function retireProgressiveSession(
  progressiveSettled: Promise<void>,
  nativeRetired: Promise<void>,
  signal: AbortSignal,
  onAbort: () => void,
  dispose: (reason: unknown) => void,
  state: ProgressiveRouteProductionState,
): Promise<void> {
  const progressive = observeBufferedRouteWork(progressiveSettled);
  const native = observeBufferedRouteWork(nativeRetired);

  return Promise.all([progressive, native]).then(([progressiveOutcome, nativeOutcome]) => {
    try {
      signal.removeEventListener("abort", onAbort);
    } catch (cleanupError) {
      state.cleanupFailures.push(cleanupError);
    }

    const reason =
      progressiveOutcome.kind === "rejected"
        ? progressiveOutcome.reason
        : nativeOutcome.kind === "rejected"
          ? nativeOutcome.reason
          : undefined;

    dispose(reason);

    const failures = [...state.cleanupFailures];

    if (nativeOutcome.kind === "rejected") failures.push(nativeOutcome.reason);

    throwBufferedRetirementFailures(failures);
  });
}

function throwBufferedRetirementFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, "Buffered request retirement failed");
}

async function disposeAndRetireLifetime(
  lifetime: ServerRenderSessionLifetime,
  reason: unknown,
  failures: unknown[],
): Promise<void> {
  try {
    lifetime.dispose(reason);
  } catch (error) {
    failures.push(error);
  }

  let retirement: Promise<void>;

  try {
    retirement = lifetime.retire();
  } catch (error) {
    failures.push(error);

    return;
  }

  const outcome = await observeBufferedRouteWork(retirement);

  if (outcome.kind === "rejected") failures.push(outcome.reason);
}

async function cancelUnhandedProgressiveResponseBody(
  response: Response,
  reason: unknown,
): Promise<void> {
  if (!nativeResponseBodyGetter)
    throw new TypeError("The native Response body getter is unavailable");

  const body = nativeReflectApply(
    nativeResponseBodyGetter,
    response,
    [],
  ) as ReadableStream<Uint8Array> | null;

  if (body !== null) await nativeReflectApply(nativeReadableStreamCancel, body, [reason]);
}

function observeRequestPreflight(operation: RequestPreflightOperation): ObservedRequestPreflight {
  const resultOriginal = operation.result;
  const settledOriginal = operation.settled;
  const retiredOriginal = operation.retired;

  return {
    operation,
    resultOriginal,
    resultObservation: observeBufferedRouteWork(resultOriginal),
    settledObservation: observeBufferedRouteWork(settledOriginal),
    retiredObservation: observeBufferedRouteWork(retiredOriginal),
  };
}

function observeBufferedRouteWork<Output>(
  work: Promise<Output>,
): Promise<BufferedRouteWorkSettlement> {
  return work.then(
    (): BufferedRouteWorkSettlement => Object.freeze({ kind: "fulfilled" }),
    (reason: unknown): BufferedRouteWorkSettlement => Object.freeze({ kind: "rejected", reason }),
  );
}

type BufferedRouteValueSettlement<Output> =
  | { readonly kind: "fulfilled"; readonly value: Output }
  | { readonly kind: "rejected"; readonly reason: unknown };

function observeBufferedRouteValue<Output>(
  work: Promise<Output>,
): Promise<BufferedRouteValueSettlement<Output>> {
  return work.then(
    (value): BufferedRouteValueSettlement<Output> => Object.freeze({ kind: "fulfilled", value }),
    (reason: unknown): BufferedRouteValueSettlement<Output> =>
      Object.freeze({ kind: "rejected", reason }),
  );
}

async function cancelUnhandedRouteResponse(
  original: BufferedRouteValueSettlement<unknown>,
  forwarded: BufferedRouteValueSettlement<unknown>,
): Promise<void> {
  if (original.kind !== "fulfilled" || !isRouteResponseResult(original.value)) return;

  if (
    forwarded.kind === "fulfilled" &&
    isRouteResponseResult(forwarded.value) &&
    original.value.response === forwarded.value.response
  )
    return;

  const reason = forwarded.kind === "rejected" ? forwarded.reason : undefined;
  const cancellation = original.value.loadProduction.cancelUnhanded(
    original.value.response,
    reason,
  );

  if (cancellation) await cancellation;
}

async function produceBufferedStaticDocument(
  options: BufferedStaticDocumentOptions,
  state: BufferedStaticProductionState,
): Promise<BufferedStaticDocumentV1> {
  const generation = options.staticGeneration;
  const staticBootstrap = generation
    ? state.lifetime.createStaticRenderSession(options.identity, {
        projectPolicy: options.projectPolicy,
        maxBoundaryCount: options.maxBoundaryCount,
        executionContext: generation.executionContext.policyContext,
      })
    : undefined;
  let session = staticBootstrap
    ? undefined
    : state.lifetime.create(options.identity, {
        projectPolicy: options.projectPolicy,
        maxBoundaryCount: options.maxBoundaryCount,
        executionContext: options.executionContext,
      });
  const signal = staticBootstrap?.signal ?? session!.owner.signal;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const readerCancellations = new WeakMap<ReadableStreamDefaultReader<Uint8Array>, Promise<void>>();
  const bodyCancellations = new WeakMap<Response, Promise<void>>();
  let activeResponseReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancelResponseReader = (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    reason: unknown,
  ): Promise<void> => {
    const prior = readerCancellations.get(reader);

    if (prior) return prior;

    let operation: Promise<void>;

    try {
      operation = Promise.resolve(
        nativeReflectApply(nativeReadableStreamReaderCancel, reader, [
          reason,
        ]) as PromiseLike<void> | void,
      ).then(() => undefined);
    } catch (failure) {
      operation = Promise.reject(failure);
    }

    readerCancellations.set(reader, operation);
    state.cleanupOperations.push(operation);
    void operation.catch(() => undefined);
    return operation;
  };
  const cancelResponseBody = (response: Response, reason: unknown): Promise<void> => {
    const prior = bodyCancellations.get(response);

    if (prior) return prior;

    let operation: Promise<void>;

    try {
      if (!nativeResponseBodyGetter)
        throw new TypeError("Native Response body access is unavailable");

      const body = nativeReflectApply(
        nativeResponseBodyGetter,
        response,
        [],
      ) as ReadableStream<Uint8Array> | null;

      operation =
        body === null
          ? Promise.resolve()
          : Promise.resolve(
              nativeReflectApply(nativeReadableStreamCancel, body, [
                reason,
              ]) as PromiseLike<void> | void,
            );
    } catch (failure) {
      operation = Promise.reject(failure);
    }

    bodyCancellations.set(response, operation);
    state.cleanupOperations.push(operation);
    void operation.catch(() => undefined);
    return operation;
  };
  const onAbort = (): void => {
    rejectAbort(signal.reason);

    if (activeResponseReader) void cancelResponseReader(activeResponseReader, signal.reason);
  };
  let outcome: RenderOutcome<BufferedStaticDocumentV1>;
  let pendingRouteCapture: PendingRouteCarrier | undefined;
  let renderContext: StaticGenerationRenderContextV1 | undefined;

  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const production = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      let activeSession = session;

      if (staticBootstrap && generation) {
        let association: StaticCacheAssociation | null = null;
        let capturedEnvironment: ReturnType<NativeModuleRuntimeV1["captureStaticCacheAssociation"]>;
        const bootstrapped = await staticBootstrap.bootstrapDataBinding(async () => {
          const supplier = generation.dataBindingForGeneration;

          if (!supplier) return undefined;

          const context = Object.freeze({
            routeId: generation.routeId,
            params: generation.params,
            inputs: generation.inputs,
            scope: generation.nativeRuntime.staticCacheScopeFor(generation.executionContext.actual),
            signal: staticBootstrap.signal,
          });
          const original = Promise.resolve().then(() => supplier(context));

          state.supplier = original;
          const supplied = await original;

          if (supplied === undefined)
            throw new TypeError("The configured generation supplier returned undefined");

          const binding = snapshotStaticGenerationBinding(supplied);

          association = binding.staticCache;

          return binding.data;
        });

        activeSession = bootstrapped.session;
        session = activeSession;
        capturedEnvironment = generation.nativeRuntime.captureStaticCacheAssociation(
          generation.executionContext.actual,
          activeSession.owner,
          association,
        );
        renderContext = Object.freeze({
          signal: activeSession.owner.signal,
          assertCurrent() {
            signal.throwIfAborted();
            activeSession!.owner.assertActive();
            generation.nativeRuntime.assertCurrentStaticCacheAssociation(
              generation.executionContext.actual,
              activeSession!.owner,
              association,
              capturedEnvironment,
            );
          },
        });
        renderContext.assertCurrent();
        installRequestApiScope(activeSession);
        renderContext.assertCurrent();
      }

      if (!activeSession) throw new TypeError("The static render has no completed Owner bootstrap");
      activeSession.owner.assertActive();
      renderContext?.assertCurrent();

      const rendered = await options.render(activeSession, renderContext);

      if (isStaticGenerationTerminalResponseSource(rendered.production)) {
        const terminal = await readStaticGenerationTerminalResponse(
          rendered.production,
          signal,
          () => {
            signal.throwIfAborted();
            activeSession!.owner.assertActive();
            renderContext?.assertCurrent();
          },
          cancelResponseReader,
          cancelResponseBody,
          state.cleanupFailures,
          (reader) => {
            activeResponseReader = reader;
          },
        );

        signal.throwIfAborted();
        activeSession.owner.assertActive();
        renderContext?.assertCurrent();
        await activeSession.settleBoundaries();
        signal.throwIfAborted();
        activeSession.owner.assertActive();
        renderContext?.assertCurrent();
        return Object.freeze({ ...rendered, production: terminal });
      }

      renderContext?.assertCurrent();

      await activeSession.settleBoundaries();
      renderContext?.assertCurrent();

      return Object.freeze({
        production: rendered.production,
        literalTags: rendered.literalTags,
        dynamicTags: rendered.dynamicTags,
      });
    });

    state.production = production;

    const rendered = await Promise.race([production, aborted]);

    signal.throwIfAborted();
    session?.owner.assertActive();
    renderContext?.assertCurrent();

    const tags = staticGenerationTags(rendered.literalTags, rendered.dynamicTags, () => {
      signal.throwIfAborted();
      session!.owner.assertActive();
      renderContext?.assertCurrent();
    });

    if ("kind" in rendered.production && rendered.production.kind === "terminal-response") {
      outcome = { output: Object.freeze({ ...rendered.production, tags }) };
    } else {
      projectServerMetadataHead(session!, rendered.production.output);

      const output = serializeOutput(rendered.production.output, session!.identity);

      assertParsedOutput(output, "document");
      signal.throwIfAborted();
      renderContext?.assertCurrent();

      if (options.staticResume) {
        const selected = options.staticResume;
        const routeCapture = captureStaticRouteCarrier(session!, rendered.production.composition, {
          ...selected,
          maxBoundaryCount: options.maxBoundaryCount,
          prepareSourcePopulationCheck: rendered.production.prepareSourcePopulationCheck,
        });

        pendingRouteCapture = routeCapture;
        signal.throwIfAborted();
        renderContext?.assertCurrent();

        const html = assembleHydratedServerDocument(
          {
            identity: session!.identity,
            html: output.html,
            resumeCarrier: routeCapture.resumeCarrier,
          },
          selected.resumeAsset,
          {
            version: 2,
            mountPath: selected.binding.mountPath,
            generatedAssets: selected.generatedAssets,
            closureBindings: routeCapture.closureBindings,
          },
        );

        signal.throwIfAborted();
        renderContext?.assertCurrent();

        const preparedOutcome = { output: Object.freeze({ html, tags }) };

        publishPendingRouteCapture(routeCapture, state, preparedOutcome);
        pendingRouteCapture = undefined;
        outcome = preparedOutcome;
      } else {
        const html = assembleStaticServerDocument(output.html);

        signal.throwIfAborted();
        renderContext?.assertCurrent();

        outcome = { output: Object.freeze({ html, tags }) };
      }
    }
  } catch (error) {
    let failure = error;

    if (pendingRouteCapture && state.publishedOutcome === undefined) {
      try {
        pendingRouteCapture.capture.discard();
      } catch (cleanupError) {
        failure = new AggregateError(
          [error, cleanupError],
          "Static route capture and discard failed",
        );
      }
    }

    outcome = { error: failure };
  }

  try {
    signal.removeEventListener("abort", onAbort);
  } catch (cleanupError) {
    state.cleanupFailures.push(cleanupError);
    outcome = { error: cleanupError };
  }

  try {
    state.lifetime.dispose("error" in outcome ? outcome.error : undefined);
  } catch (cleanupError) {
    if ("error" in outcome)
      throw new AggregateError(
        [outcome.error, cleanupError],
        "Static rendering and cleanup failed",
      );

    throw cleanupError;
  }

  if ("error" in outcome) throw outcome.error;

  return outcome.output;
}

function assembleStaticServerDocument(html: string): string {
  const source = documentDoctype + html;
  const document = parse(source, { sourceCodeLocationInfo: true });
  const roots = document.childNodes.filter(
    (node): node is DefaultTreeAdapterTypes.Element =>
      "tagName" in node && node.tagName === "html" && node.namespaceURI === htmlNamespace,
  );

  if (roots.length !== 1)
    return outputFault("A static document must contain exactly one HTML root");

  if (countResumeCarriers(document.childNodes) !== 0)
    return outputFault("A static document cannot contain a resume carrier");

  const expected = document.childNodes
    .filter((node) => node.nodeName !== "#documentType")
    .map(parsedNode);
  const assembled = parse(source);
  const actual = assembled.childNodes
    .filter((node) => node.nodeName !== "#documentType")
    .map(parsedNode);

  if (!sameRenderedTree(expected, actual))
    return outputFault("Static document serialization changed the authored native tree");

  return source;
}

async function produceBufferedRouteDocument(
  options: BufferedRouteDocumentOptions,
  state: BufferedRouteProductionState,
): Promise<BufferedRouteDocumentResult> {
  const { identity, resumeAsset, mountPath, generatedAssets, render } = options;

  options.signal?.throwIfAborted();

  const session = state.lifetime.create(identity, {
    projectPolicy: options.projectPolicy,
    maxBoundaryCount: options.maxBoundaryCount,
    dataBinding: options.dataBinding,
    requestExecutionContext: options.requestExecutionContext,
    executionContext: options.executionContext,
  });
  const signal = options.signal ?? session.owner.signal;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => rejectAbort!(signal.reason);
  let outcome: RenderOutcome<BufferedRouteDocumentResult>;
  let pendingRouteCapture: PendingRouteCarrier | undefined;

  signal.addEventListener("abort", onAbort, { once: true });

  try {
    installRequestApiScope(session);

    const production = Promise.resolve().then(async () => {
      signal.throwIfAborted();

      session.owner.assertActive();

      const rendered = await render(session);

      if (isRouteResponseResult(rendered) || isFilesystemCompositionFailure(rendered))
        return rendered;

      await session.settleBoundaries();

      return rendered;
    });

    state.production = production;

    const rendered = await Promise.race([production, aborted]);

    signal.throwIfAborted();

    session.owner.assertActive();

    if (isRouteResponseResult(rendered) || isFilesystemCompositionFailure(rendered)) {
      outcome = { output: rendered };
    } else {
      projectServerMetadataHead(session, rendered.output);

      const output = serializeOutput(rendered.output, session.identity);

      assertParsedOutput(output, "document");
      signal.throwIfAborted();

      const routeCapture = captureRouteCarrier(session, rendered.composition, {
        buildIdentity: options.buildIdentity,
        renderIdentity: options.renderIdentity,
        maxBoundaryCount: options.maxBoundaryCount,
        request: options.routeRequest,
        closureBindings: options.closureBindings,
        prepareSourcePopulationCheck: rendered.prepareSourcePopulationCheck,
      });

      pendingRouteCapture = routeCapture;

      signal.throwIfAborted();

      const html = assembleHydratedServerDocument(
        {
          identity: session.identity,
          html: output.html,
          resumeCarrier: routeCapture.resumeCarrier,
        },
        resumeAsset,
        {
          version: 2,
          mountPath,
          generatedAssets,
          closureBindings: routeCapture.closureBindings,
        },
      );

      signal.throwIfAborted();

      const preparedOutcome = {
        output: Object.freeze({
          html,
          ...(rendered.status === undefined ? {} : { status: rendered.status }),
        }),
      };

      publishPendingRouteCapture(routeCapture, state, preparedOutcome);
      pendingRouteCapture = undefined;
      outcome = preparedOutcome;
    }
  } catch (error) {
    let failure = error;

    if (pendingRouteCapture && state.publishedOutcome === undefined) {
      try {
        pendingRouteCapture.capture.discard();
      } catch (cleanupError) {
        failure = new AggregateError([error, cleanupError], "Route capture and discard failed");
      }
    }

    outcome = { error: failure };
  }

  try {
    signal.removeEventListener("abort", onAbort);
  } catch (cleanupError) {
    state.cleanupFailures.push(cleanupError);
    outcome = { error: cleanupError };
  }

  try {
    state.lifetime.dispose("error" in outcome ? outcome.error : undefined);
  } catch (cleanupError) {
    if ("error" in outcome)
      throw new AggregateError(
        [outcome.error, cleanupError],
        "Server rendering and cleanup failed",
      );

    throw cleanupError;
  }

  if ("error" in outcome) throw outcome.error;

  return outcome.output;
}

function installRequestApiScope(session: ServerRenderSession): void {
  const scope = createRequestApiScope(session.owner.signal);

  try {
    session.setApiScope(scope);
  } catch (error) {
    try {
      scope.dispose(error);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Server request API scope installation failed",
      );
    }

    throw error;
  }
}

/** Assemble the hydrated document at the parsed authored body's actual end tag. */
export function assembleHydratedServerDocument(
  output: BufferedServerRender,
  resumeAsset: string,
  deployment: ResumeDeploymentBinding,
  progressiveFrame?: string,
): string {
  const progressive = progressiveFrame !== undefined;

  if (progressive && output.resumeCarrier !== "")
    return outputFault("A progressive document cannot carry the complete route carrier");

  const baseURL = "https://hesperia.invalid";
  const { mountPath, generatedAssets } = deployment;
  const generatedRoot = generatedAssets.root;
  const rootURL = generatedRoot.kind === "path" ? generatedRoot.pathname : generatedRoot.href;
  const assetPrefix = "/assets/";

  if (
    !resumeAsset.startsWith(assetPrefix) ||
    resumeAsset.length === assetPrefix.length ||
    resumeAsset.includes("?") ||
    resumeAsset.includes("#") ||
    !rootURL.endsWith("/")
  )
    return outputFault(
      "The resume module must be a selected generated asset under its resolved root",
    );

  const resumeAssetURL = `${rootURL}${resumeAsset.slice(1)}`;
  const resumeURL =
    generatedRoot.kind === "path" ? new URL(resumeAssetURL, baseURL) : new URL(resumeAssetURL);

  if (generatedRoot.kind === "path") {
    if (
      !resumeAssetURL.startsWith("/") ||
      resumeAssetURL.startsWith("//") ||
      resumeURL.origin !== baseURL ||
      resumeURL.pathname !== resumeAssetURL ||
      resumeURL.search ||
      resumeURL.hash
    )
      return outputFault("The resume module must use its canonical resolved asset pathname");
  } else if (
    resumeURL.href !== resumeAssetURL ||
    (resumeURL.protocol !== "http:" && resumeURL.protocol !== "https:") ||
    resumeURL.origin !== new URL(generatedRoot.href).origin ||
    resumeURL.search ||
    resumeURL.hash
  )
    return outputFault("The resume module must use its canonical resolved asset URL");

  const source = documentDoctype + output.html;
  const document = parse(source, { sourceCodeLocationInfo: true });
  const root = document.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      "tagName" in node && node.tagName === "html" && node.namespaceURI === htmlNamespace,
  );

  if (countResumeCarriers(document.childNodes) !== 0)
    return outputFault("The authored document already contains a resume carrier");

  const body = root?.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      "tagName" in node && node.tagName === "body" && node.namespaceURI === htmlNamespace,
  );
  const insertion = body?.sourceCodeLocation?.endTag?.startOffset;

  if (!body || insertion === undefined)
    return outputFault("A server document must contain the authored body end tag");

  const deploymentText = JSON.stringify({
    version: 2,
    responseIdentity: output.identity,
    mountPath,
    generatedAssets,
    closureBindings: deployment.closureBindings,
  });
  const resumeScript = [
    `<script type="module" src="${escapeAttribute(resumeAssetURL)}"`,
    ...(progressive ? [" async"] : []),
    ` crossorigin="${generatedAssets.moduleCredentials}"`,
    ` data-hesperia-resume-entry="${escapeAttribute(output.identity)}"`,
    ` data-hesperia-resume-deployment="${escapeAttribute(deploymentText)}"`,
    "></script>",
  ].join("");
  const carrier = progressive ? "" : output.resumeCarrier;
  const transport = carrier + resumeScript + (progressiveFrame ?? "");
  const fragment = parseFragment(body, transport, {});

  for (const node of fragment.childNodes) defaultTreeAdapter.appendChild(body, node);

  const complete = source.slice(0, insertion) + transport + source.slice(insertion);
  const expected = document.childNodes
    .filter((node) => node.nodeName !== "#documentType")
    .map(parsedNode);
  const assembled = parse(complete);
  const actual = assembled.childNodes
    .filter((node) => node.nodeName !== "#documentType")
    .map(parsedNode);

  if (!sameRenderedTree(expected, actual))
    return outputFault("Document transport insertion changed the authored native tree");

  if (countResumeCarriers(assembled.childNodes) !== (progressive ? 0 : 1))
    return outputFault(
      progressive
        ? "A progressive document cannot contain the complete route carrier"
        : "The assembled document must contain exactly one resume carrier",
    );

  return complete;
}

function serializeOutput(
  value: Rendered,
  identity: string,
  maximumBytes?: number,
  preparedLayout?: ServerStructuralOutputProjection,
): SerializedOutput {
  const nativeLayout = preparedLayout ?? prepareServerStructuralOutput(value);

  if (!Object.is(nativeLayout.source, value))
    return outputFault("A prepared native layout belongs to another actual output");

  const active = new Set<object>();
  const keys = new Set<string>();
  const bounded = (output: SerializedOutput): SerializedOutput => {
    if (maximumBytes !== undefined) requireProgressiveByteLimit(output.html, maximumBytes);

    return output;
  };

  const keyOf = (value: unknown): string | undefined => {
    if (value === undefined) return undefined;

    if (
      typeof value !== "string" ||
      !value ||
      /[<>\s]|--|-$/u.test(value) ||
      value.includes("\u0000")
    )
      return outputFault("Invalid native resume key");

    let address: unknown;

    try {
      address = JSON.parse(decodeURIComponent(value));
    } catch {
      return outputFault("Invalid native resume address");
    }

    if (
      !Array.isArray(address) ||
      address.length !== 3 ||
      !address.every((part: unknown) => typeof part === "string") ||
      address[0] !== identity
    )
      return outputFault("Native resume address belongs to a different response");

    const canonical = encodeURIComponent(JSON.stringify(address)).replace(
      /[!'()*-]/gu,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );

    if (canonical !== value) return outputFault("Native resume address is not canonical");

    if (keys.has(value)) return outputFault("A native resume address occurs more than once");

    keys.add(value);

    return value;
  };

  const visit = (value: unknown, context?: ElementContext): SerializedOutput => {
    if (value === null || value === undefined || typeof value === "boolean")
      return { html: "", nodes: [] };

    if (typeof value === "string" || typeof value === "number") {
      const text = String(value);

      return bounded({
        html: serializeText(text, context),
        nodes: text ? [{ type: "text", value: text }] : [],
      });
    }

    if (typeof value !== "object") return outputFault("Unsupported native child value");

    if (active.has(value)) return outputFault("Native output contains a cycle");

    active.add(value);

    try {
      if (Array.isArray(value)) return children(value, context);

      const properties = dataProperties(value);
      const key = keyOf(properties.key);

      if (properties.type === "text") {
        if (typeof properties.value !== "string")
          return outputFault("Invalid native text operation");

        const text = visit(properties.value, context);

        return key === undefined ? text : range("text", key, text, maximumBytes);
      }

      if (properties.type === "child") {
        if (!Array.isArray(properties.children))
          return outputFault("Invalid native child operation");

        const output = children(properties.children, context);

        return key === undefined ? output : range("child", key, output, maximumBytes);
      }

      if (properties.type !== "element")
        return outputFault("Expected an explicit native element, text, or child operation");

      const tag = properties.tag;
      const namespace = properties.namespace ?? htmlNamespace;

      if (
        typeof tag !== "string" ||
        !/^[A-Za-z][A-Za-z0-9:._-]*$/u.test(tag) ||
        typeof namespace !== "string"
      )
        return outputFault("Invalid native element name or namespace");

      if (!Array.isArray(properties.children))
        return outputFault("Invalid native element children");

      const element: ElementContext = {
        tag: namespace === htmlNamespace ? tag.toLowerCase() : tag,
        namespace,
      };
      const attributes = serializeAttributes(properties.attributes, element, key, maximumBytes);
      const content = children(properties.children, element);
      const isHTMLTemplate = namespace === htmlNamespace && element.tag === "template";
      const node: HtmlNode = {
        type: "element",
        ...element,
        attributes: attributes.values,
        children: isHTMLTemplate ? [] : content.nodes,
        ...(isHTMLTemplate ? { templateContent: content.nodes } : {}),
      };
      const start = `<${element.tag}${attributes.html}>`;

      if (namespace === htmlNamespace && voidElements.has(element.tag)) {
        if (content.html)
          return outputFault(`Void element ${element.tag} cannot carry native children`);

        return bounded({ html: start, nodes: [node] });
      }

      const preserveNewline =
        namespace === htmlNamespace &&
        ["pre", "listing", "textarea"].includes(element.tag) &&
        content.html.startsWith("\n");

      return bounded({
        html: `${start}${preserveNewline ? "\n" : ""}${content.html}</${element.tag}>`,
        nodes: [node],
      });
    } finally {
      active.delete(value);
    }
  };

  const children = (values: readonly unknown[], context?: ElementContext): SerializedOutput => {
    let html = "";
    const nodes: HtmlNode[] = [];

    for (const value of values) {
      const child = visit(value, context);

      html += child.html;

      if (maximumBytes !== undefined) requireProgressiveByteLimit(html, maximumBytes);

      for (const node of child.nodes) appendNode(nodes, node);
    }

    return bounded({ html, nodes });
  };

  const serialized = visit(nativeLayout.output);

  return { ...serialized, nativeLayout };
}

function serializeAttributes(
  input: unknown,
  element: ElementContext,
  key: string | undefined,
  maximumBytes?: number,
): { readonly html: string; readonly values: readonly (readonly [string, string])[] } {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return outputFault("Invalid native element attributes");

  const attributes = new Map<string, string>();

  for (const [original, value] of Object.entries(dataProperties(input))) {
    const alias =
      original === "className"
        ? "class"
        : element.namespace === htmlNamespace &&
            original === "htmlFor" &&
            ["label", "output"].includes(element.tag)
          ? "for"
          : original;
    const name = element.namespace === htmlNamespace ? alias.toLowerCase() : alias;

    // This boundary intentionally rejects C0 and DEL, including non-whitespace controls.
    // oxlint-disable-next-line no-control-regex
    if (!name || /[\s\u0000-\u001f\u007f"'<>/=]/u.test(name))
      return outputFault("Invalid native attribute name");

    if (name === "data-hesperia-key")
      return outputFault("An authored attribute cannot replace a generated native address");

    if (["checked", "selected", "muted"].includes(name)) {
      if (value) attributes.set(name, "");

      continue;
    }

    if (name.startsWith("aria-") && typeof value === "boolean") {
      attributes.set(name, String(value));

      continue;
    }

    if (name !== "value" && (value === null || value === undefined || value === false)) continue;

    if (
      name === "value" &&
      element.namespace === htmlNamespace &&
      ["select", "textarea", "output"].includes(element.tag)
    )
      return outputFault(
        `Native ${element.tag}.value requires a qualified control-content operation`,
      );

    const normalized = name === "value" ? (value ?? "") : value === true ? "" : value;

    if (!["string", "number", "boolean", "bigint"].includes(typeof normalized))
      return outputFault(`Unsupported native attribute value for ${name}`);

    attributes.set(name, String(normalized));
  }

  if (key !== undefined) attributes.set("data-hesperia-key", key);

  const values = [...attributes].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  let html = "";

  for (const [name, value] of values) html += ` ${name}="${escapeAttribute(value)}"`;

  if (maximumBytes !== undefined) requireProgressiveByteLimit(html, maximumBytes);

  return { html, values };
}

function dataProperties(value: object): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;

    if (typeof key !== "string" || !("value" in descriptor))
      return outputFault("Native operations require own data properties");

    result[key] = descriptor.value;
  }

  return result;
}

function range(
  kind: "text" | "child",
  key: string,
  output: SerializedOutput,
  maximumBytes?: number,
): SerializedOutput {
  const start = `hesperia:${kind}:${key}`;
  const end = `/hesperia:${kind}:${key}`;
  const result = {
    html: `<!--${start}-->${output.html}<!--${end}-->`,
    nodes: [
      { type: "comment" as const, value: start },
      ...output.nodes,
      { type: "comment" as const, value: end },
    ],
  };

  if (maximumBytes !== undefined) requireProgressiveByteLimit(result.html, maximumBytes);

  return result;
}

function serializeText(value: string, context: ElementContext | undefined): string {
  assertRepresentableText(value);

  if (context?.namespace === htmlNamespace && rawTextElements.has(context.tag)) return value;

  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

function escapeAttribute(value: string): string {
  return serializeText(value, undefined).replaceAll('"', "&quot;");
}

function assertRepresentableText(value: string): void {
  if (value.includes("\u0000") || !value.isWellFormed())
    outputFault("Native text cannot roundtrip through HTML parsing and UTF-8");
}

function appendNode(nodes: HtmlNode[], node: HtmlNode): void {
  const previous = nodes.at(-1);

  if (node.type === "text" && previous?.type === "text") previous.value += node.value;
  else nodes.push(node);
}

function parsedNode(node: DefaultTreeAdapterTypes.ChildNode): HtmlNode {
  if (node.nodeName === "#text")
    return { type: "text", value: (node as DefaultTreeAdapterTypes.TextNode).value };

  if (node.nodeName === "#comment")
    return { type: "comment", value: (node as DefaultTreeAdapterTypes.CommentNode).data };

  if (!("tagName" in node)) return outputFault("Unexpected HTML parser node");

  let templateContent: HtmlNode[] | undefined;

  if (node.namespaceURI === htmlNamespace && node.tagName === "template") {
    const template = node as DefaultTreeAdapterTypes.Element & {
      readonly content?: { readonly childNodes: readonly DefaultTreeAdapterTypes.ChildNode[] };
    };

    if (!template.content) return outputFault("The HTML parser omitted template.content");

    templateContent = template.content.childNodes.map(parsedNode);
  }

  return {
    type: "element",
    tag: node.tagName,
    namespace: node.namespaceURI,
    attributes: node.attrs
      .map((attribute): readonly [string, string] => [
        attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name,
        attribute.value,
      ])
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    children: node.childNodes.map(parsedNode),
    ...(templateContent === undefined ? {} : { templateContent }),
  };
}

function countResumeCarriers(nodes: readonly DefaultTreeAdapterTypes.ChildNode[]): number {
  let count = 0;

  for (const node of nodes) {
    if (!("tagName" in node)) continue;

    if (
      node.tagName === "script" &&
      node.attrs.some(
        (attribute) =>
          attribute.namespace === undefined &&
          attribute.name === "type" &&
          (node.namespaceURI === htmlNamespace
            ? attribute.value.replace(/[A-Z]/gu, (character) =>
                String.fromCharCode(character.charCodeAt(0) + 0x20),
              ) === "application/json"
            : attribute.value === "application/json"),
      ) &&
      node.attrs.some(
        (attribute) =>
          attribute.namespace === undefined && attribute.name === "data-hesperia-resume",
      )
    )
      count++;

    count += countResumeCarriers(node.childNodes);
  }

  return count;
}

interface ParsedNativeRangeEndpoint {
  readonly parent: object;
  readonly parentKey: string | null;
  readonly parentPath: readonly (number | "content")[];
}

interface ParsedNativeRangePath {
  readonly key: string;
  readonly parentKey: string | null;
  readonly parentPath?: readonly (number | "content")[];
}

interface ParsedNativeRangeContainer {
  readonly parentKey: string | null;
  readonly parentPath: readonly (number | "content")[];
  index: number;
  previousText: boolean;
}

function parsedNativeRangePaths(
  nodes: readonly DefaultTreeAdapterTypes.ChildNode[],
  root: object,
  keys: readonly string[],
): readonly ParsedNativeRangePath[] {
  const expected = new Set(keys);
  const endpoints = new Map<
    string,
    { start?: ParsedNativeRangeEndpoint; end?: ParsedNativeRangeEndpoint }
  >();
  const observedKeys: string[] = [];

  if (expected.size !== keys.length)
    throw new RenderFault(
      "server-progressive-output",
      "The Host segment address list contains duplicates",
    );

  for (const key of expected) endpoints.set(key, {});

  const visit = (
    children: readonly DefaultTreeAdapterTypes.ChildNode[],
    parent: object,
    parentKey: string | null,
    parentPath: readonly (number | "content")[],
  ): void => {
    let current: ParsedNativeRangeContainer = {
      parentKey,
      parentPath,
      index: 0,
      previousText: false,
    };
    const ranges: {
      readonly key: string;
      readonly outer: ParsedNativeRangeContainer;
      readonly inner: ParsedNativeRangeContainer;
      readonly endpoint: ParsedNativeRangeEndpoint;
    }[] = [];

    for (const node of children) {
      if (node.nodeName === "#comment") {
        const comment = node as DefaultTreeAdapterTypes.CommentNode;
        const childStart = "hesperia:child:";
        const childEnd = "/hesperia:child:";

        if (comment.data.startsWith(childStart)) {
          const key = comment.data.slice(childStart.length);
          const endpoint: ParsedNativeRangeEndpoint = Object.freeze({
            parent,
            parentKey: current.parentKey,
            parentPath: Object.freeze([...current.parentPath]),
          });
          const pair = expected.has(key) ? endpoints.get(key)! : undefined;

          if (pair?.start)
            throw new RenderFault(
              "server-progressive-output",
              "A parsed native segment start address occurs more than once",
            );

          if (pair) {
            observedKeys.push(key);
            endpoints.set(key, { ...pair, start: endpoint });
          }

          const outer = current;

          outer.index++;
          outer.previousText = false;
          const inner: ParsedNativeRangeContainer = {
            parentKey: key,
            parentPath: [],
            index: 0,
            previousText: false,
          };

          ranges.push({ key, outer, inner, endpoint });
          current = inner;

          continue;
        }

        if (comment.data.startsWith(childEnd)) {
          const key = comment.data.slice(childEnd.length);
          const range = ranges.pop();

          if (!range || range.key !== key)
            throw new RenderFault(
              "server-progressive-output",
              "Parsed native range markers are not properly nested",
            );

          const pair = expected.has(key) ? endpoints.get(key)! : undefined;

          if (pair?.end)
            throw new RenderFault(
              "server-progressive-output",
              "A parsed native segment end address occurs more than once",
            );

          if (pair) endpoints.set(key, { ...pair, end: range.endpoint });

          range.outer.index += range.inner.index + 1;
          range.outer.previousText = false;
          current = range.outer;

          continue;
        }

        current.index++;
        current.previousText = false;

        continue;
      }

      if (node.nodeName === "#text") {
        const value = (node as DefaultTreeAdapterTypes.TextNode).value;

        if (value && !current.previousText) current.index++;

        current.previousText = Boolean(value);

        continue;
      }

      if (!("tagName" in node)) continue;

      const element = node as DefaultTreeAdapterTypes.Element;
      const ownKey = element.attrs.find(
        (attribute) => attribute.namespace === undefined && attribute.name === "data-hesperia-key",
      )?.value;
      const childParentKey = ownKey ?? current.parentKey;
      const childParentPath = ownKey ? [] : [...current.parentPath, current.index];

      current.index++;
      current.previousText = false;

      visit(element.childNodes, element, childParentKey, childParentPath);

      if (element.namespaceURI === htmlNamespace && element.tagName === "template") {
        const template = element as DefaultTreeAdapterTypes.Element & {
          readonly content?: {
            readonly childNodes: readonly DefaultTreeAdapterTypes.ChildNode[];
          };
        };

        if (!template.content)
          throw new RenderFault(
            "server-progressive-output",
            "The HTML parser omitted template.content while resolving segment paths",
          );

        visit(template.content.childNodes, template.content, childParentKey, [
          ...childParentPath,
          "content",
        ]);
      }
    }

    if (ranges.length)
      throw new RenderFault(
        "server-progressive-output",
        "A parsed native range has no closing marker",
      );
  };

  visit(nodes, root, null, []);

  if (observedKeys.length !== expected.size)
    throw new RenderFault(
      "server-progressive-output",
      "The strict parsed output omitted a Host segment address",
    );

  return observedKeys.map((key) => {
    const pair = endpoints.get(key);

    if (
      !pair?.start ||
      !pair.end ||
      pair.start.parent !== pair.end.parent ||
      pair.start.parentKey !== pair.end.parentKey ||
      pair.start.parentPath.length !== pair.end.parentPath.length ||
      pair.start.parentPath.some((part, index) => part !== pair.end!.parentPath[index])
    )
      throw new RenderFault(
        "server-progressive-output",
        "A parsed native segment does not have one exact physical parent",
      );

    return Object.freeze({
      key,
      parentKey: pair.start.parentKey,
      ...(pair.start.parentPath.length ? { parentPath: pair.start.parentPath } : {}),
    });
  });
}

function assertParsedOutput(output: SerializedOutput, format: "document" | "fragment"): void {
  const parsed =
    format === "document"
      ? parse(documentDoctype + output.html)
      : parseFragment(defaultTreeAdapter.createElement("body", htmlNamespace, []), output.html, {});
  const parsedChildren = parsed.childNodes.filter((node) => node.nodeName !== "#documentType");
  const nodes = parsedChildren.map(parsedNode);

  if (!sameRenderedTree(output.nodes, nodes))
    outputFault("HTML parsing changed native output or its resume markers");

  if (output.nativeLayout)
    completeServerStructuralOutput(
      output.nativeLayout,
      parsedNativeRangePaths(parsedChildren, parsed, output.nativeLayout.segmentKeys),
    );
}

function captureCarrier(session: ServerRenderSession, snapshot: ServerResumeRecord): string {
  if (snapshot.version !== 1 || snapshot.identity !== session.identity)
    return outputFault("The completed capture does not match its response session");

  const preflight = (record: ServerResumeRecord): void => {
    if (
      record.graph.requiredTransfer !== undefined ||
      record.graph.objects.some(
        (entry) => entry.type === "native-reference" || entry.type === "render-reference",
      )
    )
      preflightOrdinaryServerResumeGraph(record.graph, record.identity);
    else decodeResumeGraph(record.graph);
  };

  preflight(snapshot);

  const json = JSON.stringify(snapshot);
  const restored: ServerResumeRecord = JSON.parse(json);

  if (snapshot.graph.requiredTransfer !== undefined) {
    const { requiredTransfer: originalTransfer, ...originalGraph } = snapshot.graph;
    const { requiredTransfer: restoredTransfer, ...restoredGraph } = restored.graph;

    if (
      !sameCapturedWire(
        { ...snapshot, graph: originalGraph },
        { ...restored, graph: restoredGraph },
      ) ||
      JSON.stringify(originalTransfer) !== JSON.stringify(restoredTransfer)
    )
      return outputFault("The completed capture changed during JSON transport");
  } else if (!sameCapturedWire(snapshot, restored)) {
    return outputFault("The completed capture changed during JSON transport");
  }

  preflight(restored);

  return serializeCarrierJSON(json);
}

function captureRouteCarrier(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
  expected: {
    readonly buildIdentity: string;
    readonly renderIdentity: string;
    readonly maxBoundaryCount: number;
    readonly request: BufferedRouteDocumentOptions["routeRequest"];
    readonly staticResumeBinding?: StaticRouteResumeBindingV1;
    readonly closureBindings: ClosedClosureBindingsV1;
    readonly prepareSourcePopulationCheck?: PrepareSourcePopulationCheck;
  },
): PendingRouteCarrier {
  if (!Number.isSafeInteger(expected.maxBoundaryCount) || expected.maxBoundaryCount < 1)
    return outputFault("The complete route capture has no explicit finite boundary limit");

  const sourcePopulationCheck = expected.prepareSourcePopulationCheck?.();
  const capture = prepareFilesystemResumeCapture(session, composition);

  try {
    const carrier = capture.carrier;
    const json = JSON.stringify(carrier);

    if (json === undefined)
      return outputFault("The complete route capture is not JSON serializable");

    const restored: FilesystemResumeCarrier = JSON.parse(json);

    if (!sameCapturedWire(carrier, restored))
      return outputFault("The completed route capture changed during JSON transport");

    const preflightExpected = {
      buildIdentity: expected.buildIdentity,
      renderIdentity: expected.renderIdentity,
      maxBoundaryCount: expected.maxBoundaryCount,
      closureBindings: expected.closureBindings,
    };
    const checked = expected.staticResumeBinding
      ? preflightStaticRouteResumeCapture(json, {
          ...preflightExpected,
          binding: expected.staticResumeBinding,
        })
      : preflightRouteResumeCarrier(json, preflightExpected);

    if (!sameRenderedTree(checked, restored))
      return outputFault("Complete route preflight changed the captured carrier");

    if (checked.version !== 3 || checked.responseIdentity !== session.identity)
      return outputFault(
        "The complete route capture does not match its selected response identity",
      );

    const closureBindings = readClosedClosureBindingsV1(checked.closureBindings);

    if (!closureBindings || !sameClosedClosureBindings(closureBindings, expected.closureBindings))
      return outputFault("The complete route capture differs from its admitted closure pair");

    const expectedRequestJSON = JSON.stringify(
      expected.staticResumeBinding === undefined
        ? expected.request
        : {
            kind: "static-variant",
            ...expected.staticResumeBinding,
            buildIdentity: expected.buildIdentity,
            renderIdentity: expected.renderIdentity,
            closureBindings: expected.closureBindings,
          },
    );

    if (
      expectedRequestJSON === undefined ||
      !sameRenderedTree(checked.request, JSON.parse(expectedRequestJSON))
    )
      return outputFault("The complete route capture does not match its selected route request");

    return {
      resumeCarrier: serializeCarrierJSON(json),
      closureBindings,
      capture,
      ...(sourcePopulationCheck ? { sourcePopulationCheck } : {}),
    };
  } catch (error) {
    try {
      capture.discard();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Route capture preparation and discard failed",
      );
    }

    throw error;
  }
}

function captureStaticRouteCarrier(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
  expected: {
    readonly binding: StaticRouteResumeBindingV1;
    readonly buildIdentity: string;
    readonly renderIdentity: string;
    readonly maxBoundaryCount: number;
    readonly request: BufferedRouteDocumentOptions["routeRequest"];
    readonly closureBindings: ClosedClosureBindingsV1;
    readonly prepareSourcePopulationCheck?: PrepareSourcePopulationCheck;
  },
): PendingRouteCarrier {
  const pending = captureRouteCarrier(session, composition, {
    ...expected,
    staticResumeBinding: expected.binding,
  });

  try {
    const json = JSON.stringify({
      kind: "hesperia-static-route-adoption",
      version: 2,
      binding: expected.binding,
      route: pending.capture.carrier,
    });

    if (json === undefined) return outputFault("The static route capture is not JSON serializable");

    const checked = preflightStaticRouteResumeCarrier(json, expected);

    if (!sameRenderedTree(checked, JSON.parse(json)))
      return outputFault("Static route preflight changed the captured carrier");

    return { ...pending, resumeCarrier: serializeCarrierJSON(json) };
  } catch (error) {
    try {
      pending.capture.discard();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Static route capture preparation and discard failed",
      );
    }

    throw error;
  }
}

type NativeTransferCommit = NonNullable<
  ReturnType<NonNullable<PreparedCapturePublication["seal"]>>
>;

interface PreparedNotificationFailures {
  first?: unknown;
  second?: unknown;
  count: number;
}

function publishPendingRouteCapture(
  pending: PendingRouteCarrier,
  state: { publishedOutcome?: BufferedRouteDocument },
  success: { readonly output: BufferedRouteDocument },
): void {
  const publication = pending.capture.preparePublication();
  const recheck = publication.recheck;
  const seal = publication.seal;
  const publish = publication.publish;
  const notify = publication.notify;
  const sourcePopulationCheck = pending.sourcePopulationCheck;
  const sourceRecheck = sourcePopulationCheck?.recheck;
  const failures: PreparedNotificationFailures = { count: 0 };
  const staleCaptureError = new RenderFault(
    "server-resume-capture",
    "The pending route capture lost its original native participant",
  );

  if (
    typeof recheck !== "function" ||
    typeof publish !== "function" ||
    typeof notify !== "function" ||
    (seal !== undefined && typeof seal !== "function")
  )
    outputFault("The pending route capture has no fixed publication phases");

  nativeReflectApply(recheck, publication, nativeEmptyArguments);
  if (sourceRecheck) nativeReflectApply(sourceRecheck, sourcePopulationCheck, nativeEmptyArguments);

  const nativeCommit = seal
    ? (nativeReflectApply(seal, publication, nativeEmptyArguments) as
        | NativeTransferCommit
        | undefined)
    : undefined;

  if (seal && !nativeCommit) throw staleCaptureError;

  const nativePublish = nativeCommit?.publish;
  const nativeNotifications = nativeCommit?.notifications;
  const nativeNotify = nativeNotifications?.deliver;

  if (nativePublish) nativeReflectApply(nativePublish, nativeCommit, nativeEmptyArguments);
  nativeReflectApply(publish, publication, nativeEmptyArguments);
  state.publishedOutcome = success.output;

  deliverPreparedCaptureNotifications(
    nativeNotify,
    nativeNotifications,
    notify,
    publication,
    failures,
    "Prepared route capture notifications failed",
  );
}

function recordPreparedNotificationFailure(
  failures: PreparedNotificationFailures,
  reason: unknown,
): void {
  if (failures.count === 0) failures.first = reason;
  else failures.second = reason;

  failures.count++;
}

function deliverPreparedCaptureNotifications(
  nativeNotify: (() => void) | undefined,
  nativeReceiver: object | undefined,
  hostNotify: () => void,
  hostReceiver: object,
  failures: PreparedNotificationFailures,
  message: string,
): void {
  if (nativeNotify) {
    try {
      nativeReflectApply(nativeNotify, nativeReceiver, nativeEmptyArguments);
    } catch (reason) {
      recordPreparedNotificationFailure(failures, reason);
    }
  }

  try {
    nativeReflectApply(hostNotify, hostReceiver, nativeEmptyArguments);
  } catch (reason) {
    recordPreparedNotificationFailure(failures, reason);
  }

  if (failures.count === 1) throw failures.first;
  if (failures.count > 1) throw new AggregateError([failures.first, failures.second], message);
}

function serializeCarrierJSON(json: string): string {
  const encoded = json.replace(
    /[<>&\u2028\u2029]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  const output: SerializedOutput = {
    html: `<script type="application/json" data-hesperia-resume="">${encoded}</script>`,
    nodes: [
      {
        type: "element",
        tag: "script",
        namespace: htmlNamespace,
        attributes: [
          ["data-hesperia-resume", ""],
          ["type", "application/json"],
        ],
        children: [{ type: "text", value: encoded }],
      },
    ],
  };

  assertParsedOutput(output, "fragment");

  return output.html;
}

function outputFault(message: string): never {
  throw new RenderFault("server-output", message);
}
