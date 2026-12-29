import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  OrdinaryNativeClosureRead,
  readCanonicalClosureEvidence,
} from "./native-closure-projection.ts";
import {
  assertNativeBridgeProgramMatches,
  inspectNativeModule,
  readNativeRequestFirstComposition,
  rewriteNativeWorkerdSpecifiers,
} from "./native-module-closure.ts";
import {
  readNativeClosureTargets,
  type NativeClosureTargetsV2,
  type NativeModuleResolutionGraphV2,
  type PackageImportScopeV2,
  type PackageScopeTerminalV2,
  type ResolutionPathV2,
} from "./native-closure-record-data.ts";
import type { NativeTargetPolicyV1 } from "./native-target-policy.ts";
import type {
  DevelopmentJsonObjectV1,
  DevelopmentJsonValueV1,
  DevelopmentSsrBrowserOutputClosureV1,
  DevelopmentSsrCaptureV1,
  DevelopmentSsrOutputDigestV1,
  DevelopmentSsrOutputGraphV1,
  DevelopmentSsrOutputInputV1,
} from "./development-ssr-capture.ts";

const bootstrapPrefix = "__hesperia_native_bootstrap_v1/node_modules";
const evidencePath = "closure-evidence.json";
const nativeOwnerBridgePath = "__hesperia_native_owner_v1.mjs";
const nativeRequestImportCarrier = "hesperia/internal/native-request-import-carrier";
const nativeServerIntrinsics = "hesperia/internal/server-intrinsics";
const nativeOwnerRetirementImport = "./retirement.js";

/** Installed framework paths whose bytes were read for parsing and staged comparison. */
export interface VerifiedNativeFrameworkCaptureV1 {
  /** Private capture result version. */
  readonly version: 1;
  /** Canonical root used for staged file URLs. */
  readonly stagingDirectory: string;
  /** Original entry path retained for the loader's import. */
  readonly entryPath: string;
  /** File URL for the original staged entry. */
  readonly entryUrl: string;
  /** Fixed R8 bridge path and URL whose full Program is checked before it may be imported. */
  readonly bridgePath: typeof nativeOwnerBridgePath;
  readonly bridgeUrl: string;
  /** Staged path and URL selected by Hosting's internal export barrel. */
  readonly factoryPath: string;
  readonly factoryUrl: string;
  /** Staged path and URL selected by the hesperia/runtime export. */
  readonly runtimePath: string;
  readonly runtimeUrl: string;
  /** Staged native-owner path and URL, including the direct entry-bridge helper export. */
  readonly ownerPath: string;
  readonly ownerUrl: string;
  /** Hosting internal barrel retained as a non-executed authority anchor. */
  readonly internalPath: string;
  /** Exact installed source modules reachable from the factory and Runtime entries. */
  readonly packagePaths: ReadonlySet<string>;
  /** Package manifests and explicit, non-executable capture metadata. */
  readonly metadataPaths: ReadonlySet<string>;
  /** Installed export barrel paths that must remain unexecuted. */
  readonly anchorPaths: ReadonlySet<string>;
  /** Bare imports and issuer-owned private imports mapped to authenticated package-relative paths. */
  readonly packageImportPaths: ReadonlyMap<string, string>;
  /** Installed source and manifest bytes read and compared during verification. */
  readonly rawFiles: ReadonlyMap<string, Uint8Array>;
  /** Staged bytes verified against installed originals and authorized redirects. */
  readonly verifiedStagedFiles: ReadonlyMap<string, Uint8Array>;
  /** Candidate provider roots; the output verifier must still authenticate the issuer. */
  readonly cloudflareProvider?: Readonly<{
    issuer: string;
    durableObjectPath: string;
    workerPath: string;
  }>;
}

export type NativeStaticQualificationFileV1 = DevelopmentSsrOutputDigestV1;

type NativeStaticResumeCompilerModuleV1 = Omit<
  DevelopmentSsrCaptureV1["browserOutput"]["compilerModules"][number],
  "target"
> & { readonly target: "resume" };

export interface NativeStaticPrivateQualificationV1 {
  readonly target: "resume";
  readonly entryPath: string;
  readonly bundle: DevelopmentSsrCaptureV1["browserOutput"]["bundle"];
  readonly compilerModules: readonly NativeStaticResumeCompilerModuleV1[];
  readonly stagedFiles: DevelopmentSsrCaptureV1["browserOutput"]["stagedFiles"];
  readonly outputGraph: DevelopmentSsrCaptureV1["browserOutput"]["outputGraph"];
  readonly files: readonly NativeStaticQualificationFileV1[];
}

/** Validate the immutable finite static population before its source is admitted. */
export function assertNativeStaticBuildPopulationV1(
  value: unknown,
  expectedBuildIdentity: string,
): void {
  const population = nativeStaticDataRecord(
    value,
    ["version", "buildIdentity", "renderIdentity", "routes", "plans"],
    "static build population",
  );

  if (
    population.version !== 1 ||
    population.buildIdentity !== expectedBuildIdentity ||
    typeof population.renderIdentity !== "string" ||
    population.renderIdentity.length === 0 ||
    !Object.isFrozen(value)
  )
    throw new TypeError("The finite static population does not match its immutable build identity");

  const routes = nativeStaticArray(population.routes, "static build route roster");
  const plans = nativeStaticArray(population.plans, "static build plans");

  if (
    routes.length === 0 ||
    !Object.isFrozen(population.routes) ||
    !Object.isFrozen(population.plans)
  )
    throw new TypeError("The finite static population requires frozen route and plan arrays");

  const rowCounts = new Map<string, number>();
  let totalRows = 0;

  for (let index = 0; index < routes.length; index += 1) {
    const rawRoute = routes[index];

    if (!rawRoute || !Object.isFrozen(rawRoute))
      throw new TypeError("The finite static route roster must contain frozen data records");

    const route = nativeStaticDataRecord(
      rawRoute,
      ["routeId", "rowCount"],
      "static build route " + index,
    );
    const routeId = nativeStaticString(route.routeId, "static build route identity");
    const rowCount = route.rowCount;

    if (
      typeof rowCount !== "number" ||
      !Number.isSafeInteger(rowCount) ||
      rowCount < 0 ||
      rowCounts.has(routeId) ||
      totalRows > Number.MAX_SAFE_INTEGER - rowCount
    )
      throw new TypeError(
        "The finite static route roster has a repeated identity or invalid count",
      );

    rowCounts.set(routeId, rowCount);
    totalRows += rowCount;
  }

  if (totalRows !== plans.length)
    throw new TypeError("Finite static route counts do not cover the exact plan population");

  const actualCounts = new Map<string, number>();

  for (const routeId of rowCounts.keys()) actualCounts.set(routeId, 0);
  const variantIds = new Set<string>();
  const artifactPaths = new Set<string>();

  for (let index = 0; index < plans.length; index += 1) {
    const rawPlan = plans[index];

    if (!rawPlan) throw new TypeError("The finite static plan population contains no plan");

    const plan = nativeStaticDataRecord(
      rawPlan,
      [
        "version",
        "buildIdentity",
        "renderIdentity",
        "target",
        "projection",
        "routePlan",
        "routeRequest",
        "routeLoadProgram",
        ...(Object.hasOwn(rawPlan, "staticLoadRouteIds") ? ["staticLoadRouteIds"] : []),
        "compositionPlan",
        "closureReferences",
      ],
      "static bootstrap plan " + index,
    );
    const target = nativeStaticDataRecord(
      plan.target,
      ["version", "runtime", "profile"],
      "static bootstrap target",
    );
    const projection = nativeStaticDataRecord(
      plan.projection,
      ["producer", "activation", "delivery", "hydrationMismatch"],
      "static bootstrap projection",
    );
    const routePlan = nativeStaticDataRecord(
      plan.routePlan,
      ["version", "routeId", "variantId", "logicalPathname", "path", "resumeAsset"],
      "static bootstrap route plan",
    );
    const routeRequest = nativeStaticDataRecord(
      plan.routeRequest,
      ["href", "mountPath", "routeId", "params", "querySearch", "inputs"],
      "static bootstrap route request",
    );
    const compositionPlan = nativeStaticDataRecord(
      plan.compositionPlan,
      [
        "version",
        "buildIdentity",
        "renderIdentity",
        "routeId",
        "logicalPathname",
        "projection",
        "composition",
      ],
      "static bootstrap composition plan",
    );
    const closureReferences = nativeStaticDataRecord(
      plan.closureReferences,
      ["version", "buildIdentity", "serverClosure", "resumeClosure"],
      "static bootstrap closure references",
    );
    const routeId = nativeStaticString(routePlan.routeId, "static bootstrap route identity");
    const variantId = nativeStaticString(routePlan.variantId, "static bootstrap variant identity");
    const logicalPath = nativeStaticString(
      routePlan.logicalPathname,
      "static bootstrap logical pathname",
    );
    const artifactPath = nativeStaticString(routePlan.path, "static bootstrap output path");
    const actualCount = actualCounts.get(routeId);

    if (Object.hasOwn(plan, "staticLoadRouteIds")) {
      const actionIds = nativeStaticStringArray(plan.staticLoadRouteIds, "static loader route IDs");

      if (new Set(actionIds).size !== actionIds.length)
        throw new TypeError("A finite static plan repeats a loader route identity");
    }

    if (
      plan.version !== 1 ||
      plan.buildIdentity !== expectedBuildIdentity ||
      plan.renderIdentity !== population.renderIdentity ||
      target.version !== 1 ||
      target.runtime !== "bun" ||
      target.profile !== "hono" ||
      projection.producer !== "ssg" ||
      projection.delivery !== "complete" ||
      !(
        (projection.activation === "none" &&
          projection.hydrationMismatch === "client-remount" &&
          routePlan.resumeAsset === null) ||
        (projection.activation === "hydrate" &&
          projection.hydrationMismatch === "fatal" &&
          typeof routePlan.resumeAsset === "string" &&
          /^\/assets\/resume-[a-f0-9]{32}\.mjs$/u.test(routePlan.resumeAsset))
      ) ||
      routePlan.version !== 1 ||
      variantId.includes("/") ||
      variantId.includes("\\") ||
      variantId === "." ||
      variantId === ".." ||
      artifactPath !== "pages/" + variantId + ".html" ||
      routeRequest.routeId !== routeId ||
      typeof routeRequest.href !== "string" ||
      typeof routeRequest.mountPath !== "string" ||
      typeof routeRequest.querySearch !== "string" ||
      actualCount === undefined ||
      variantIds.has(variantId) ||
      artifactPaths.has(artifactPath) ||
      compositionPlan.version !== 1 ||
      compositionPlan.buildIdentity !== expectedBuildIdentity ||
      compositionPlan.renderIdentity !== population.renderIdentity ||
      compositionPlan.routeId !== routeId ||
      compositionPlan.logicalPathname !== logicalPath ||
      closureReferences.version !== 1 ||
      closureReferences.buildIdentity !== expectedBuildIdentity
    )
      throw new TypeError(
        "A finite static plan differs from its population identity or route roster",
      );

    const params = routeRequest.params;
    const inputs = routeRequest.inputs;

    if (
      params === null ||
      typeof params !== "object" ||
      Array.isArray(params) ||
      inputs === null ||
      typeof inputs !== "object" ||
      Array.isArray(inputs)
    )
      throw new TypeError("Static bootstrap params and inputs must be original record roots");

    nativeStaticDataRecord(params, Object.keys(params), "static bootstrap params");
    nativeStaticDataRecord(inputs, Object.keys(inputs), "static bootstrap inputs");

    const serverClosure = nativeStaticDataRecord(
      closureReferences.serverClosure,
      ["version", "buildIdentity", "target", "evidenceRef"],
      "static server closure reference",
    );
    const resumeClosure = nativeStaticDataRecord(
      closureReferences.resumeClosure,
      ["version", "buildIdentity", "target", "evidenceRef"],
      "static resume closure reference",
    );

    if (
      serverClosure.version !== 2 ||
      serverClosure.buildIdentity !== expectedBuildIdentity ||
      serverClosure.target !== "server" ||
      serverClosure.evidenceRef !== evidencePath ||
      resumeClosure.version !== 2 ||
      resumeClosure.buildIdentity !== expectedBuildIdentity ||
      resumeClosure.target !== "resume" ||
      resumeClosure.evidenceRef !== evidencePath
    )
      throw new TypeError("Finite static plans must retain the exact admitted closure pair");

    variantIds.add(variantId);
    artifactPaths.add(artifactPath);
    actualCounts.set(routeId, actualCount + 1);
  }

  for (const [routeId, expectedCount] of rowCounts) {
    const actualCount = actualCounts.get(routeId);

    if (actualCount !== expectedCount)
      throw new TypeError("Finite static route count differs from its actual plan membership");
  }
}
export interface VerifiedNativeStaticFrameworkCaptureV1 extends VerifiedNativeFrameworkCaptureV1 {
  readonly privateQualificationEntryPath: string;
}

/** Route artifacts bound to one live same-session entries callback. */
export interface NativeStaticEntriesFrameworkRouteV1 {
  /** Exact selected route identity from the active static Compiler capture. */
  readonly routeId: string;
  /** Generated importer artifact that retains the declared entries callback. */
  readonly importerArtifactPath: string;
  /** Original authored route module imported by the pre-row entry. */
  readonly routeArtifactPath: string;
  /** Fixed Native bridge artifact used by the actual entry constructor. */
  readonly bridgeArtifactPath: string;
}

/** Compiler-generated Runtime namespace import tied to the prepared emission and resolver. */
export interface NativeStaticEntriesCompilerRuntimeImportV1 {
  /** Generated module whose Program contains the compiler-owned import. */
  readonly entryFilename: string;
  /** Fixed local namespace emitted by the Compiler. */
  readonly namespace: "_$";
  /** Exact original import request emitted by the Compiler. */
  readonly specifier: string;
  /** Exact resolved Runtime module selected by the retained resolver snapshot. */
  readonly resolvedFilename: string;
  /** Exact resolver digest for that Runtime module. */
  readonly resolvedDigest: string;
  /** Captured Native artifact path for the installed Runtime module. */
  readonly runtimeArtifactPath: string;
  /** Prepared import edge retained as a compiler-generated request. */
  readonly preparedEdge: {
    readonly kind: "compiler-generated";
    readonly importer: string;
    readonly specifier: string;
  };
}

/** Row-independent resume resolver evidence and private qualification captured before static rows. */
export interface NativeStaticEntriesResumeQualificationV1 {
  /** Actual private output root from the early browser qualification bundle. */
  readonly privateQualification: NativeStaticPrivateQualificationV1;
  /** Actual Browser resolver invocation from that same qualification bundle. */
  readonly resolverInvocation: unknown;
  /** Actual Browser resolver snapshot from that same qualification bundle. */
  readonly resolverGraph: unknown;
}

/** Strict early cohort used only to construct the pre-row Native entries entry. */
export interface NativeStaticEntriesPreRowEvidenceV1 {
  /** Pre-row evidence schema version. */
  readonly version: 1;
  /** Distinct role identifier; it does not claim a final static closure. */
  readonly kind: "hesperia-static-entries-pre-row-evidence";
  /** Build identity shared by the actual early Native and Compiler capture. */
  readonly buildIdentity: string;
  /** Early evidence artifact path inside this distinct byte map. */
  readonly evidenceRef: "closure-evidence.json";
  /** Native target policy resolved for the selected Bun/Hono target. */
  readonly nativePolicy: NativeTargetPolicyV1;
  /** Route and generated module identities checked against the active capture. */
  readonly route: NativeStaticEntriesFrameworkRouteV1;
  /** Compiler-owned Runtime import joined to its actual resolver result. */
  readonly compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1;
  /** Actual early server output, source-emission, compiler and staged-file capture. */
  readonly nativeOutputCapture: unknown;
  /** Exact generated pre-row entry and bridge artifacts from the native output capture. */
  readonly generatedNativeArtifactMap: unknown;
  /** Actual row-independent resume bundle and delivered resolver snapshot. */
  readonly resumeQualification: NativeStaticEntriesResumeQualificationV1;
  /** Actual strict server/resume source and resolver cohort. */
  readonly targets: NativeClosureTargetsV2;
  /** Submitted Core references, recomputed against the early targets before use. */
  readonly bindings: unknown;
  /** Actual installed-package source map and resolver provenance. */
  readonly rawNativeArtifactMap: unknown;
  /** Configuration fields passed through the existing strict source reader. */
  readonly configurationSelection: {
    /** Actual project configuration retained by the early capture. */
    readonly configuration: Readonly<Record<string, unknown>>;
    /** Existing source-selection record. */
    readonly configurationSource: unknown;
    /** Existing captured-source projection. */
    readonly configSources: unknown;
    /** Existing configuration-source evidence relation. */
    readonly inputSelectionEvidence: unknown;
  };
}

/** Authenticated Hosting/Runtime package graph for the pre-row entries role. */
export interface VerifiedNativeStaticEntriesFrameworkCaptureV1 extends VerifiedNativeFrameworkCaptureV1 {
  /** Strict early evidence parsed from this role's distinct byte map. */
  readonly preRowEvidence: NativeStaticEntriesPreRowEvidenceV1;
}

/** Validate the actual unsealed paired-resume output metadata before its server bytes are staged. */
export function snapshotNativeStaticPrivateQualification(
  value: unknown,
): NativeStaticPrivateQualificationV1 {
  const source = nativeStaticDataRecord(
    value,
    ["target", "entryPath", "bundle", "compilerModules", "stagedFiles", "outputGraph", "files"],
    "static private qualification",
  );

  if (source.target !== "resume")
    throw new TypeError("Static private qualification must bind the resume target");

  if (typeof source.entryPath !== "string")
    throw new TypeError("Static qualification root must be a captured module path");

  const entryPath = normalizeCapturePath(source.entryPath, "static qualification root");

  if (!/^static-qualification\/[^/]+\.mjs$/u.test(entryPath))
    throw new TypeError(
      "Static qualification root must be under static-qualification as an ESM module",
    );

  const bundle = nativeStaticDataRecord(
    source.bundle,
    ["outputs", "outputDigests", "resumeAssets", "styles"],
    "static private bundle",
  );

  if (
    !Array.isArray(source.compilerModules) ||
    source.compilerModules.length === 0 ||
    !Array.isArray(source.stagedFiles) ||
    !Array.isArray(source.outputGraph) ||
    !Array.isArray(source.files) ||
    !Array.isArray(bundle.outputs) ||
    !Array.isArray(bundle.outputDigests) ||
    !Array.isArray(bundle.resumeAssets) ||
    bundle.resumeAssets.length !== 0
  )
    throw new TypeError(
      "Static qualification must retain paired resume compiler output without resume assets",
    );

  const compilerModules = source.compilerModules.map((raw) => {
    const module = nativeStaticDataRecord(
      raw,
      ["target", "filename", "code"],
      "static resume compiler module",
    );
    const target = module.target;
    const filename = module.filename;
    const code = module.code;

    if (target !== "resume" || typeof filename !== "string" || typeof code !== "string")
      throw new TypeError("Static qualification contains a non-resume compiler module");

    return Object.freeze({ target, filename, code });
  });

  const stagedFiles = source.stagedFiles.map((raw) => {
    const row = nativeStaticDataRecord(
      raw,
      ["kind", "artifactPath", "sha256"],
      "static staged style",
    );

    if (
      row.kind !== "stylesheet" ||
      typeof row.artifactPath !== "string" ||
      !row.artifactPath.startsWith("/assets/") ||
      typeof row.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(row.sha256)
    )
      throw new TypeError(
        "Static staged styles must retain their public asset keys and bare digests",
      );

    return Object.freeze({
      kind: "stylesheet" as const,
      artifactPath: row.artifactPath,
      sha256: row.sha256,
    });
  });

  const outputGraph = source.outputGraph.map((raw) => nativeStaticOutputGraph(raw));
  const bundleOutputs = bundle.outputs.map((raw) => nativeStaticOutputGraph(raw));

  if (JSON.stringify(outputGraph) !== JSON.stringify(bundleOutputs))
    throw new TypeError("Static private output graph differs from its actual browser bundle");

  const files = source.files.map((raw) => {
    const pin = nativeStaticDataRecord(raw, ["path", "sha256"], "static private file pin");

    if (
      typeof pin.path !== "string" ||
      typeof pin.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(pin.sha256)
    )
      throw new TypeError(
        "Static private file pins require a relative artifact path and bare digest",
      );

    return Object.freeze({
      path: normalizeCapturePath(pin.path, "static private file pin path"),
      sha256: pin.sha256,
    });
  });
  const filePaths = new Set<string>();

  for (const file of files) {
    if (filePaths.has(file.path))
      throw new TypeError("Static qualification repeats a private file pin");

    filePaths.add(file.path);
  }

  if (!filePaths.has(entryPath))
    throw new TypeError("Static qualification does not pin its actual root module");

  const outputDigests = bundle.outputDigests.map((raw) => {
    const digest = nativeStaticDataRecord(raw, ["path", "sha256"], "static output digest");

    if (
      typeof digest.path !== "string" ||
      typeof digest.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(digest.sha256)
    )
      throw new TypeError("Static output digests have an invalid path or digest");

    return { path: digest.path, sha256: digest.sha256 };
  });
  const expectedDigests = [
    ...files,
    ...stagedFiles.map((file) => ({ path: file.artifactPath, sha256: file.sha256 })),
  ].sort((left, right) => left.path.localeCompare(right.path));
  const actualDigests = outputDigests
    .slice()
    .sort((left, right) => left.path.localeCompare(right.path));

  if (JSON.stringify(actualDigests) !== JSON.stringify(expectedDigests))
    throw new TypeError(
      "Static private output digests must contain only the pinned modules and staged CSS",
    );

  if (!outputGraph.some((row) => row.path === entryPath || row.entryPoint === entryPath))
    throw new TypeError("Static qualification root is absent from its actual output graph");

  return Object.freeze({
    target: "resume",
    entryPath,
    bundle: Object.freeze({
      outputs: Object.freeze(bundleOutputs),
      outputDigests: Object.freeze(outputDigests.map((row) => Object.freeze(row))),
      resumeAssets: Object.freeze([]),
      styles: nativeStaticStyles(bundle.styles),
    }),
    compilerModules: Object.freeze(compilerModules),
    stagedFiles: Object.freeze(stagedFiles),
    outputGraph: Object.freeze(outputGraph),
    files: Object.freeze(files),
  });
}

function nativeStaticOutputGraph(value: unknown): DevelopmentSsrOutputGraphV1 {
  const data = nativeStaticDataRecord(
    value,
    ["path", "imports", "inputs"],
    "static output graph row",
    ["entryPoint"],
  );
  const path = nativeStaticString(data.path, "static output path");
  const entryPoint =
    data.entryPoint === undefined
      ? undefined
      : nativeStaticString(data.entryPoint, "static output entry point");
  const imports: DevelopmentSsrOutputGraphV1["imports"][number][] = nativeStaticArray(
    data.imports,
    "static output imports",
  ).map((raw) => {
    const item = nativeStaticDataRecord(raw, ["path", "kind"], "static output import", [
      "external",
      "original",
      "with",
    ]);
    const external = item.external;
    const original = item.original;
    const withValue = item.with;

    if (external !== undefined && typeof external !== "boolean")
      throw new TypeError("Static output import external flag must be boolean");

    if (original !== undefined && typeof original !== "string")
      throw new TypeError("Static output import original specifier must be a string");

    return Object.freeze({
      path: nativeStaticString(item.path, "static output import path"),
      kind: nativeStaticString(item.kind, "static output import kind"),
      ...(external === undefined ? {} : { external }),
      ...(original === undefined ? {} : { original }),
      ...(withValue === undefined
        ? {}
        : { with: nativeStaticJsonObject(withValue, "static output import attributes") }),
    });
  });
  const rawInputs = data.inputs;
  const inputData = nativeStaticDataRecord(
    rawInputs,
    rawInputs !== null && typeof rawInputs === "object" && !Array.isArray(rawInputs)
      ? Object.keys(rawInputs)
      : [],
    "static output input map",
  );
  const inputs: Record<string, DevelopmentSsrOutputInputV1> = Object.create(null);

  for (const [filename, rawInput] of Object.entries(inputData)) {
    const row = nativeStaticDataRecord(rawInput, ["bytesInOutput"], "static output input");
    const bytesInOutput = row.bytesInOutput;

    if (
      typeof bytesInOutput !== "number" ||
      !Number.isSafeInteger(bytesInOutput) ||
      bytesInOutput < 0
    )
      throw new TypeError("Static output input byte count must be a nonnegative safe integer");

    inputs[filename] = Object.freeze({ bytesInOutput });
  }

  return Object.freeze({
    path,
    ...(entryPoint === undefined ? {} : { entryPoint }),
    imports: Object.freeze(imports),
    inputs: Object.freeze(inputs),
  });
}

function nativeStaticStyles(value: unknown): DevelopmentSsrBrowserOutputClosureV1["styles"] {
  const data = nativeStaticDataRecord(
    value,
    ["roots", "topology", "route"],
    "static output styles",
  );
  const roots = nativeStaticArray(data.roots, "static style roots").map((raw) => {
    const row = nativeStaticDataRecord(
      raw,
      ["id", "revision", "path", "dependencies", "outputs"],
      "static style root",
      ["href"],
    );
    const href = row.href;

    if (href !== undefined && typeof href !== "string")
      throw new TypeError("Static style root href must be a string when present");

    return Object.freeze({
      id: nativeStaticString(row.id, "static style root id"),
      revision: nativeStaticString(row.revision, "static style root revision"),
      path: nativeStaticString(row.path, "static style root path"),
      ...(href === undefined ? {} : { href }),
      dependencies: nativeStaticStringArray(row.dependencies, "static style root dependencies"),
      outputs: nativeStaticStringArray(row.outputs, "static style root outputs"),
    });
  });
  let topology: DevelopmentSsrBrowserOutputClosureV1["styles"]["topology"] = null;

  if (data.topology !== null) {
    const row = nativeStaticDataRecord(
      data.topology,
      ["entries", "owners"],
      "static style topology",
    );
    const entries = nativeStaticArray(row.entries, "static style topology entries").map((raw) => {
      const entry = nativeStaticDataRecord(
        raw,
        ["entryId", "closure"],
        "static style topology entry",
      );

      return Object.freeze({
        entryId: nativeStaticString(entry.entryId, "static style entry id"),
        closure: nativeStaticStringArray(entry.closure, "static style entry closure"),
      });
    });
    const owners = nativeStaticArray(row.owners, "static style topology owners").map((raw) => {
      const owner = nativeStaticDataRecord(
        raw,
        ["ownerId", "styles"],
        "static style topology owner",
      );

      return Object.freeze({
        ownerId: nativeStaticString(owner.ownerId, "static style owner id"),
        styles: nativeStaticStringArray(owner.styles, "static style owner styles"),
      });
    });

    topology = Object.freeze({ entries: Object.freeze(entries), owners: Object.freeze(owners) });
  }

  let route: DevelopmentSsrBrowserOutputClosureV1["styles"]["route"] = null;

  if (data.route !== null) {
    const row = nativeStaticDataRecord(
      data.route,
      ["compositions", "views"],
      "static route style metadata",
    );
    const compositions = nativeStaticArray(row.compositions, "static route style compositions").map(
      (raw) => {
        const composition = nativeStaticDataRecord(
          raw,
          ["compositionId", "entries", "styles"],
          "static route style composition",
        );

        return Object.freeze({
          compositionId: nativeStaticString(
            composition.compositionId,
            "static route style composition id",
          ),
          entries: nativeStaticStringArray(composition.entries, "static route style entries"),
          styles: nativeStaticStringArray(
            composition.styles,
            "static route style composition styles",
          ),
        });
      },
    );
    const views = nativeStaticArray(row.views, "static route style views").map((raw) => {
      const pair = nativeStaticArray(raw, "static route style view pair");

      if (pair.length !== 2)
        throw new TypeError("Static route style view must be a key/value pair");

      const view = nativeStaticDataRecord(pair[1], [], "static route style view", [
        "page",
        "notFound",
      ]);
      const page =
        view.page === undefined
          ? undefined
          : nativeStaticRouteViewStyles(view.page, "static route page styles");
      const notFound =
        view.notFound === undefined
          ? undefined
          : nativeStaticRouteViewStyles(view.notFound, "static route not-found styles");
      const value = Object.freeze({
        ...(page === undefined ? {} : { page }),
        ...(notFound === undefined ? {} : { notFound }),
      });

      return Object.freeze([
        nativeStaticString(pair[0], "static route style view key"),
        value,
      ] as const);
    });

    route = Object.freeze({
      compositions: Object.freeze(compositions),
      views: Object.freeze(views),
    });
  }

  return Object.freeze({ roots: Object.freeze(roots), topology, route });
}

function nativeStaticRouteViewStyles(
  value: unknown,
  label: string,
): NonNullable<
  DevelopmentSsrBrowserOutputClosureV1["styles"]["route"]
>["views"][number][1]["page"] {
  const row = nativeStaticDataRecord(value, ["destination", "loading", "errors"], label);
  const errors = nativeStaticArray(row.errors, label + " errors").map((raw) => {
    const error = nativeStaticDataRecord(
      raw,
      ["boundaryNodeId", "compositionId"],
      label + " error boundary",
    );

    return Object.freeze({
      boundaryNodeId: nativeStaticString(error.boundaryNodeId, label + " error boundary id"),
      compositionId: nativeStaticString(error.compositionId, label + " error composition id"),
    });
  });

  return Object.freeze({
    destination: nativeStaticString(row.destination, label + " destination"),
    loading: nativeStaticString(row.loading, label + " loading"),
    errors: Object.freeze(errors),
  });
}

function nativeStaticJsonObject(value: unknown, label: string): DevelopmentJsonObjectV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a JSON object");

  const row = nativeStaticDataRecord(value, Object.keys(value), label);
  const result: Record<string, DevelopmentJsonValueV1> = Object.create(null);

  for (const [key, child] of Object.entries(row))
    result[key] = nativeStaticJsonValue(child, label + "." + key);

  return Object.freeze(result);
}

function nativeStaticJsonValue(value: unknown, label: string): DevelopmentJsonValueV1 {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;

  if (Array.isArray(value))
    return Object.freeze(
      value.map((child, index) => nativeStaticJsonValue(child, label + "[" + index + "]")),
    );

  return nativeStaticJsonObject(value, label);
}

function nativeStaticArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(label + " must be an array");

  return value;
}

function nativeStaticString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value)
    throw new TypeError(label + " must be a nonempty string");

  return value;
}

function nativeStaticStringArray(value: unknown, label: string): readonly string[] {
  return Object.freeze(
    nativeStaticArray(value, label).map((item) => nativeStaticString(item, label + " item")),
  );
}

function nativeStaticDataRecord(
  value: unknown,
  expectedKeys: readonly string[],
  label: string,
  optionalKeys: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a plain data record");

  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length < expectedKeys.length ||
    expectedKeys.some((key) => !Object.hasOwn(descriptors, key)) ||
    keys.some(
      (key) =>
        typeof key !== "string" || (!expectedKeys.includes(key) && !optionalKeys.includes(key)),
    )
  )
    throw new TypeError(label + " has an unexpected record shape");

  const result: Record<string, unknown> = Object.create(null);

  for (const key of keys as string[]) {
    const descriptor = descriptors[key];

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(label + " contains an accessor or hidden field");

    result[key] = descriptor.value;
  }

  return result;
}

interface PackageRecord {
  readonly name: string;
  readonly root: string;
  readonly manifestPath: string;
  readonly manifestBytes: Uint8Array;
  readonly manifest: Record<string, unknown>;
}

interface ModuleExports {
  readonly localNames: ReadonlySet<string>;
  readonly reExports: ReadonlyMap<
    string,
    { readonly importedName: string; readonly specifier: string }
  >;
}

interface InstalledModule {
  readonly bytes: Uint8Array;
  readonly source: string;
  readonly specifiers: readonly string[];
  readonly exports: ModuleExports;
}

interface ResolvedInstalledPath {
  readonly pathname: string;
  readonly requestedPath: string;
}

interface InstalledDependency extends ResolvedInstalledPath {
  readonly packageRecord: PackageRecord;
  readonly hostingParser?:
    | Readonly<{ packageRecord: PackageRecord; isCurrent: (() => boolean) | undefined }>
    | undefined;
}

interface ActualPackageImportScope {
  readonly absent: readonly ResolutionPathV2[];
  readonly manifest: Record<string, unknown>;
  readonly manifestBytes: Uint8Array;
  readonly packageRoot: string;
  readonly terminal: Extract<PackageScopeTerminalV2, { readonly kind: "manifest" }>;
}

/**
 * Authenticate installed Hosting and Runtime source against the raw captured package graph.
 *
 * The executing Hosting module and its native ESM resolver select installed package roots. Export
 * barrels and source bytes are read once and compared with the staged paths derived from those
 * roots. The complete emitted bridge Program is compared against a closed source built from the
 * independently selected Runtime and owner paths plus the trusted build identity. The captured V1 or
 * V2 target graphs supply issuer-edge evidence only after the strict data reader rebuilds their coherent
 * five-graph cohort. For each installed `#` import, this function requires V2 evidence, separately reads
 * the actual issuer map and compares its walked scope, selected target, source bytes and provenance with
 * that evidence. The closure-record verifier later joins the complete outer binding and output records.
 * No staged module is imported here.
 *
 * @param stagingDirectory - Existing staging root for the native capture.
 * @param entryPath - Captured entry path relative to that root.
 * @param stagedFiles - Digest-verified raw captured bytes keyed by relative path.
 * @param policy - Native runtime conditions and exact builtin-module allowlist.
 * @param expectedBuildIdentity - Identity bound to the selected native closure records.
 * @param replayScope - Private selector from the ordinary packed Workerd verifier.
 * @returns Installed source paths and the matching raw bytes without executing them.
 * @throws TypeError if installed exports, package paths, staged bytes, or the full bridge Program disagree.
 */
export async function verifyNativeFrameworkCapture(
  stagingDirectory: string,
  entryPath: string,
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  replayScope?: "standalone-workerd",
): Promise<VerifiedNativeFrameworkCaptureV1> {
  return verifyNativeFrameworkCaptureCore(
    stagingDirectory,
    entryPath,
    stagedFiles,
    policy,
    expectedBuildIdentity,
    "ordinary",
    undefined,
    undefined,
    undefined,
    replayScope,
  );
}

/** Retain the first canonical read for the selected ordinary native Host. */
export async function verifyOrdinaryNativeFrameworkCapture(
  directory: string,
  entryPath: string,
  files: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  buildIdentity: string,
): Promise<{
  readonly framework: VerifiedNativeFrameworkCaptureV1;
  readonly closureRead: OrdinaryNativeClosureRead;
}> {
  const closureRead = new OrdinaryNativeClosureRead(files, policy, buildIdentity);
  const framework = await verifyNativeFrameworkCaptureCore(
    directory,
    entryPath,
    files,
    policy,
    buildIdentity,
    "ordinary",
    undefined,
    undefined,
    closureRead,
  );

  OrdinaryNativeClosureRead.bindFramework(closureRead, framework);
  return { framework, closureRead };
}

/** Verify candidate Cloudflare provider roots in the caller-owned application context. @internal */
export async function verifyNativeCloudflareFrameworkCapture(
  stagingDirectory: string,
  entryPath: string,
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  applicationRoot: string,
): Promise<VerifiedNativeFrameworkCaptureV1> {
  return verifyNativeFrameworkCaptureCore(
    stagingDirectory,
    entryPath,
    stagedFiles,
    policy,
    expectedBuildIdentity,
    "ordinary",
    undefined,
    applicationRoot,
  );
}

async function verifyNativeFrameworkCaptureCore(
  stagingDirectory: string,
  entryPath: string,
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  factoryRole: "ordinary" | "static" | "static-entries",
  preRowEvidence?: NativeStaticEntriesPreRowEvidenceV1,
  applicationRoot?: string,
  closureRead?: OrdinaryNativeClosureRead,
  replayScope?: "standalone-workerd",
): Promise<VerifiedNativeFrameworkCaptureV1> {
  const directory = await realpath(stagingDirectory);
  const entry = normalizeCapturePath(entryPath, "native entry path");

  if (typeof expectedBuildIdentity !== "string" || expectedBuildIdentity.length === 0)
    throw new TypeError("Native framework verification requires the expected build identity");

  const evidenceBytes = stagedFiles.get(evidencePath);

  if (!evidenceBytes)
    throw new TypeError("Native capture omits explicit metadata path " + evidencePath);

  if ((factoryRole === "static-entries") !== (preRowEvidence !== undefined))
    throw new TypeError("Native framework role and pre-row evidence must be admitted together");

  const targets =
    preRowEvidence?.targets ??
    readCapturedTargets(evidenceBytes, expectedBuildIdentity, policy, closureRead, replayScope);
  const graphVersion = assertNativeGraphCohort(targets);
  const nativeRequestGraph = targets.server.checked.nativeRequestGraph.graph;

  if (nativeRequestGraph.version !== graphVersion)
    throw new TypeError("Native capture requires one coherent resolver graph version");

  const packageCache = new Map<string, PackageRecord>();
  const installedModules = new Map<string, InstalledModule>();
  const selectedPackages = new Map<string, PackageRecord>();
  const rawFiles = new Map<string, Uint8Array>();
  const verifiedStagedFiles = new Map<string, Uint8Array>();
  const packagePaths = new Set<string>();
  const packageImportPaths = new Map<string, string>();
  const metadataPaths = new Set<string>([evidencePath]);
  const hostingModulePath = await realpath(fileURLToPath(import.meta.url));
  const hostingPackage = await packageContainingFile(
    hostingModulePath,
    "@hesperia/hosting",
    packageCache,
  );
  const runtimeResolved = await resolveEsmPath("hesperia/runtime");
  const runtimePathname = runtimeResolved.pathname;
  const runtimePackage = await packageContainingFile(runtimePathname, "hesperia", packageCache);
  const internalResolved = await resolveEsmPath("@hesperia/hosting/internal");
  const internalPathname = internalResolved.pathname;
  const internalPackage = await packageContainingFile(
    internalPathname,
    "@hesperia/hosting",
    packageCache,
  );

  if (internalPackage.root !== hostingPackage.root)
    throw new TypeError(
      "Installed Hosting internal export resolved outside the executing Hosting package",
    );

  await assertImportExportTarget(hostingPackage, "./internal", internalPathname, policy.conditions);
  await assertImportExportTarget(runtimePackage, "./runtime", runtimePathname, policy.conditions);
  selectPackage(selectedPackages, hostingPackage);
  selectPackage(selectedPackages, runtimePackage);

  const internalModule = await readInstalledModule(internalPathname, installedModules);
  const ordinaryFactoryNames = ["createFilesystemServerEntry", "filesystemServerEntryOwner"];
  const staticFactoryNames = [
    "createFilesystemStaticServerEntry",
    "filesystemStaticServerEntryOwner",
    "filesystemStaticRouteSettingsSource",
    "selectFilesystemStaticBuildRequest",
    "startFilesystemStaticBuildDocument",
  ];
  const staticEntriesFactoryNames = [
    "createFilesystemStaticEntriesEntry",
    "createFilesystemStaticEntriesOperation",
    "filesystemStaticEntriesEntryOwner",
    "filesystemStaticEntriesCallbackSource",
    "startFilesystemStaticEntries",
  ];
  const ordinaryFactorySpecifier = sharedReExportSpecifier(
    internalModule.exports,
    internalPathname,
    ordinaryFactoryNames,
  );
  let factorySpecifier = ordinaryFactorySpecifier;
  let factoryExportNames = ordinaryFactoryNames;

  if (factoryRole === "static") {
    const staticFactorySpecifier = sharedReExportSpecifier(
      internalModule.exports,
      internalPathname,
      staticFactoryNames,
    );

    if (staticFactorySpecifier !== ordinaryFactorySpecifier)
      throw new TypeError(
        "Static Hosting exports do not resolve to the exact ordinary factory module",
      );

    factoryExportNames = [...ordinaryFactoryNames, ...staticFactoryNames];
  } else if (factoryRole === "static-entries") {
    factorySpecifier = sharedReExportSpecifier(
      internalModule.exports,
      internalPathname,
      staticEntriesFactoryNames,
    );
    factoryExportNames = staticEntriesFactoryNames;
  }

  const factoryResolved = await resolveRelativePath(
    internalResolved.requestedPath,
    factorySpecifier,
    hostingPackage,
  );
  const factoryPathname = factoryResolved.pathname;
  const factoryPackage = await packageContainingFile(
    factoryPathname,
    "@hesperia/hosting",
    packageCache,
  );

  if (factoryPackage.root !== hostingPackage.root)
    throw new TypeError("Installed Hosting factory export escaped its package");

  const factoryModule = await readInstalledModule(factoryPathname, installedModules);

  assertDirectExports(factoryModule.exports, factoryExportNames, factoryPathname);

  const runtimeModule = await readInstalledModule(runtimePathname, installedModules);
  const ownerSpecifier = sharedReExportSpecifier(runtimeModule.exports, runtimePathname, [
    "createNativeModuleRuntime",
  ]);
  const ownerResolved = await resolveRelativePath(
    runtimeResolved.requestedPath,
    ownerSpecifier,
    runtimePackage,
  );
  const ownerPathname = ownerResolved.pathname;
  const ownerModule = await readInstalledModule(ownerPathname, installedModules);
  const ownerPackage = await packageContainingFile(ownerPathname, "hesperia", packageCache);

  if (ownerPackage.root !== runtimePackage.root)
    throw new TypeError("Installed Runtime native-owner export escaped its package");

  assertDirectExports(
    ownerModule.exports,
    [
      "createNativeModuleRuntime",
      "createNativeModuleEntryBridge",
      "beginNativeApplicationImport",
      "drainNativeApplication",
    ],
    ownerPathname,
  );

  const internalArtifactPath = packageArtifactPath(hostingPackage, internalPathname);
  const factoryArtifactPath = packageArtifactPath(hostingPackage, factoryPathname);
  const runtimeArtifactPath = packageArtifactPath(runtimePackage, runtimePathname);
  const ownerArtifactPath = packageArtifactPath(runtimePackage, ownerPathname);
  const anchorPaths = new Set([internalArtifactPath]);
  const pending: InstalledDependency[] = [
    {
      pathname: factoryPathname,
      requestedPath: factoryResolved.requestedPath,
      packageRecord: hostingPackage,
    },
    {
      pathname: runtimePathname,
      requestedPath: runtimeResolved.requestedPath,
      packageRecord: runtimePackage,
    },
    {
      pathname: ownerPathname,
      requestedPath: ownerResolved.requestedPath,
      packageRecord: runtimePackage,
    },
  ];
  let cloudflareProvider: VerifiedNativeFrameworkCaptureV1["cloudflareProvider"];

  if (applicationRoot !== undefined) {
    if (factoryRole !== "ordinary" || nativeRequestGraph.version !== 2)
      throw new TypeError("Cloudflare provider capture requires the ordinary V2 native graph");

    const provider = await resolveCapturedCloudflareProvider(
      applicationRoot,
      targets,
      policy,
      packageCache,
      installedModules,
      [runtimePathname, ownerPathname, factoryPathname, internalPathname],
    );

    selectPackage(selectedPackages, provider.packageRecord);
    pending.push(
      { ...provider.durableObject, packageRecord: provider.packageRecord },
      { ...provider.worker, packageRecord: provider.packageRecord },
    );
    cloudflareProvider = Object.freeze({
      issuer: provider.issuer,
      durableObjectPath: packageArtifactPath(
        provider.packageRecord,
        provider.durableObject.pathname,
      ),
      workerPath: packageArtifactPath(provider.packageRecord, provider.worker.pathname),
    });
  }

  const visited = new Set<string>();
  const ordinaryWindowsV2 =
    process.platform === "win32" &&
    factoryRole === "ordinary" &&
    policy.binding.declaration.runtime !== "workerd" &&
    nativeRequestGraph.version === 2;
  let ownerRetirementPathname: string | undefined;

  while (pending.length > 0) {
    const current = pending.pop()!;
    const pathname = await realpath(current.pathname);
    const traversalKey = `${pathIdentity(pathname)}\0${pathIdentity(current.requestedPath)}`;

    if (visited.has(traversalKey)) continue;

    const packageRecord = await packageContainingFile(
      pathname,
      current.packageRecord.name,
      packageCache,
    );

    if (packageRecord.root !== current.packageRecord.root)
      throw new TypeError(`Installed native support crossed package roots at ${pathname}`);

    selectPackage(selectedPackages, packageRecord);

    const artifactPath = packageArtifactPath(packageRecord, pathname);
    const module = await readInstalledModule(pathname, installedModules);

    rawFiles.set(artifactPath, new Uint8Array(module.bytes));
    packagePaths.add(artifactPath);
    visited.add(traversalKey);
    const destinations = new Map<string, string>();
    const selectDestination = (specifier: string, destination: string): void => {
      const previous = destinations.get(specifier);

      if (previous !== undefined && previous !== destination)
        throw new TypeError("Installed import has conflicting destinations: " + specifier);

      destinations.set(specifier, destination);
    };

    for (const specifier of module.specifiers) {
      if (policy.externalModules.includes(specifier)) {
        selectDestination(specifier, specifier);
        continue;
      }

      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const dependency = await resolveRelativePath(
          current.requestedPath,
          specifier,
          packageRecord,
        );

        if (policy.binding.declaration.runtime === "workerd")
          selectDestination(
            specifier,
            workerdArtifactSpecifier(
              artifactPath,
              packageArtifactPath(packageRecord, dependency.pathname),
            ),
          );

        if (
          ordinaryWindowsV2 &&
          pathname === ownerPathname &&
          specifier === nativeOwnerRetirementImport
        )
          ownerRetirementPathname = dependency.pathname;

        pending.push({ ...dependency, packageRecord, hostingParser: current.hostingParser });
        continue;
      }

      let dependency: InstalledDependency;

      if (specifier.startsWith("#")) {
        if (nativeRequestGraph.version !== 2)
          throw new TypeError(
            `Native package-private import requires V2 issuer evidence: ${specifier}`,
          );

        dependency = await resolveCapturedPackageImport(
          pathname,
          current.requestedPath,
          packageRecord,
          specifier,
          nativeRequestGraph,
          installedModules,
          policy.conditions,
          ordinaryWindowsV2 &&
            ((packageRecord === runtimePackage &&
              (specifier === "#server-error-projection" ||
                specifier === "#hesperia-style-link-media")) ||
              (packageRecord === hostingPackage && specifier === "#hesperia-render-comparison"))
            ? module
            : undefined,
        );
      } else {
        const ordinaryRuntime =
          factoryRole === "ordinary" &&
          policy.binding.declaration.runtime !== "workerd" &&
          packageRecord === runtimePackage
            ? {
                packageRecord: runtimePackage,
                ownerPathname,
                ownerBytes: ownerModule.bytes,
                ownerRetirementPathname,
              }
            : undefined;

        dependency = await resolveInstalledSpecifier(
          pathname,
          current.requestedPath,
          specifier,
          policy.conditions,
          packageCache,
          installedModules,
          nativeRequestGraph,
          ordinaryRuntime,
          ordinaryWindowsV2 &&
            (packageRecord === hostingPackage ||
              current.hostingParser?.packageRecord === packageRecord)
            ? { hostingPackage, runtimePackage, hostingParser: current.hostingParser }
            : undefined,
        );
      }

      const dependencyPath = packageArtifactPath(dependency.packageRecord, dependency.pathname);

      if (policy.binding.declaration.runtime === "workerd")
        selectDestination(specifier, workerdArtifactSpecifier(artifactPath, dependencyPath));

      const key = importKey(artifactPath, specifier);
      const previousPath = packageImportPaths.get(key);

      if (previousPath !== undefined && previousPath !== dependencyPath)
        throw new TypeError(
          `Installed import ${specifier} resolves to conflicting captured package paths`,
        );

      packageImportPaths.set(key, dependencyPath);
      selectPackage(selectedPackages, dependency.packageRecord);
      pending.push(dependency);
    }

    const expected =
      policy.binding.declaration.runtime === "workerd"
        ? new TextEncoder().encode(
            rewriteNativeWorkerdSpecifiers(pathname, module.source, destinations),
          )
        : module.bytes;

    assertStagedBytes(stagedFiles, artifactPath, expected);
    verifiedStagedFiles.set(artifactPath, new Uint8Array(expected));
  }

  const internalBytes = (await readInstalledModule(internalPathname, installedModules)).bytes;

  assertStagedBytes(stagedFiles, internalArtifactPath, internalBytes);
  rawFiles.set(internalArtifactPath, new Uint8Array(internalBytes));
  verifiedStagedFiles.set(internalArtifactPath, new Uint8Array(internalBytes));

  for (const packageRecord of selectedPackages.values()) {
    const artifactPath = packageArtifactPath(packageRecord, packageRecord.manifestPath);

    assertStagedBytes(stagedFiles, artifactPath, packageRecord.manifestBytes);
    rawFiles.set(artifactPath, new Uint8Array(packageRecord.manifestBytes));
    verifiedStagedFiles.set(artifactPath, new Uint8Array(packageRecord.manifestBytes));
    metadataPaths.add(artifactPath);
  }

  const bridgeBytes = stagedFiles.get(nativeOwnerBridgePath);

  if (!bridgeBytes)
    throw new TypeError(`Native capture omits its fixed bridge path: ${nativeOwnerBridgePath}`);

  const bridgeSource = new TextDecoder("utf-8", { fatal: true }).decode(bridgeBytes);
  const expectedBridgeSource = nativeOwnerBridgeSource(
    runtimeArtifactPath,
    ownerArtifactPath,
    expectedBuildIdentity,
  );

  assertNativeBridgeProgramMatches(nativeOwnerBridgePath, bridgeSource, expectedBridgeSource);

  const capture: VerifiedNativeFrameworkCaptureV1 = {
    version: 1,
    stagingDirectory: directory,
    entryPath: entry,
    entryUrl: stagedUrl(directory, entry),
    bridgePath: nativeOwnerBridgePath,
    bridgeUrl: stagedUrl(directory, nativeOwnerBridgePath),
    factoryPath: factoryArtifactPath,
    factoryUrl: stagedUrl(directory, factoryArtifactPath),
    runtimePath: runtimeArtifactPath,
    runtimeUrl: stagedUrl(directory, runtimeArtifactPath),
    ownerPath: ownerArtifactPath,
    ownerUrl: stagedUrl(directory, ownerArtifactPath),
    internalPath: internalArtifactPath,
    packagePaths,
    metadataPaths,
    anchorPaths,
    packageImportPaths,
    rawFiles,
    verifiedStagedFiles,
    ...(cloudflareProvider === undefined ? {} : { cloudflareProvider }),
  };

  return Object.freeze(capture);
}

/** Verify native framework source for the actual unsealed static entry and its paired private bytes. */
export async function verifyNativeStaticFrameworkCapture(
  stagingDirectory: string,
  entryPath: string,
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  privateQualificationInput: NativeStaticPrivateQualificationV1,
): Promise<VerifiedNativeStaticFrameworkCaptureV1> {
  const privateQualification = snapshotNativeStaticPrivateQualification(privateQualificationInput);

  if (!stagedFiles.has(privateQualification.entryPath))
    throw new TypeError(
      "Static private qualification root is absent from the staged native source",
    );

  for (const file of privateQualification.files) {
    const staged = stagedFiles.get(file.path);

    if (!staged || createHash("sha256").update(staged).digest("hex") !== file.sha256)
      throw new TypeError("Static private file pins differ from the staged native source");
  }

  const framework = await verifyNativeFrameworkCaptureCore(
    stagingDirectory,
    entryPath,
    stagedFiles,
    policy,
    expectedBuildIdentity,
    "static",
  );

  return Object.freeze({
    ...framework,
    privateQualificationEntryPath: privateQualification.entryPath,
  });
}

/**
 * Verify the installed entries producer against a distinct row-independent Native capture.
 *
 * The early evidence owns a real server/resume compiler cohort but no final plan or output.
 *
 * @param stagingDirectory - Owned staging root for the early native byte map.
 * @param entryPath - Fixed emitted pre-row entry path.
 * @param stagedFiles - Exact early native modules and evidence bytes.
 * @param policy - Selected Native target policy and resolver conditions.
 * @param expectedBuildIdentity - Identity bound to the actual early capture.
 * @param routeInput - Same-session route and emitted module artifact identities.
 * @param compilerRuntimeImportInput - Compiler-generated Runtime import and actual resolver target.
 * @returns Authenticated installed sources, fixed entry URLs, and strict pre-row evidence.
 * @throws TypeError when the early capture, target cohort, or installed framework differs.
 * @internal
 */
export async function verifyNativeStaticEntriesFrameworkCapture(
  stagingDirectory: string,
  entryPath: string,
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  routeInput: NativeStaticEntriesFrameworkRouteV1,
  compilerRuntimeImportInput: NativeStaticEntriesCompilerRuntimeImportV1,
): Promise<VerifiedNativeStaticEntriesFrameworkCaptureV1> {
  if (entryPath !== "static-entries-entry.mjs")
    throw new TypeError("Static entries require their fixed pre-row entry module");

  if (
    routeInput.bridgeArtifactPath !== nativeOwnerBridgePath ||
    routeInput.importerArtifactPath === routeInput.routeArtifactPath ||
    !stagedFiles.has(entryPath) ||
    !stagedFiles.has(routeInput.importerArtifactPath) ||
    !stagedFiles.has(routeInput.routeArtifactPath) ||
    !stagedFiles.has(routeInput.bridgeArtifactPath)
  )
    throw new TypeError("Static entries omit one of their actual pre-row module roots");

  const evidenceBytes = stagedFiles.get(evidencePath);

  if (!evidenceBytes)
    throw new TypeError("The pre-row Native capture omits its own closure evidence");

  const preRowEvidence = snapshotNativeStaticEntriesPreRowEvidence(
    evidenceBytes,
    expectedBuildIdentity,
    policy,
    routeInput,
    compilerRuntimeImportInput,
  );
  const framework = await verifyNativeFrameworkCaptureCore(
    stagingDirectory,
    entryPath,
    stagedFiles,
    policy,
    expectedBuildIdentity,
    "static-entries",
    preRowEvidence,
  );

  if (preRowEvidence.compilerRuntimeImport.runtimeArtifactPath !== framework.runtimePath)
    throw new TypeError(
      "The pre-row Compiler Runtime import differs from the authenticated Runtime path",
    );

  return Object.freeze({ ...framework, preRowEvidence });
}

function snapshotNativeStaticEntriesPreRowEvidence(
  bytes: Uint8Array,
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
  routeInput: NativeStaticEntriesFrameworkRouteV1,
  compilerRuntimeImportInput: NativeStaticEntriesCompilerRuntimeImportV1,
): NativeStaticEntriesPreRowEvidenceV1 {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(source);

  if (JSON.stringify(parsed) + "\n" !== source)
    throw new TypeError("Pre-row closure evidence must retain its exact single-line JSON encoding");

  const evidence = nativeStaticDataRecord(
    parsed,
    [
      "version",
      "kind",
      "buildIdentity",
      "evidenceRef",
      "nativePolicy",
      "route",
      "compilerRuntimeImport",
      "nativeOutputCapture",
      "generatedNativeArtifactMap",
      "resumeQualification",
      "targets",
      "bindings",
      "rawNativeArtifactMap",
      "configurationSelection",
    ],
    "static entries pre-row evidence",
  );

  if (
    evidence.version !== 1 ||
    evidence.kind !== "hesperia-static-entries-pre-row-evidence" ||
    evidence.buildIdentity !== expectedBuildIdentity ||
    evidence.evidenceRef !== evidencePath ||
    JSON.stringify(evidence.nativePolicy) !== JSON.stringify(policy)
  )
    throw new TypeError("Pre-row closure evidence belongs to another build or Native policy");

  const routeData = nativeStaticDataRecord(
    evidence.route,
    ["routeId", "importerArtifactPath", "routeArtifactPath", "bridgeArtifactPath"],
    "static entries pre-row route",
  );
  const route: NativeStaticEntriesFrameworkRouteV1 = Object.freeze({
    routeId: nativeStaticString(routeData.routeId, "static entries pre-row route id"),
    importerArtifactPath: normalizeCapturePath(
      nativeStaticString(routeData.importerArtifactPath, "static entries importer path"),
      "static entries importer path",
    ),
    routeArtifactPath: normalizeCapturePath(
      nativeStaticString(routeData.routeArtifactPath, "static entries route path"),
      "static entries route path",
    ),
    bridgeArtifactPath: nativeStaticString(
      routeData.bridgeArtifactPath,
      "static entries bridge artifact path",
    ),
  });

  if (
    route.routeId !== routeInput.routeId ||
    route.importerArtifactPath !==
      normalizeCapturePath(
        routeInput.importerArtifactPath,
        "selected static entries importer path",
      ) ||
    route.routeArtifactPath !==
      normalizeCapturePath(routeInput.routeArtifactPath, "selected static entries route path") ||
    route.bridgeArtifactPath !== routeInput.bridgeArtifactPath
  )
    throw new TypeError("Pre-row evidence route inputs differ from the selected emitted modules");

  const runtimeImportData = nativeStaticDataRecord(
    evidence.compilerRuntimeImport,
    [
      "entryFilename",
      "namespace",
      "specifier",
      "resolvedFilename",
      "resolvedDigest",
      "runtimeArtifactPath",
      "preparedEdge",
    ],
    "pre-row Compiler Runtime import",
  );
  const preparedEdgeData = nativeStaticDataRecord(
    runtimeImportData.preparedEdge,
    ["kind", "importer", "specifier"],
    "pre-row compiler-generated import edge",
  );

  if (runtimeImportData.namespace !== "_$" || preparedEdgeData.kind !== "compiler-generated")
    throw new TypeError(
      "Pre-row Runtime import is not the exact compiler-generated namespace edge",
    );

  const compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1 = Object.freeze({
    entryFilename: nativeStaticString(
      runtimeImportData.entryFilename,
      "pre-row Runtime importer filename",
    ),
    namespace: "_$",
    specifier: nativeStaticString(runtimeImportData.specifier, "pre-row Runtime import specifier"),
    resolvedFilename: nativeStaticString(
      runtimeImportData.resolvedFilename,
      "pre-row Runtime resolved filename",
    ),
    resolvedDigest: nativeStaticString(
      runtimeImportData.resolvedDigest,
      "pre-row Runtime resolved digest",
    ),
    runtimeArtifactPath: normalizeCapturePath(
      nativeStaticString(runtimeImportData.runtimeArtifactPath, "pre-row Runtime artifact path"),
      "pre-row Runtime artifact path",
    ),
    preparedEdge: Object.freeze({
      kind: "compiler-generated",
      importer: nativeStaticString(preparedEdgeData.importer, "pre-row prepared Runtime importer"),
      specifier: nativeStaticString(
        preparedEdgeData.specifier,
        "pre-row prepared Runtime specifier",
      ),
    }),
  });

  if (
    compilerRuntimeImport.preparedEdge.importer !== compilerRuntimeImport.entryFilename ||
    compilerRuntimeImport.preparedEdge.specifier !== compilerRuntimeImport.specifier ||
    compilerRuntimeImport.entryFilename !== compilerRuntimeImportInput.entryFilename ||
    compilerRuntimeImport.namespace !== compilerRuntimeImportInput.namespace ||
    compilerRuntimeImport.specifier !== compilerRuntimeImportInput.specifier ||
    compilerRuntimeImport.resolvedFilename !== compilerRuntimeImportInput.resolvedFilename ||
    compilerRuntimeImport.resolvedDigest !== compilerRuntimeImportInput.resolvedDigest ||
    compilerRuntimeImport.runtimeArtifactPath !== compilerRuntimeImportInput.runtimeArtifactPath ||
    compilerRuntimeImport.preparedEdge.kind !== compilerRuntimeImportInput.preparedEdge.kind ||
    compilerRuntimeImport.preparedEdge.importer !==
      compilerRuntimeImportInput.preparedEdge.importer ||
    compilerRuntimeImport.preparedEdge.specifier !==
      compilerRuntimeImportInput.preparedEdge.specifier
  )
    throw new TypeError(
      "Pre-row Runtime import evidence differs from the actual prepared import edge",
    );

  const resumeQualificationData = nativeStaticDataRecord(
    evidence.resumeQualification,
    ["privateQualification", "resolverInvocation", "resolverGraph"],
    "pre-row resume qualification",
  );
  const resumeQualification: NativeStaticEntriesResumeQualificationV1 = Object.freeze({
    privateQualification: snapshotNativeStaticPrivateQualification(
      resumeQualificationData.privateQualification,
    ),
    resolverInvocation: resumeQualificationData.resolverInvocation,
    resolverGraph: resumeQualificationData.resolverGraph,
  });
  const configuration = nativeStaticDataRecord(
    evidence.configurationSelection,
    ["configuration", "configurationSource", "configSources", "inputSelectionEvidence"],
    "static entries configuration selection",
  );
  const configurationValue = configuration.configuration;

  if (
    configurationValue === null ||
    typeof configurationValue !== "object" ||
    Array.isArray(configurationValue)
  )
    throw new TypeError("Static entries configuration must be its captured data record");

  const configurationRecord = nativeStaticDataRecord(
    configurationValue,
    Object.keys(configurationValue),
    "static entries configuration",
  );
  const targets = readNativeClosureTargets(evidence.targets, expectedBuildIdentity, policy);

  assertNativeGraphCohort(targets);

  return Object.freeze({
    version: 1,
    kind: "hesperia-static-entries-pre-row-evidence",
    buildIdentity: expectedBuildIdentity,
    evidenceRef: evidencePath,
    nativePolicy: policy,
    route,
    compilerRuntimeImport,
    nativeOutputCapture: evidence.nativeOutputCapture,
    generatedNativeArtifactMap: evidence.generatedNativeArtifactMap,
    resumeQualification,
    targets,
    bindings: evidence.bindings,
    rawNativeArtifactMap: evidence.rawNativeArtifactMap,
    configurationSelection: Object.freeze({
      configuration: Object.freeze(configurationRecord),
      configurationSource: configuration.configurationSource,
      configSources: configuration.configSources,
      inputSelectionEvidence: configuration.inputSelectionEvidence,
    }),
  });
}

function readCapturedTargets(
  bytes: Uint8Array,
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
  closureRead?: OrdinaryNativeClosureRead,
  replayScope?: "standalone-workerd",
): NativeClosureTargetsV2 {
  const encodingError = "Native closure metadata must retain its exact single-line JSON encoding";
  const parsed =
    closureRead === undefined
      ? readCanonicalClosureEvidence(bytes, encodingError)
      : OrdinaryNativeClosureRead.readFramework(closureRead, bytes, encodingError);

  if (!isRecord(parsed))
    throw new TypeError("Native closure metadata must retain its exact single-line JSON encoding");

  if (
    parsed.version !== 2 ||
    parsed.kind !== "hesperia-final-closure-evidence" ||
    parsed.buildIdentity !== expectedBuildIdentity ||
    parsed.evidenceRef !== evidencePath
  )
    throw new TypeError("Native closure metadata does not belong to the selected build");

  return readNativeClosureTargets(parsed.targets, expectedBuildIdentity, policy, replayScope);
}

function assertNativeGraphCohort(targets: NativeClosureTargetsV2): 1 | 2 {
  const versions = [
    targets.server.checked.resolverGraph.version,
    targets.server.checked.nativeRequestGraph.graph.version,
    targets.server.delivered.resolverGraph.version,
    targets.resume.checked.resolverGraph.version,
    targets.resume.delivered.resolverGraph.version,
  ];

  const version = versions[0];

  if ((version !== 1 && version !== 2) || versions.some((item) => item !== version))
    throw new TypeError("Native capture requires one complete resolver graph cohort");

  return version;
}

function nativeOwnerBridgeSource(
  runtimeArtifactPath: string,
  ownerArtifactPath: string,
  buildIdentity: string,
): string {
  const runtimeSpecifier = bridgePackageSpecifier(runtimeArtifactPath);
  const ownerSpecifier = bridgePackageSpecifier(ownerArtifactPath);

  return (
    `import * as _$ from ${JSON.stringify(runtimeSpecifier)};\n\n` +
    `import { createNativeModuleEntryBridge } from ${JSON.stringify(ownerSpecifier)};\n\n` +
    `const bridge = createNativeModuleEntryBridge(${JSON.stringify(buildIdentity)});\n` +
    "export const __hesperia_native_owner_v1 = bridge.nativeRuntime;\n" +
    "export const version = 3;\n" +
    `export const buildIdentity = ${JSON.stringify(buildIdentity)};\n` +
    "export const entryCapability = bridge.entryCapability;\n" +
    "export const moduleCustody = bridge.moduleCustody;\n" +
    "export const admitRequestScope = bridge.admitRequestScope;\n" +
    "export const observeSelectedRequest = bridge.observeSelectedRequest;\n" +
    "export const admitClosureBindings = bridge.admitClosureBindings;\n" +
    "export const failEntryBootstrap = bridge.failEntryBootstrap;\n" +
    "export const acquireGraphConstruction = bridge.acquireGraphConstruction;\n" +
    "export const runRequestSessionLifetime = bridge.runRequestSessionLifetime;\n" +
    "export const createEntry = bridge.createEntry;\n" +
    "export const ownerForEntry = bridge.ownerForEntry;\n" +
    "export const __hesperiaResumeDescriptors = [];\n"
  );
}

function bridgePackageSpecifier(artifactPath: string): string {
  const prefix = `${bootstrapPrefix}/`;

  if (
    !artifactPath.startsWith(prefix) ||
    artifactPath.split("/").some((segment) => segment === "..")
  )
    throw new TypeError(
      `Native bridge dependency is outside its authenticated package path: ${artifactPath}`,
    );

  return `./${artifactPath}`;
}

function normalizeCapturePath(value: string, label: string): string {
  const segments = value.split("/");

  if (
    value.length === 0 ||
    value.includes("\\") ||
    isAbsolute(value) ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
  )
    throw new TypeError(`${label} must be a canonical slash-relative path`);

  return value;
}

async function resolveEsmFile(specifier: string): Promise<string> {
  return (await resolveEsmPath(specifier)).pathname;
}

async function resolveEsmPath(specifier: string): Promise<ResolvedInstalledPath> {
  let resolved: string;

  try {
    resolved = import.meta.resolve(specifier);
  } catch (cause) {
    throw new TypeError(`The executing Hosting ESM resolver could not resolve ${specifier}`, {
      cause,
    });
  }

  const url = new URL(resolved);

  if (url.protocol !== "file:" || url.search || url.hash)
    throw new TypeError(
      `The executing Hosting ESM resolver returned a non-file URL for ${specifier}`,
    );

  const requestedPath = resolve(fileURLToPath(url));

  return { pathname: await realpath(requestedPath), requestedPath };
}

async function packageContainingFile(
  filename: string,
  expectedName: string,
  cache: Map<string, PackageRecord>,
): Promise<PackageRecord> {
  const realFilename = await realpath(filename);
  let current = dirname(realFilename);

  for (;;) {
    const cached = cache.get(current);

    if (cached) {
      if (cached.name !== expectedName)
        throw new TypeError(`Installed package ${expectedName} resolved inside ${cached.name}`);

      return cached;
    }

    const manifestPath = join(current, "package.json");
    let manifestBytes: Uint8Array;

    try {
      manifestBytes = new Uint8Array(await readFile(manifestPath));
    } catch (cause) {
      if (!isMissingFile(cause)) throw cause;
      const parent = dirname(current);

      if (parent === current)
        throw new TypeError(`No installed ${expectedName} package manifest owns ${realFilename}`, {
          cause,
        });

      current = parent;
      continue;
    }

    const manifest = parseManifest(manifestBytes, manifestPath);
    const name = readString(manifest.name, `${manifestPath}.name`);

    if (name !== expectedName)
      throw new TypeError(
        `Expected installed package ${expectedName} at ${manifestPath}, found ${name}`,
      );

    const record = Object.freeze({ name, root: current, manifestPath, manifestBytes, manifest });

    cache.set(current, record);

    return record;
  }
}

function parseManifest(bytes: Uint8Array, pathname: string): Record<string, unknown> {
  let value: unknown;

  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new TypeError(`Installed package manifest is invalid JSON: ${pathname}`, { cause });
  }

  return readRecord(value, pathname);
}

async function assertImportExportTarget(
  packageRecord: PackageRecord,
  subpath: string,
  resolvedPath: string,
  conditions: readonly string[],
): Promise<void> {
  const target = packageExportTarget(packageRecord, subpath, conditions);
  const actualTarget = await realpath(containedPackagePath(packageRecord, target));

  if (actualTarget !== resolvedPath)
    throw new TypeError(
      `Installed ESM export ${packageRecord.name}${subpath.slice(1)} resolved to ${resolvedPath}, manifest selects ${actualTarget}`,
    );
}

function packageExportTarget(
  packageRecord: PackageRecord,
  subpath: string,
  conditions: readonly string[],
): string {
  return packageExportSelection(packageRecord, subpath, conditions).target;
}

function packageExportSelection(
  packageRecord: PackageRecord,
  subpath: string,
  conditions: readonly string[],
): { readonly target: string; readonly conditionPath: readonly string[] } {
  const exportsValue = packageRecord.manifest.exports;
  const conditionPath: string[] = [];

  if (exportsValue === undefined)
    throw new TypeError(
      `Installed ${packageRecord.name} has no explicit ESM export map for ${subpath}`,
    );

  let value: unknown = exportsValue;

  if (isRecord(exportsValue) && Object.keys(exportsValue).some((key) => key.startsWith("."))) {
    if (!Object.hasOwn(exportsValue, subpath))
      throw new TypeError(`Installed ${packageRecord.name} does not export ${subpath}`);

    value = exportsValue[subpath];
    conditionPath.push(subpath);
  } else if (subpath !== ".") {
    throw new TypeError(`Installed ${packageRecord.name} has no export map for ${subpath}`);
  }

  const target = conditionalTarget(
    value,
    new Set(conditions),
    packageRecord.name,
    subpath,
    conditionPath,
  );

  if (!target.startsWith("./") || target.includes("?") || target.includes("#"))
    throw new TypeError(
      `Installed ${packageRecord.name} export ${subpath} has an unsupported target: ${target}`,
    );

  return { target, conditionPath };
}

function containedPackagePath(packageRecord: PackageRecord, target: string): string {
  const pathname = resolve(packageRecord.root, target);
  const rel = relative(packageRecord.root, pathname);

  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(rel)
  )
    throw new TypeError(`Installed ${packageRecord.name} export escapes its package: ${target}`);

  return pathname;
}

function conditionalTarget(
  value: unknown,
  conditions: ReadonlySet<string>,
  packageName: string,
  subpath: string,
  conditionPath: string[],
): string {
  if (typeof value === "string") return value;

  if (!isRecord(value))
    throw new TypeError(
      `Installed ${packageName} export ${subpath} has an unsupported condition mapping`,
    );

  for (const [condition, target] of Object.entries(value)) {
    if (condition === "default" || conditions.has(condition)) {
      conditionPath.push(condition);
      return conditionalTarget(target, conditions, packageName, subpath, conditionPath);
    }
  }

  throw new TypeError(`Installed ${packageName} export ${subpath} has no matching ESM condition`);
}

async function resolveRelativePath(
  importerRequestedPath: string,
  specifier: string,
  packageRecord: PackageRecord,
): Promise<ResolvedInstalledPath> {
  let url: URL;

  try {
    url = new URL(specifier, pathToFileURL(importerRequestedPath));
  } catch (cause) {
    throw new TypeError(
      `Installed module ${importerRequestedPath} has an invalid relative import ${specifier}`,
      { cause },
    );
  }

  if (url.protocol !== "file:" || url.search || url.hash)
    throw new TypeError(
      `Installed module ${importerRequestedPath} has a non-file relative import ${specifier}`,
    );

  const requestedPath = resolve(fileURLToPath(url));
  const pathname = await realpath(requestedPath);
  const rel = relative(packageRecord.root, pathname);

  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(rel)
  )
    throw new TypeError(`Installed relative import escapes ${packageRecord.name}: ${specifier}`);

  return { pathname, requestedPath };
}

type WindowsPackagePathPair = {
  readonly captured: string;
  readonly installed: string;
  readonly bytes?: Uint8Array;
};

interface InstalledPackageRequestFiles {
  readonly issuerPath: string;
  readonly issuerBytes: Uint8Array;
  readonly targetPath: string;
  readonly targetBytes: Uint8Array;
  readonly manifestPath: string;
}

/**
 * Bind alternate Windows names of the same selected package, while retaining
 * the ordered graph and every exact comparison in the captured coordinates.
 */
function proveWindowsRuntimeSelfAlias(
  graph: NativeModuleResolutionGraphV2,
  pkg: PackageRecord,
  specifier: typeof nativeRequestImportCarrier | typeof nativeServerIntrinsics,
  subpath: string,
  installed: InstalledPackageRequestFiles,
  owner?: Readonly<{ ownerPathname: string; ownerBytes: Uint8Array }>,
) {
  const rows = graph.edges.filter(({ observed }) => observed.specifier === specifier);
  const edge = rows[0];

  if (rows.length !== 1 || !edge) return undefined;

  const observed = edge.observed;

  if (observed.outcome !== "resolved") return undefined;

  const result = edge.result;

  if (result.kind !== "resolved") return undefined;

  const manifestPath = result.provenance.packageManifest;
  const issuerPath = observed.from;
  const targetPath = result.filename;
  const localPath = /^[A-Za-z]:[\\/]/u;

  if (
    !manifestPath ||
    ![manifestPath, issuerPath, observed.resolvedFilename, targetPath].every((path) =>
      localPath.test(path),
    ) ||
    result.provenance.packageName !== pkg.name ||
    result.provenance.packageSubpath !== subpath ||
    result.provenance.packageImport !== undefined ||
    pathIdentity(observed.resolvedFilename) !== pathIdentity(targetPath)
  )
    return undefined;

  const capturedRoot = dirname(manifestPath);
  const files: WindowsPackagePathPair[] = [
    { captured: capturedRoot, installed: pkg.root },
    { captured: manifestPath, installed: installed.manifestPath, bytes: pkg.manifestBytes },
    { captured: issuerPath, installed: installed.issuerPath, bytes: installed.issuerBytes },
    { captured: targetPath, installed: installed.targetPath, bytes: installed.targetBytes },
  ];

  if (
    files.slice(1).some(({ captured, installed: path }) => {
      const displacement = relative(pkg.root, path);

      return (
        !isContainedPath(displacement) ||
        pathIdentity(captured) !== pathIdentity(join(capturedRoot, displacement))
      );
    })
  )
    return undefined;

  if (specifier === nativeServerIntrinsics) {
    if (!owner) return undefined;

    const nativeOwner = verifyWindowsRetirementIssuer(
      graph,
      pkg,
      capturedRoot,
      issuerPath,
      installed.issuerBytes,
      owner,
    );

    if (!nativeOwner) return undefined;

    files.push(nativeOwner);
  }

  const isCurrent = proveWindowsPackageFiles(files);

  if (isCurrent) return { edge, issuerPath, targetPath, manifestPath, isCurrent };
  return undefined;
}

function verifyWindowsRetirementIssuer(
  graph: NativeModuleResolutionGraphV2,
  pkg: PackageRecord,
  capturedRoot: string,
  retirementPath: string,
  retirementBytes: Uint8Array,
  owner: Readonly<{ ownerPathname: string; ownerBytes: Uint8Array }>,
): WindowsPackagePathPair | undefined {
  const displacement = relative(pkg.root, owner.ownerPathname);

  if (!isContainedPath(displacement)) return undefined;

  const ownerIdentity = pathIdentity(join(capturedRoot, displacement));
  const links = graph.edges.filter(
    ({ observed }) =>
      observed.specifier === nativeOwnerRetirementImport &&
      pathIdentity(observed.from) === ownerIdentity,
  );
  const link = links[0];

  if (links.length !== 1 || !link) return undefined;

  const observed = link.observed;

  if (observed.outcome !== "resolved") return undefined;

  const result = link.result;

  if (result.kind !== "resolved") return undefined;

  if (
    !/^[A-Za-z]:[\\/]/u.test(observed.from) ||
    pathIdentity(observed.resolvedFilename) !== pathIdentity(retirementPath) ||
    pathIdentity(result.filename) !== pathIdentity(retirementPath) ||
    !sameBytes(retirementBytes, new TextEncoder().encode(result.source))
  )
    return undefined;

  const sources = graph.sources.filter(({ filename }) => pathIdentity(filename) === ownerIdentity);
  const source = sources[0];

  if (
    sources.length !== 1 ||
    !source ||
    !sameBytes(owner.ownerBytes, new TextEncoder().encode(source.source))
  )
    return undefined;

  return { captured: observed.from, installed: owner.ownerPathname, bytes: owner.ownerBytes };
}

/**
 * Join the selected ordinary issuer to its recorded package dependency.
 * Each package has its own original manifest and physical root.
 */
function proveWindowsDependencyAlias(
  graph: NativeModuleResolutionGraphV2,
  issuerPackage: PackageRecord,
  selectedPackage: PackageRecord,
  specifier: string,
  subpath: string,
  installed: InstalledPackageRequestFiles,
) {
  const localPath = /^[A-Za-z]:[\\/]/u;
  const issuerDisplacement = relative(issuerPackage.root, installed.issuerPath);
  const targetDisplacement = relative(selectedPackage.root, installed.targetPath);

  if (!isContainedPath(issuerDisplacement) || !isContainedPath(targetDisplacement))
    return undefined;

  // Select by the original issuer/package-relative location, before considering the target.
  const issuerManifests = graph.manifests.filter(
    (item) =>
      item.packageName === issuerPackage.name &&
      item.exportsPresent &&
      localPath.test(item.filename) &&
      basename(item.filename) === "package.json",
  );
  const issuerByPath = new Map(
    issuerManifests.map((item) => [
      pathIdentity(join(dirname(item.filename), issuerDisplacement)),
      item,
    ]),
  );

  if (issuerByPath.size !== issuerManifests.length) return undefined;

  const rows = graph.edges.filter(
    ({ observed }) =>
      observed.specifier === specifier &&
      localPath.test(observed.from) &&
      issuerByPath.has(pathIdentity(observed.from)),
  );
  const edge = rows[0];

  if (rows.length !== 1 || !edge) return undefined;

  const observed = edge.observed;

  if (observed.outcome !== "resolved") return undefined;

  const result = edge.result;

  if (result.kind !== "resolved") return undefined;

  const issuerPath = observed.from;
  const issuerManifest = issuerByPath.get(pathIdentity(issuerPath));
  const targetPath = result.filename;
  const manifestPath = result.provenance.packageManifest;

  if (!issuerManifest) return undefined;
  if (!manifestPath) return undefined;

  const issuerRoot = dirname(issuerManifest.filename);
  const selectedRoot = dirname(manifestPath);
  const encoder = new TextEncoder();

  if (
    !localPath.test(manifestPath) ||
    !localPath.test(targetPath) ||
    !localPath.test(observed.resolvedFilename) ||
    basename(manifestPath) !== "package.json" ||
    result.provenance.packageName !== selectedPackage.name ||
    result.provenance.packageSubpath !== subpath ||
    result.provenance.packageImport !== undefined ||
    pathIdentity(observed.resolvedFilename) !== pathIdentity(targetPath) ||
    pathIdentity(targetPath) !== pathIdentity(join(selectedRoot, targetDisplacement)) ||
    !sameBytes(issuerPackage.manifestBytes, encoder.encode(issuerManifest.source))
  )
    return undefined;

  const isCurrent = proveWindowsPackageFiles([
    { captured: issuerRoot, installed: issuerPackage.root },
    {
      captured: issuerManifest.filename,
      installed: issuerPackage.manifestPath,
      bytes: issuerPackage.manifestBytes,
    },
    { captured: issuerPath, installed: installed.issuerPath, bytes: installed.issuerBytes },
    { captured: selectedRoot, installed: selectedPackage.root },
    {
      captured: manifestPath,
      installed: installed.manifestPath,
      bytes: selectedPackage.manifestBytes,
    },
    { captured: targetPath, installed: installed.targetPath, bytes: installed.targetBytes },
  ]);

  if (isCurrent) return { edge, issuerPath, targetPath, manifestPath, isCurrent };
  return undefined;
}

function proveWindowsPackageFiles(files: readonly WindowsPackagePathPair[]) {
  try {
    const first = files.map(windowsPackagePhysicalIdentity);
    const isCurrent = (): boolean => {
      try {
        return files.every((pair, index) => {
          const current = windowsPackagePhysicalIdentity(pair);
          const prior = first[index]!;

          return current.pathname === prior.pathname && current.identity === prior.identity;
        });
      } catch {
        return false;
      }
    };

    for (const [index, pair] of files.entries()) {
      if (!pair.bytes) continue;

      const { identity } = first[index]!;
      const descriptor = openSync(pair.installed, "r");

      try {
        if (
          windowsPackageStatIdentity(fstatSync(descriptor, { bigint: true })) !== identity ||
          !sameBytes(readFileSync(descriptor), pair.bytes) ||
          windowsPackageStatIdentity(fstatSync(descriptor, { bigint: true })) !== identity
        )
          return undefined;
      } finally {
        closeSync(descriptor);
      }
    }

    if (isCurrent()) return isCurrent;
  } catch {
    // Missing stable identity keeps the original issuer refusal.
  }

  return undefined;
}

function windowsPackagePhysicalIdentity(pair: WindowsPackagePathPair) {
  const captured = realpathSync.native(pair.captured);
  const installed = realpathSync.native(pair.installed);
  const capturedInfo = statSync(pair.captured, { bigint: true });
  const installedInfo = statSync(pair.installed, { bigint: true });

  const pathname = pathIdentity(installed);
  const identity = windowsPackageStatIdentity(installedInfo);
  const kindMatches = pair.bytes
    ? capturedInfo.isFile() &&
      installedInfo.isFile() &&
      installedInfo.size === BigInt(pair.bytes.byteLength)
    : capturedInfo.isDirectory() && installedInfo.isDirectory();

  if (
    pathIdentity(captured) !== pathname ||
    !kindMatches ||
    capturedInfo.ino <= 0n ||
    installedInfo.ino <= 0n ||
    windowsPackageStatIdentity(capturedInfo) !== identity
  )
    throw new TypeError("The Windows paths do not name the same physical package entry");

  return { pathname, identity };
}

function windowsPackageStatIdentity(info: BigIntStats): string {
  return [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

async function resolveInstalledSpecifier(
  importer: string,
  importerRequestedPath: string,
  specifier: string,
  conditions: readonly string[],
  cache: Map<string, PackageRecord>,
  installedModules: Map<string, InstalledModule>,
  graph: NativeModuleResolutionGraphV2 | { readonly version: 1 },
  ordinaryRuntime?: Readonly<{
    packageRecord: PackageRecord;
    ownerPathname: string;
    ownerBytes: Uint8Array;
    ownerRetirementPathname?: string;
  }>,
  ordinaryHosting?: Readonly<{
    hostingPackage: PackageRecord;
    runtimePackage: PackageRecord;
    hostingParser: InstalledDependency["hostingParser"];
  }>,
): Promise<InstalledDependency> {
  const { packageName, subpath } = splitPackageSpecifier(specifier);
  const importerPackage = await nearestPackage(importer, cache);
  const packageRecord =
    importerPackage.name === packageName
      ? importerPackage
      : await locateDependency(importer, packageName, cache);
  const selection = packageExportSelection(packageRecord, subpath, conditions);
  const requestedPath = containedPackagePath(packageRecord, selection.target);
  const expectedPath = await realpath(requestedPath);

  if (graph.version === 1) {
    const resolvedPath = await resolveEsmFile(specifier);

    if (expectedPath !== resolvedPath)
      throw new TypeError(
        `Installed import ${specifier} from ${importer} resolves differently from the executing Hosting ESM resolver`,
      );
  } else {
    if (pathIdentity(await realpath(importerRequestedPath)) !== pathIdentity(importer))
      throw new TypeError(`Installed import has no authenticated issuer path: ${specifier}`);

    const targetOwner = await packageContainingFile(expectedPath, packageName, cache);

    if (pathIdentity(targetOwner.root) !== pathIdentity(packageRecord.root))
      throw new TypeError(`Installed import escaped its selected package: ${specifier}`);

    const edges = graph.edges.filter(
      (edge) =>
        pathIdentity(edge.observed.from) === pathIdentity(importer) &&
        edge.observed.specifier === specifier,
    );
    const issuer = await readInstalledModule(importer, installedModules);
    const target = await readInstalledModule(expectedPath, installedModules);
    const issuerDigest = `sha256-${createHash("sha256").update(issuer.bytes).digest("hex")}`;
    const targetDigest = `sha256-${createHash("sha256").update(target.bytes).digest("hex")}`;
    const manifestDigest = `sha256-${createHash("sha256").update(packageRecord.manifestBytes).digest("hex")}`;
    const manifestPath = await realpath(packageRecord.manifestPath);
    const installed = {
      issuerPath: importer,
      issuerBytes: issuer.bytes,
      targetPath: expectedPath,
      targetBytes: target.bytes,
      manifestPath,
    };
    const alternate = edges.length === 0 && process.platform === "win32";
    const carrierAlias =
      alternate &&
      specifier === nativeRequestImportCarrier &&
      ordinaryRuntime?.ownerPathname === importer &&
      ordinaryRuntime?.packageRecord === packageRecord
        ? proveWindowsRuntimeSelfAlias(graph, packageRecord, specifier, subpath, installed)
        : undefined;
    const intrinsicsAlias =
      alternate &&
      specifier === nativeServerIntrinsics &&
      ordinaryRuntime?.ownerRetirementPathname === importer &&
      ordinaryRuntime?.packageRecord === packageRecord &&
      selection.conditionPath.length === 2 &&
      selection.conditionPath[0] === "./internal/server-intrinsics" &&
      (selection.conditionPath[1] === "node" || selection.conditionPath[1] === "bun")
        ? proveWindowsRuntimeSelfAlias(
            graph,
            packageRecord,
            specifier,
            subpath,
            installed,
            ordinaryRuntime,
          )
        : undefined;
    const aeoliaAlias =
      alternate &&
      (specifier === "aeolia" ||
        specifier === "aeolia/contract" ||
        (specifier === "aeolia/reactive" &&
          (pathIdentity(importer) ===
            pathIdentity(join(importerPackage.root, "dist/data/observation.js")) ||
            pathIdentity(importer) ===
              pathIdentity(join(importerPackage.root, "dist/development/data/observation.js"))))) &&
      ordinaryRuntime?.packageRecord === importerPackage
        ? proveWindowsDependencyAlias(
            graph,
            importerPackage,
            packageRecord,
            specifier,
            subpath,
            installed,
          )
        : undefined;
    const hostingAlias =
      alternate &&
      graph.mode === "production" &&
      ordinaryHosting?.hostingPackage === importerPackage &&
      ((ordinaryHosting.runtimePackage === packageRecord &&
        (specifier === "hesperia/routing" ||
          specifier === "hesperia/runtime" ||
          specifier === "hesperia/runtime/generated-assets" ||
          specifier === "hesperia/server")) ||
        specifier === "parse5")
        ? proveWindowsDependencyAlias(
            graph,
            importerPackage,
            packageRecord,
            specifier,
            subpath,
            installed,
          )
        : undefined;
    const parserAlias =
      alternate &&
      graph.mode === "production" &&
      ordinaryHosting?.hostingParser?.packageRecord === importerPackage &&
      ((specifier === "entities/decode" &&
        pathIdentity(importer) ===
          pathIdentity(join(importerPackage.root, "dist/tokenizer/index.js"))) ||
        (specifier === "entities/escape" &&
          pathIdentity(importer) ===
            pathIdentity(join(importerPackage.root, "dist/serializer/index.js"))))
        ? proveWindowsDependencyAlias(
            graph,
            importerPackage,
            packageRecord,
            specifier,
            subpath,
            installed,
          )
        : undefined;
    const alias = carrierAlias ?? intrinsicsAlias ?? aeoliaAlias ?? hostingAlias ?? parserAlias;
    const edge = edges[0] ?? alias?.edge;
    const capturedIssuerPath = alias?.issuerPath ?? importer;
    const capturedTargetPath = alias?.targetPath ?? expectedPath;
    const capturedManifestPath = alias?.manifestPath ?? manifestPath;
    const sources = (filename: string) =>
      graph.sources.filter((source) => pathIdentity(source.filename) === pathIdentity(filename));
    const issuerSources = sources(capturedIssuerPath);
    const targetSources = sources(capturedTargetPath);
    const manifests = graph.manifests.filter(
      (manifest) => pathIdentity(manifest.filename) === pathIdentity(capturedManifestPath),
    );
    const manifest = manifests[0];
    const effectiveConditions = [...new Set(conditions)].sort();
    const provenance = edge?.result.kind === "resolved" ? edge.result.provenance : undefined;
    const marker = provenance?.conditionPath;
    const capturedEntry =
      provenance !== undefined &&
      provenance.packageManifest === undefined &&
      provenance.packageName === undefined &&
      provenance.packageSubpath === undefined &&
      provenance.packageImport === undefined &&
      marker?.length === 2 &&
      (marker[0] === "generated-entry" || marker[0] === "compiler-entry") &&
      marker[1] === specifier;
    const ordinaryExport =
      provenance !== undefined &&
      provenance.packageName === packageName &&
      provenance.packageSubpath === subpath &&
      provenance.packageManifest !== undefined &&
      pathIdentity(provenance.packageManifest) === pathIdentity(capturedManifestPath) &&
      JSON.stringify(provenance.conditionPath) === JSON.stringify(selection.conditionPath);
    const manifestMatches =
      manifest !== undefined &&
      manifest.exportsPresent &&
      manifest.packageName === packageName &&
      manifest.digest === manifestDigest &&
      sameBytes(packageRecord.manifestBytes, new TextEncoder().encode(manifest.source));

    const issuerMismatch = (predicate: string): TypeError =>
      new TypeError(
        `Native resolver evidence differs from the installed issuer selection: ${specifier} (${predicate})`,
      );

    if (edges.length !== 1 && !alias) {
      const failure = issuerMismatch("edge-count");

      if (specifier === nativeRequestImportCarrier) {
        try {
          const carrierEdges = graph.edges.filter((item) => item.observed.specifier === specifier);
          const requestedIssuer = pathIdentity(importerRequestedPath);
          const issuerPath = pathIdentity(importer);
          const packageTail = "/node_modules/hesperia/";
          const tailStart = issuerPath.lastIndexOf(packageTail);
          const issuerTail = tailStart < 0 ? undefined : issuerPath.slice(tailStart);
          const capturedIssuers = new Set(
            carrierEdges.map((item) => pathIdentity(item.observed.from)),
          );

          const evidence = {
            exactIssuerEdges: edges.length,
            totalCarrierEdges: carrierEdges.length,
            requestedIssuerPresent: capturedIssuers.has(requestedIssuer),
            samePackageIssuerTail: [...capturedIssuers].some(
              (filename) => issuerTail !== undefined && filename.endsWith(issuerTail),
            ),
            installedIssuerDigestCaptured: graph.sources.some(
              (source) =>
                source.digest === issuerDigest &&
                capturedIssuers.has(pathIdentity(source.filename)),
            ),
            installedTargetPathCaptured: carrierEdges.some(
              (item) =>
                item.result.kind === "resolved" &&
                pathIdentity(item.result.filename) === pathIdentity(expectedPath),
            ),
            installedTargetDigestCaptured: carrierEdges.some(
              (item) => item.result.kind === "resolved" && item.result.digest === targetDigest,
            ),
          };

          failure.cause = new Error("Native carrier edge evidence " + JSON.stringify(evidence));
        } catch {
          throw failure;
        }
      }

      throw failure;
    }

    if (!edge) throw issuerMismatch("edge-missing");

    if (edge.observed.outcome !== "resolved") throw issuerMismatch("observed-outcome");

    if (edge.result.kind !== "resolved") throw issuerMismatch("result-kind");

    if (pathIdentity(edge.observed.resolvedFilename) !== pathIdentity(capturedTargetPath))
      throw issuerMismatch("observed-target");

    if (pathIdentity(edge.result.filename) !== pathIdentity(capturedTargetPath))
      throw issuerMismatch("result-target");

    if (edge.observed.resolvedDigest !== targetDigest)
      throw issuerMismatch("observed-target-digest");

    if (edge.result.digest !== targetDigest) throw issuerMismatch("result-target-digest");

    if (!sameBytes(target.bytes, new TextEncoder().encode(edge.result.source)))
      throw issuerMismatch("result-target-bytes");

    if (JSON.stringify(edge.result.provenance.conditions) !== JSON.stringify(effectiveConditions))
      throw issuerMismatch("condition-set");

    if (!ordinaryExport && !capturedEntry) throw issuerMismatch("export-provenance");

    if (issuerSources.length !== 1) throw issuerMismatch("issuer-source-count");

    if (issuerSources[0]!.digest !== issuerDigest) throw issuerMismatch("issuer-source-digest");

    if (!sameBytes(issuer.bytes, new TextEncoder().encode(issuerSources[0]!.source)))
      throw issuerMismatch("issuer-source-bytes");

    if (targetSources.length !== 1) throw issuerMismatch("target-source-count");

    if (targetSources[0]!.digest !== targetDigest) throw issuerMismatch("target-source-digest");

    if (!sameBytes(target.bytes, new TextEncoder().encode(targetSources[0]!.source)))
      throw issuerMismatch("target-source-bytes");

    if (ordinaryExport && (manifests.length !== 1 || !manifestMatches))
      throw issuerMismatch("ordinary-export-manifest");

    if (capturedEntry && manifests.length > 0 && (manifests.length !== 1 || !manifestMatches))
      throw issuerMismatch("captured-entry-manifest");

    if (carrierAlias && !carrierAlias.isCurrent()) throw issuerMismatch("carrier-alias-changed");

    if (intrinsicsAlias && !intrinsicsAlias.isCurrent())
      throw issuerMismatch("server-intrinsics-alias-changed");

    if (aeoliaAlias && !aeoliaAlias.isCurrent()) throw issuerMismatch("aeolia-alias-changed");

    if (hostingAlias && !hostingAlias.isCurrent()) throw issuerMismatch("hosting-alias-changed");

    if (
      parserAlias &&
      (!parserAlias.isCurrent() || ordinaryHosting?.hostingParser?.isCurrent?.() === false)
    )
      throw issuerMismatch("parser-alias-changed");

    if (
      graph.mode === "production" &&
      ordinaryHosting?.hostingPackage === importerPackage &&
      specifier === "parse5" &&
      pathIdentity(importer) === pathIdentity(join(importerPackage.root, "dist/server-render.js"))
    )
      return {
        pathname: expectedPath,
        requestedPath,
        packageRecord,
        hostingParser: { packageRecord, isCurrent: hostingAlias?.isCurrent },
      };
  }

  return { pathname: expectedPath, requestedPath, packageRecord };
}

async function resolveCapturedPackageImport(
  importerPathname: string,
  importerRequestedPath: string,
  packageRecord: PackageRecord,
  specifier: string,
  graph: NativeModuleResolutionGraphV2,
  installedModules: Map<string, InstalledModule>,
  conditions: readonly string[],
  windowsDiagnosticIssuer?: InstalledModule,
): Promise<ResolvedInstalledPath & { readonly packageRecord: PackageRecord }> {
  if (pathIdentity(await realpath(importerRequestedPath)) !== pathIdentity(importerPathname))
    throw new TypeError(`Installed private import has no authenticated issuer path: ${specifier}`);

  const scope = await readActualPackageImportScope(importerPathname, packageRecord);
  const effectiveConditions = [...new Set(conditions)].sort();
  const runtimeConditions = new Set(
    effectiveConditions.filter(
      (condition) =>
        condition !== "types" && !condition.startsWith("types@") && !condition.startsWith("types:"),
    ),
  );
  const selected = selectActualPackageImport(scope.manifest.imports, specifier, runtimeConditions);
  const target = await resolveActualPackageImportTarget(scope, selected.target);
  const module = await readInstalledModule(target.pathname, installedModules);
  const selectedDigest = `sha256-${createHash("sha256").update(module.bytes).digest("hex")}`;

  const matches = graph.edges.filter((edge) => {
    const observed = edge.observed;

    return (
      observed.outcome !== "external" &&
      pathIdentity(observed.from) === pathIdentity(importerPathname) &&
      observed.specifier === specifier &&
      observed.packageImportScope?.issuer.requested !== undefined &&
      pathIdentity(observed.packageImportScope.issuer.requested) ===
        pathIdentity(importerRequestedPath)
    );
  });

  const alias =
    matches.length === 0 && windowsDiagnosticIssuer && graph.mode === "production"
      ? proveWindowsPrivateImportAlias(graph, specifier, packageRecord, scope, target, {
          issuerPath: importerPathname,
          issuerRequestedPath: importerRequestedPath,
          issuer: windowsDiagnosticIssuer,
          target: module,
        })
      : undefined;
  const edge = matches.length === 1 ? matches[0] : alias?.edge;

  if (!edge) {
    const failure = new TypeError(
      `Native resolver has no unique issuer-owned ${specifier} request`,
    );

    if (windowsDiagnosticIssuer) {
      try {
        const evidence = observeWindowsPrivateImportIssuer(
          graph,
          specifier,
          importerPathname,
          importerRequestedPath,
          windowsDiagnosticIssuer,
          matches.length,
        );

        failure.cause = new Error(
          "Native private import issuer evidence " + JSON.stringify(evidence),
        );
      } catch {
        // A diagnostic failure cannot replace the original refusal.
      }
    }

    throw failure;
  }

  const observed = edge.observed;
  const result = edge.result;

  if (observed.outcome !== "resolved" || result.kind !== "resolved")
    throw new TypeError(
      `Native resolver did not resolve its private-map selection for ${specifier}`,
    );

  const capturedScope = observed.packageImportScope;

  if (
    !capturedScope ||
    capturedScope.kind !== "walked" ||
    capturedScope.terminal.kind !== "manifest" ||
    capturedScope.selection.kind !== "target" ||
    capturedScope.selection.key !== specifier ||
    capturedScope.selection.targetPath === null ||
    result.provenance.packageImport !== specifier ||
    result.provenance.packageSubpath !== undefined ||
    observed.provenance.packageImport !== specifier ||
    observed.provenance.packageSubpath !== undefined
  )
    throw new TypeError(
      `Native resolver did not capture a genuine private-map selection for ${specifier}`,
    );

  const manifestFilename = alias?.terminalPath.canonical ?? scope.terminal.path.canonical;
  const manifest = graph.manifests.find(
    (item) => pathIdentity(item.filename) === pathIdentity(manifestFilename),
  );

  if (
    !manifest ||
    !manifest.importsPresent ||
    manifest.digest !== scope.terminal.digest ||
    !sameBytes(scope.manifestBytes, new TextEncoder().encode(manifest.source)) ||
    manifest.packageName !== scope.manifest.name
  )
    throw new TypeError(
      `Native resolver private-map owner differs from installed bytes for ${specifier}`,
    );

  const actualScope: PackageImportScopeV2 = Object.freeze({
    kind: "walked",
    issuer:
      alias?.issuerPath ??
      Object.freeze({ requested: importerRequestedPath, canonical: importerPathname }),
    absent: alias?.absent ?? scope.absent,
    terminal: alias
      ? Object.freeze({ ...scope.terminal, path: alias.terminalPath })
      : scope.terminal,
    selection: Object.freeze({
      kind: "target",
      key: specifier,
      conditionPath: selected.conditionPath,
      targetPath:
        alias?.targetPath ??
        Object.freeze({ requested: target.requestedPath, canonical: target.pathname }),
    }),
  });
  const actualProvenance = Object.freeze({
    conditions: effectiveConditions,
    conditionPath: selected.conditionPath,
    ...(manifest.packageName === undefined ? {} : { packageName: manifest.packageName }),
    packageImport: specifier,
    packageManifest: alias?.provenanceManifest ?? scope.terminal.path.canonical,
  });
  const actualObserved = {
    from: alias?.observedFrom ?? importerPathname,
    specifier,
    outcome: "resolved",
    resolvedFilename: alias?.observedTarget ?? target.pathname,
    resolvedDigest: selectedDigest,
    conditionPath: selected.conditionPath,
    provenance: actualProvenance,
    packageImportScope: actualScope,
  };
  const actualResult = {
    kind: "resolved",
    filename: alias?.resultTarget ?? target.pathname,
    source: module.source,
    digest: selectedDigest,
    provenance: actualProvenance,
  };

  if (
    !sameBytes(module.bytes, new TextEncoder().encode(result.source)) ||
    result.digest !== selectedDigest ||
    JSON.stringify(observed) !== JSON.stringify(actualObserved) ||
    JSON.stringify(result) !== JSON.stringify(actualResult)
  )
    throw new TypeError(
      `Native resolver private-map evidence differs from the installed issuer selection: ${specifier}`,
    );

  const capturedPackage = alias ? { ...packageRecord, root: alias.packageRoot } : packageRecord;

  if (
    packageArtifactPath(packageRecord, target.pathname) !==
    packageArtifactPath(capturedPackage, result.filename)
  )
    throw new TypeError(
      `Native resolver private-map target differs from its captured package path: ${specifier}`,
    );

  if (alias && !alias.isCurrent())
    throw new TypeError(`Native resolver has no unique issuer-owned ${specifier} request`);

  return { ...target, packageRecord };
}

function proveWindowsPrivateImportAlias(
  graph: NativeModuleResolutionGraphV2,
  specifier: string,
  packageRecord: PackageRecord,
  actualScope: ActualPackageImportScope,
  actualTarget: ResolvedInstalledPath,
  installed: Readonly<{
    issuerPath: string;
    issuerRequestedPath: string;
    issuer: InstalledModule;
    target: InstalledModule;
  }>,
) {
  const rows = graph.edges.filter(({ observed }) => observed.specifier === specifier);
  const [edge] = rows;

  if (rows.length !== 1 || !edge) return undefined;

  const { observed, result } = edge;

  if (observed.outcome !== "resolved" || result.kind !== "resolved") return undefined;

  const scope = observed.packageImportScope;
  const provenanceManifest = result.provenance.packageManifest;

  if (
    !scope ||
    scope.kind !== "walked" ||
    scope.terminal.kind !== "manifest" ||
    scope.selection.kind !== "target" ||
    scope.selection.key !== specifier ||
    !scope.selection.targetPath ||
    !provenanceManifest ||
    observed.provenance.packageManifest !== provenanceManifest ||
    scope.absent.length !== actualScope.absent.length
  )
    return undefined;

  const issuerSource = graph.sources.find(
    ({ filename }) => pathIdentity(filename) === pathIdentity(observed.from),
  );
  const issuerDigest = `sha256-${createHash("sha256").update(installed.issuer.bytes).digest("hex")}`;

  if (issuerSource?.digest !== issuerDigest || issuerSource?.source !== installed.issuer.source)
    return undefined;

  const terminalPath = scope.terminal.path;
  const targetPath = scope.selection.targetPath;
  const packageRoot = dirname(terminalPath.canonical);
  const manifestRequestedRoot = dirname(terminalPath.requested);
  const issuerDisplacement = relative(packageRecord.root, installed.issuerPath);
  const targetDisplacement = relative(packageRecord.root, actualTarget.pathname);
  const targetRequestedDisplacement = relative(
    dirname(actualScope.terminal.path.requested),
    actualTarget.requestedPath,
  );

  if (
    !isContainedPath(issuerDisplacement) ||
    !isContainedPath(targetDisplacement) ||
    !isContainedPath(targetRequestedDisplacement)
  )
    return undefined;

  const issuerCoordinate = pathIdentity(join(packageRoot, issuerDisplacement));
  const targetCoordinate = pathIdentity(join(packageRoot, targetDisplacement));

  if (
    pathIdentity(observed.from) !== issuerCoordinate ||
    pathIdentity(scope.issuer.canonical) !== issuerCoordinate ||
    pathIdentity(targetPath.canonical) !== targetCoordinate ||
    pathIdentity(observed.resolvedFilename) !== targetCoordinate ||
    pathIdentity(result.filename) !== targetCoordinate ||
    pathIdentity(targetPath.requested) !==
      pathIdentity(join(manifestRequestedRoot, targetRequestedDisplacement)) ||
    pathIdentity(provenanceManifest) !== pathIdentity(terminalPath.canonical) ||
    basename(terminalPath.requested) !== "package.json" ||
    basename(terminalPath.canonical) !== "package.json"
  )
    return undefined;

  const requestedIssuerRoot = windowsPrivateIssuerRoot(scope.issuer.requested, issuerDisplacement);
  const installedRequestedIssuerRoot = windowsPrivateIssuerRoot(
    installed.issuerRequestedPath,
    issuerDisplacement,
  );

  if (!requestedIssuerRoot || !installedRequestedIssuerRoot) return undefined;

  const files: WindowsPackagePathPair[] = [
    { captured: packageRoot, installed: packageRecord.root },
    { captured: manifestRequestedRoot, installed: actualScope.packageRoot },
    { captured: requestedIssuerRoot, installed: packageRecord.root },
    { captured: installedRequestedIssuerRoot, installed: packageRecord.root },
  ];
  const pair = (captured: string, actual: string, bytes: Uint8Array) =>
    files.push({ captured, installed: actual, bytes });

  pair(observed.from, installed.issuerPath, installed.issuer.bytes);
  pair(scope.issuer.canonical, installed.issuerPath, installed.issuer.bytes);
  pair(scope.issuer.requested, installed.issuerRequestedPath, installed.issuer.bytes);
  pair(terminalPath.requested, actualScope.terminal.path.requested, packageRecord.manifestBytes);
  pair(terminalPath.canonical, actualScope.terminal.path.canonical, packageRecord.manifestBytes);
  pair(provenanceManifest, actualScope.terminal.path.canonical, packageRecord.manifestBytes);
  pair(targetPath.requested, actualTarget.requestedPath, installed.target.bytes);
  pair(targetPath.canonical, actualTarget.pathname, installed.target.bytes);
  pair(observed.resolvedFilename, actualTarget.pathname, installed.target.bytes);
  pair(result.filename, actualTarget.pathname, installed.target.bytes);

  const absent = new Set<string>();
  const isLocalPath = (path: string): boolean =>
    /^[A-Za-z]:[\\/]/u.test(path) && !path.includes(":", 2) && !path.includes("\0");

  for (const [index, captured] of scope.absent.entries()) {
    const actual = actualScope.absent[index];

    if (!actual) return undefined;

    for (const role of ["requested", "canonical"] as const) {
      const capturedPath = captured[role];
      const actualPath = actual[role];

      if (
        !isLocalPath(capturedPath) ||
        !isLocalPath(actualPath) ||
        basename(capturedPath) !== "package.json" ||
        basename(actualPath) !== "package.json"
      )
        return undefined;

      files.push({ captured: dirname(capturedPath), installed: dirname(actualPath) });
      absent.add(capturedPath);
      absent.add(actualPath);
    }
  }

  if (files.some((pair) => !isLocalPath(pair.captured) || !isLocalPath(pair.installed)))
    return undefined;

  const filesCurrent = proveWindowsPackageFiles(files);

  if (!filesCurrent) return undefined;

  const isCurrent = () =>
    filesCurrent() && [...absent].every(isAbsentWindowsManifest) && filesCurrent();

  if (!isCurrent()) return undefined;

  return {
    edge,
    packageRoot,
    issuerPath: scope.issuer,
    absent: scope.absent,
    terminalPath,
    targetPath,
    provenanceManifest,
    observedFrom: observed.from,
    observedTarget: observed.resolvedFilename,
    resultTarget: result.filename,
    isCurrent,
  };
}

function windowsPrivateIssuerRoot(filename: string, displacement: string): string | undefined {
  let root = filename;

  for (let depth = displacement.split(sep).length; depth > 0; depth--) root = dirname(root);

  if (pathIdentity(join(root, displacement)) === pathIdentity(filename)) return root;
  return undefined;
}

function isAbsentWindowsManifest(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (cause) {
    return isMissingFile(cause);
  }
}

function observeWindowsPrivateImportIssuer(
  graph: NativeModuleResolutionGraphV2,
  specifier: string,
  issuerPath: string,
  requestedPath: string,
  issuer: InstalledModule,
  exactIssuerEdges: number,
) {
  const canonicalIssuer = pathIdentity(issuerPath);
  const requestedIssuer = pathIdentity(requestedPath);
  let specifierEdges = 0;
  let canonicalOnlyEdges = 0;
  let requestedOnlyEdges = 0;
  let edgesWithoutRequestedIssuer = 0;
  let candidate: { readonly from: string; readonly requested: string | undefined } | undefined;

  for (const { observed } of graph.edges) {
    if (observed.specifier !== specifier || observed.outcome === "external") continue;

    const requested = observed.packageImportScope?.issuer.requested;
    const matchesCanonical = pathIdentity(observed.from) === canonicalIssuer;
    const matchesRequested = requested !== undefined && pathIdentity(requested) === requestedIssuer;

    specifierEdges++;
    candidate ??= { from: observed.from, requested };

    if (matchesCanonical && !matchesRequested) canonicalOnlyEdges++;

    if (matchesRequested && !matchesCanonical) requestedOnlyEdges++;

    if (requested === undefined) edgesWithoutRequestedIssuer++;
  }

  let issuerSourceMatches: boolean | null = null;
  let canonicalSameFileProven: boolean | null = null;
  let requestedSameFileProven: boolean | null = null;

  if (specifierEdges === 1 && candidate) {
    const candidateIssuer = pathIdentity(candidate.from);
    const source = graph.sources.find(({ filename }) => pathIdentity(filename) === candidateIssuer);
    const digest = `sha256-${createHash("sha256").update(issuer.bytes).digest("hex")}`;

    issuerSourceMatches = source?.digest === digest && source?.source === issuer.source;

    if (issuerSourceMatches && /^[A-Za-z]:[\\/]/u.test(candidate.from))
      canonicalSameFileProven =
        proveWindowsPackageFiles([
          { captured: candidate.from, installed: issuerPath, bytes: issuer.bytes },
        ]) !== undefined;

    if (issuerSourceMatches && candidate.requested && /^[A-Za-z]:[\\/]/u.test(candidate.requested))
      requestedSameFileProven =
        proveWindowsPackageFiles([
          { captured: candidate.requested, installed: requestedPath, bytes: issuer.bytes },
        ]) !== undefined;
  }

  return {
    specifierEdges,
    exactIssuerEdges,
    canonicalOnlyEdges,
    requestedOnlyEdges,
    edgesWithoutRequestedIssuer,
    issuerSourceMatches,
    canonicalSameFileProven,
    requestedSameFileProven,
  };
}

async function readActualPackageImportScope(
  importerPathname: string,
  packageRecord: PackageRecord,
): Promise<ActualPackageImportScope> {
  let directory = dirname(importerPathname);
  const absent: ResolutionPathV2[] = [];

  for (;;) {
    const canonicalDirectory = await realpath(directory);
    const packageDisplacement = relative(packageRecord.root, canonicalDirectory);

    if (
      packageDisplacement === ".." ||
      packageDisplacement.startsWith(`..${sep}`) ||
      isAbsolute(packageDisplacement)
    )
      throw new TypeError(
        `Installed private import escaped its actual issuer package: ${importerPathname}`,
      );

    if (basename(canonicalDirectory) === "node_modules")
      throw new TypeError(
        `Installed private import reached node_modules without an issuer manifest: ${importerPathname}`,
      );

    const requestedManifestPath = resolve(join(canonicalDirectory, "package.json"));
    let manifestBytes: Uint8Array;

    try {
      manifestBytes = new Uint8Array(await readFile(requestedManifestPath));
    } catch (cause) {
      if (!isMissingFile(cause))
        throw new TypeError(
          `Installed issuer manifest could not be read: ${requestedManifestPath}`,
          { cause },
        );

      absent.push(await absentResolutionPath(requestedManifestPath));
      const parent = dirname(canonicalDirectory);

      if (
        parent === canonicalDirectory ||
        pathIdentity(canonicalDirectory) === pathIdentity(packageRecord.root)
      )
        throw new TypeError(
          `Installed private import has no package manifest: ${importerPathname}`,
        );

      directory = parent;
      continue;
    }

    const canonicalManifestPath = await realpath(requestedManifestPath);
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(manifestBytes);
    let parsed: unknown;

    try {
      parsed = JSON.parse(source);
    } catch (cause) {
      throw new TypeError(`Installed issuer manifest is invalid JSON: ${requestedManifestPath}`, {
        cause,
      });
    }

    if (!isRecord(parsed))
      throw new TypeError(
        `Installed issuer manifest is not a JSON object: ${requestedManifestPath}`,
      );

    if (
      pathIdentity(canonicalDirectory) !== pathIdentity(packageRecord.root) ||
      pathIdentity(canonicalManifestPath) !==
        pathIdentity(await realpath(packageRecord.manifestPath)) ||
      !sameBytes(manifestBytes, packageRecord.manifestBytes)
    )
      throw new TypeError(
        `Installed issuer manifest differs from the selected package root: ${requestedManifestPath}`,
      );

    if (!Object.hasOwn(parsed, "imports") || !isRecord(parsed.imports))
      throw new TypeError(
        `Installed issuer manifest has no supported imports map: ${requestedManifestPath}`,
      );

    return {
      absent,
      manifest: parsed,
      manifestBytes,
      packageRoot: canonicalDirectory,
      terminal: Object.freeze({
        kind: "manifest",
        path: Object.freeze({ requested: requestedManifestPath, canonical: canonicalManifestPath }),
        digest: `sha256-${createHash("sha256").update(manifestBytes).digest("hex")}`,
      }),
    };
  }
}

async function absentResolutionPath(requestedPath: string): Promise<ResolutionPathV2> {
  const requested = resolve(requestedPath);
  let canonical = requested;

  try {
    canonical = await realpath(requested);
  } catch (cause) {
    if (!isMissingFile(cause))
      throw new TypeError(`An absent issuer path could not be identified: ${requested}`, { cause });
  }

  return Object.freeze({ requested, canonical });
}

function selectActualPackageImport(
  imports: unknown,
  specifier: string,
  conditions: ReadonlySet<string>,
): { readonly conditionPath: readonly string[]; readonly target: string } {
  if (!isRecord(imports))
    throw new TypeError(`Installed imports map is unsupported for ${specifier}`);

  const keys = Object.keys(imports);

  if (!Object.hasOwn(imports, specifier)) {
    if (keys.some((key) => packageImportPatternCouldMatch(key, specifier)))
      throw new TypeError(`Installed package import patterns are unsupported for ${specifier}`);

    throw new TypeError(`Installed package imports map does not select exact key ${specifier}`);
  }

  const selected = selectActualImportTarget(imports[specifier], conditions, [specifier]);

  if (selected.kind !== "target")
    throw new TypeError(`Installed package imports map has no supported target for ${specifier}`);

  return selected;
}

function packageImportPatternCouldMatch(key: string, specifier: string): boolean {
  const wildcard = key.indexOf("*");

  if (wildcard < 0) return false;

  const prefix = key.slice(0, wildcard);
  const suffix = key.slice(key.lastIndexOf("*") + 1);

  return (
    specifier.startsWith(prefix) &&
    specifier.endsWith(suffix) &&
    specifier.length >= prefix.length + suffix.length
  );
}

function selectActualImportTarget(
  value: unknown,
  conditions: ReadonlySet<string>,
  conditionPath: readonly string[],
):
  | { readonly kind: "target"; readonly conditionPath: readonly string[]; readonly target: string }
  | { readonly kind: "blocked" | "unsupported" | "no-match" } {
  if (value === null) return { kind: "blocked" };
  if (typeof value === "string") return { kind: "target", conditionPath, target: value };

  if (Array.isArray(value) || !isRecord(value) || Object.keys(value).some(isArrayIndexKey))
    return { kind: "unsupported" };

  for (const [condition, target] of Object.entries(value)) {
    if (!conditions.has(condition)) continue;

    const branch = selectActualImportTarget(target, conditions, [...conditionPath, condition]);

    if (branch.kind !== "no-match") return branch;
  }

  return { kind: "no-match" };
}

function isArrayIndexKey(key: string): boolean {
  if (!/^\d+$/u.test(key)) return false;

  const value = Number(key);

  return value < 4_294_967_295 && String(value) === key;
}

async function resolveActualPackageImportTarget(
  scope: ActualPackageImportScope,
  target: string,
): Promise<ResolvedInstalledPath> {
  if (
    !target.startsWith("./") ||
    target.includes("*") ||
    /[?#]/u.test(target) ||
    target.includes("\\") ||
    /%2f|%5c/iu.test(target)
  )
    throw new TypeError(`Installed package import target is unsupported: ${target}`);

  let decoded: string;

  try {
    decoded = decodeURIComponent(target);
  } catch (cause) {
    throw new TypeError(`Installed package import target has invalid encoding: ${target}`, {
      cause,
    });
  }

  if (
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded
      .slice(2)
      .split("/")
      .some((segment) => segment === "." || segment === ".." || segment === "node_modules")
  )
    throw new TypeError(`Installed package import target escapes its issuer package: ${target}`);

  const scopeDirectory = dirname(scope.terminal.path.requested);
  const requestedPath = resolve(scopeDirectory, decoded);

  const lexicalDisplacement = relative(scopeDirectory, requestedPath);

  if (!isContainedPath(lexicalDisplacement))
    throw new TypeError(`Installed package import target escapes its issuer package: ${target}`);

  let pathname: string;

  try {
    pathname = await realpath(requestedPath);
  } catch (cause) {
    if (isMissingFile(cause))
      throw new TypeError(`Installed package import target is absent: ${requestedPath}`, { cause });

    throw new TypeError(
      `Installed package import target could not be inspected: ${requestedPath}`,
      { cause },
    );
  }

  const scopeDirectoryCanonical = scope.packageRoot;
  const canonicalDisplacement = relative(scopeDirectoryCanonical, pathname);

  if (!isContainedPath(canonicalDisplacement))
    throw new TypeError(
      `Installed package import target resolves outside its issuer package: ${pathname}`,
    );

  const requestedExtension = extname(requestedPath).toLowerCase();
  const canonicalExtension = extname(pathname).toLowerCase();

  if (
    ![".js", ".mjs"].includes(requestedExtension) ||
    ![".js", ".mjs"].includes(canonicalExtension)
  )
    throw new TypeError(
      `Installed package import target is not a runtime JavaScript module: ${pathname}`,
    );

  return { pathname, requestedPath };
}

function isContainedPath(displacement: string): boolean {
  return (
    displacement.length > 0 &&
    displacement !== ".." &&
    !displacement.startsWith(`..${sep}`) &&
    !isAbsolute(displacement)
  );
}

type CapturedCloudflareProvider = {
  readonly issuer: string;
  readonly packageRecord: PackageRecord;
  readonly durableObject: ResolvedInstalledPath;
  readonly worker: ResolvedInstalledPath;
};

async function resolveCapturedCloudflareProvider(
  applicationRoot: string,
  targets: NativeClosureTargetsV2,
  policy: NativeTargetPolicyV1,
  packageCache: Map<string, PackageRecord>,
  installedModules: Map<string, InstalledModule>,
  frameworkRoots: readonly string[],
): Promise<CapturedCloudflareProvider> {
  const request = targets.server.checked.nativeRequestGraph;
  const graph = request.graph;

  if (
    graph.version !== 2 ||
    request.invocation.bootstrapRoots.length !== 6 ||
    request.invocation.requestRoots.length !== 2
  )
    throw new TypeError("Cloudflare provider requires its actual six native roots");

  const requestRoot = request.invocation.requestRoots[0]!;
  const checked = targets.server.checked.sources.inputs.filter(
    (item) => pathIdentity(item.filename) === pathIdentity(requestRoot),
  );
  const captured = graph.sources.filter(
    (item) => pathIdentity(item.filename) === pathIdentity(requestRoot),
  );

  if (
    checked.length !== 1 ||
    captured.length !== 1 ||
    checked[0]!.source !== captured[0]!.source ||
    checked[0]!.digest !== captured[0]!.digest
  )
    throw new TypeError("The generated request root is absent from the actual checked graph");

  const specifier = readNativeRequestFirstComposition(requestRoot, checked[0]!.source);
  const requestedIssuer = resolve(dirname(requestRoot), specifier);
  const displacement = relative(resolve(applicationRoot), requestedIssuer);

  if (
    !displacement ||
    displacement === ".." ||
    displacement.startsWith(".." + sep) ||
    isAbsolute(displacement)
  )
    throw new TypeError("The generated composition issuer escapes the caller application");

  let issuer = requestedIssuer;

  try {
    issuer = await realpath(requestedIssuer);
  } catch (cause) {
    if (!isMissingFile(cause)) throw cause;
  }

  const requestEdges = graph.edges.filter(
    (item) =>
      pathIdentity(item.observed.from) === pathIdentity(requestRoot) &&
      item.observed.specifier === specifier,
  );
  const requestEdge = requestEdges[0];

  if (
    requestEdges.length !== 1 ||
    !requestEdge ||
    requestEdge.observed.outcome !== "resolved" ||
    requestEdge.result.kind !== "resolved" ||
    pathIdentity(requestEdge.result.filename) !== pathIdentity(issuer)
  )
    throw new TypeError("The first checked composition differs from its captured native request");

  const issuerSource = graph.sources.filter(
    (item) => pathIdentity(item.filename) === pathIdentity(issuer),
  );
  const issuerChecked = targets.server.checked.sources.inputs.filter(
    (item) => pathIdentity(item.filename) === pathIdentity(issuer),
  );

  if (
    issuerSource.length !== 1 ||
    issuerChecked.length !== 1 ||
    issuerSource[0]!.source !== requestEdge.result.source ||
    issuerSource[0]!.digest !== requestEdge.result.digest ||
    issuerChecked[0]!.source !== issuerSource[0]!.source ||
    issuerChecked[0]!.digest !== issuerSource[0]!.digest
  )
    throw new TypeError("The first composition does not retain its checked native source");

  const provider = await locateVirtualApplicationDependency(
    issuer,
    "@hesperia/hosting-cloudflare",
    packageCache,
  );
  const selections: ResolvedInstalledPath[] = [];
  const roles = [
    {
      specifier: "@hesperia/hosting-cloudflare",
      subpath: ".",
      exportName: "StaticAuthorityDurableObject",
    },
    {
      specifier: "@hesperia/hosting-cloudflare/worker",
      subpath: "./worker",
      exportName: "ArtifactCache",
    },
  ] as const;
  const manifest = graph.manifests.filter(
    (item) => pathIdentity(item.filename) === pathIdentity(provider.manifestPath),
  );
  const manifestSource = new TextDecoder("utf-8", { fatal: true }).decode(provider.manifestBytes);
  const manifestDigest =
    "sha256-" + createHash("sha256").update(provider.manifestBytes).digest("hex");

  if (
    manifest.length !== 1 ||
    manifest[0]!.source !== manifestSource ||
    manifest[0]!.digest !== manifestDigest
  )
    throw new TypeError("The Cloudflare provider manifest differs from installed bytes");

  for (const role of roles) {
    const selected = exactPackageExport(provider, role.subpath, policy.conditions);
    const requestedPath = containedPackagePath(provider, selected.target);
    const pathname = await realpath(requestedPath);
    const owner = await packageContainingFile(pathname, provider.name, packageCache);

    if (owner.root !== provider.root)
      throw new TypeError("The provider export escaped its installed package");

    const rootModule = await readInstalledModule(pathname, installedModules);
    const classSpecifier = sharedReExportSpecifier(rootModule.exports, pathname, [role.exportName]);
    const leaf = await resolveRelativePath(requestedPath, classSpecifier, provider);
    const classModule = await readInstalledModule(leaf.pathname, installedModules);

    assertDirectExports(classModule.exports, [role.exportName], leaf.pathname);

    const edges = graph.edges.filter(
      (item) =>
        pathIdentity(item.observed.from) === pathIdentity(issuer) &&
        item.observed.specifier === role.specifier,
    );
    const edge = edges[0];

    if (
      edges.length !== 1 ||
      !edge ||
      edge.observed.outcome !== "resolved" ||
      edge.result.kind !== "resolved" ||
      pathIdentity(edge.result.filename) !== pathIdentity(pathname) ||
      edge.result.source !== rootModule.source ||
      edge.result.digest !==
        "sha256-" + createHash("sha256").update(rootModule.bytes).digest("hex") ||
      edge.result.provenance.packageName !== provider.name ||
      edge.result.provenance.packageSubpath !== role.subpath ||
      !edge.result.provenance.packageManifest ||
      pathIdentity(edge.result.provenance.packageManifest) !==
        pathIdentity(provider.manifestPath) ||
      JSON.stringify(edge.result.provenance.conditionPath) !==
        JSON.stringify(selected.conditionPath)
    )
      throw new TypeError("The actual provider resolver edge differs from the installed export");

    const checkedEdges = targets.server.checked.resolverGraph.edges.filter(
      (item) =>
        pathIdentity(item.observed.from) === pathIdentity(issuer) &&
        item.observed.specifier === role.specifier,
    );
    const checkedEdge = checkedEdges[0];

    if (
      checkedEdges.length !== 1 ||
      !checkedEdge ||
      checkedEdge.result.kind !== "resolved" ||
      pathIdentity(checkedEdge.result.filename) !== pathIdentity(pathname) ||
      checkedEdge.result.source !== rootModule.source ||
      checkedEdge.result.digest !== edge.result.digest
    )
      throw new TypeError("The final checked resolver chose a different provider source");

    selections.push({ pathname, requestedPath });
  }

  const roots = request.invocation.bootstrapRoots;
  const actual = [...frameworkRoots, selections[0]!.pathname, selections[1]!.pathname];

  if (
    actual.some((filename, index) => pathIdentity(filename) !== pathIdentity(roots[index]!)) ||
    new Set(actual.map(pathIdentity)).size !== actual.length
  )
    throw new TypeError("The six bootstrap roots differ from independent installed selections");

  return { issuer, packageRecord: provider, durableObject: selections[0]!, worker: selections[1]! };
}

async function locateVirtualApplicationDependency(
  importer: string,
  packageName: string,
  cache: Map<string, PackageRecord>,
): Promise<PackageRecord> {
  let current = dirname(importer);

  for (;;) {
    if (basename(current) === "node_modules") break;

    try {
      const manifestPath = join(current, "package.json");
      const data = parseManifest(new Uint8Array(await readFile(manifestPath)), manifestPath);

      if (data.name === packageName && data.exports !== undefined)
        return packageAtRoot(await realpath(current), cache);

      break;
    } catch (cause) {
      if (!isMissingFile(cause)) throw cause;
      const parent = dirname(current);

      if (parent === current) break;
      current = parent;
    }
  }

  current = dirname(importer);

  for (;;) {
    const candidate = join(current, "node_modules", ...packageName.split("/"));

    try {
      const root = await realpath(candidate);
      const found = await packageAtRoot(root, cache);

      if (found.name !== packageName)
        throw new TypeError("The installed application dependency has a different package name");

      return found;
    } catch (cause) {
      if (!isMissingFile(cause)) throw cause;
      const parent = dirname(current);

      if (parent === current)
        throw new TypeError("The application does not resolve its Cloudflare provider", { cause });

      current = parent;
    }
  }
}

function exactPackageExport(
  packageRecord: PackageRecord,
  subpath: string,
  conditions: readonly string[],
): { readonly target: string; readonly conditionPath: readonly string[] } {
  const exportsValue = packageRecord.manifest.exports;

  if (
    !isRecord(exportsValue) ||
    !Object.hasOwn(exportsValue, subpath) ||
    Object.keys(exportsValue).some((key) => !key.startsWith("."))
  )
    throw new TypeError("The installed provider has no exact subpath export");

  const active = new Set(conditions);
  const path: string[] = [subpath];
  let selected: unknown = exportsValue[subpath];

  while (isRecord(selected)) {
    const branch = Object.entries(selected).find(
      ([condition]) => condition === "default" || active.has(condition),
    );

    if (!branch) throw new TypeError("The installed provider has no matching export condition");
    path.push(branch[0]);
    selected = branch[1];
  }

  if (
    typeof selected !== "string" ||
    !selected.startsWith("./") ||
    selected.includes("?") ||
    selected.includes("#") ||
    selected !== packageExportTarget(packageRecord, subpath, conditions)
  )
    throw new TypeError("The installed provider export target is unsupported");

  return { target: selected, conditionPath: Object.freeze(path) };
}

function pathIdentity(pathname: string): string {
  const normalized = resolve(pathname).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

function splitPackageSpecifier(specifier: string): {
  readonly packageName: string;
  readonly subpath: string;
} {
  if (specifier.startsWith("#") || specifier.startsWith("/") || specifier.includes(":"))
    throw new TypeError(`Unsupported installed package import specifier: ${specifier}`);

  const segments = specifier.split("/");
  const packageName = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]!;

  if (!packageName || (packageName.startsWith("@") && segments.length < 2))
    throw new TypeError(`Invalid installed package import specifier: ${specifier}`);

  const rest = segments.slice(packageName.startsWith("@") ? 2 : 1);

  return { packageName, subpath: rest.length === 0 ? "." : `./${rest.join("/")}` };
}

async function nearestPackage(
  importer: string,
  cache: Map<string, PackageRecord>,
): Promise<PackageRecord> {
  let current = dirname(await realpath(importer));

  for (;;) {
    try {
      return await packageAtRoot(current, cache);
    } catch (cause) {
      if (!isMissingFile(cause)) throw cause;
      const parent = dirname(current);

      if (parent === current)
        throw new TypeError(`Installed importer has no owning package manifest: ${importer}`);

      current = parent;
    }
  }
}

async function packageAtRoot(
  root: string,
  cache: Map<string, PackageRecord>,
): Promise<PackageRecord> {
  const cached = cache.get(root);

  if (cached) return cached;

  const manifestPath = join(root, "package.json");
  const manifestBytes = new Uint8Array(await readFile(manifestPath));
  const manifest = parseManifest(manifestBytes, manifestPath);
  const name = readString(manifest.name, `${manifestPath}.name`);
  const record = Object.freeze({ name, root, manifestPath, manifestBytes, manifest });

  cache.set(root, record);

  return record;
}

async function locateDependency(
  importer: string,
  packageName: string,
  cache: Map<string, PackageRecord>,
): Promise<PackageRecord> {
  let current = dirname(await realpath(importer));

  for (;;) {
    const candidate = join(current, "node_modules", ...packageName.split("/"));
    let root: string;

    try {
      root = await realpath(candidate);
    } catch (cause) {
      if (!isMissingFile(cause)) throw cause;
      const parent = dirname(current);

      if (parent === current)
        throw new TypeError(`Installed package ${packageName} is not a dependency of ${importer}`, {
          cause,
        });

      current = parent;
      continue;
    }

    const packageRecord = await packageAtRoot(root, cache);

    if (packageRecord.name !== packageName)
      throw new TypeError(
        `Installed dependency at ${candidate} has unexpected package name ${packageRecord.name}`,
      );

    return packageRecord;
  }
}

async function readInstalledModule(
  pathname: string,
  cache: Map<string, InstalledModule>,
): Promise<InstalledModule> {
  const canonicalPath = await realpath(pathname);
  const cached = cache.get(canonicalPath);

  if (cached) return cached;

  if (!/\.(?:mjs|js)$/i.test(canonicalPath))
    throw new TypeError(`Installed native framework source is not JavaScript: ${canonicalPath}`);

  const bytes = new Uint8Array(await readFile(canonicalPath));
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const { specifiers, exports } = inspectNativeModule(canonicalPath, source);
  const module = Object.freeze({ bytes, source, specifiers, exports });

  cache.set(canonicalPath, module);

  return module;
}

function sharedReExportSpecifier(
  exports: ModuleExports,
  filename: string,
  names: readonly string[],
): string {
  const first = exports.reExports.get(names[0]!);

  if (!first || first.importedName !== names[0])
    throw new TypeError(`Installed export barrel does not directly map ${names[0]}: ${filename}`);

  for (const name of names) {
    const target = exports.reExports.get(name);

    if (!target || target.specifier !== first.specifier || target.importedName !== name)
      throw new TypeError(
        `Installed export barrel does not map ${name} through ${first.specifier}: ${filename}`,
      );
  }

  return first.specifier;
}

function assertDirectExports(
  module: ModuleExports,
  names: readonly string[],
  filename: string,
): void {
  for (const name of names)
    if (!module.localNames.has(name))
      throw new TypeError(`Installed module does not directly export ${name}: ${filename}`);
}

function packageArtifactPath(packageRecord: PackageRecord, pathname: string): string {
  const rel = relative(packageRecord.root, pathname).replaceAll("\\", "/");

  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    throw new TypeError(`Installed source escapes ${packageRecord.name}: ${pathname}`);

  return `${bootstrapPrefix}/${packageRecord.name}/${rel}`;
}

function selectPackage(packages: Map<string, PackageRecord>, packageRecord: PackageRecord): void {
  const previous = packages.get(packageRecord.name);

  if (previous && previous.root !== packageRecord.root)
    throw new TypeError(
      `Native framework capture selects multiple installed roots for ${packageRecord.name}`,
    );

  packages.set(packageRecord.name, packageRecord);
}

function workerdArtifactSpecifier(from: string, to: string): string {
  const displacement = posix.relative(posix.dirname(from), to);
  const specifier =
    displacement.length === 0
      ? "./" + posix.basename(to)
      : displacement.startsWith("../")
        ? displacement
        : "./" + displacement;
  const selected = posix.normalize(posix.join(posix.dirname(from), specifier));

  if (
    selected !== to ||
    selected === "." ||
    selected === ".." ||
    selected.startsWith("../") ||
    posix.isAbsolute(selected)
  )
    throw new TypeError("Installed Workerd import escapes its artifact namespace");

  return specifier;
}

function assertStagedBytes(
  stagedFiles: ReadonlyMap<string, Uint8Array>,
  artifactPath: string,
  installedBytes: Uint8Array,
): void {
  const staged = stagedFiles.get(artifactPath);

  if (!staged)
    throw new TypeError(`Native framework capture omits installed package path: ${artifactPath}`);

  if (
    staged.byteLength !== installedBytes.byteLength ||
    staged.some((byte, index) => byte !== installedBytes[index])
  )
    throw new TypeError(
      `Staged native framework bytes differ from the installed package: ${artifactPath}`,
    );
}

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);

  return value as Record<string, unknown>;
}

function readString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be a nonempty string`);

  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(cause: unknown): boolean {
  return cause !== null && typeof cause === "object" && "code" in cause && cause.code === "ENOENT";
}

function importKey(importerArtifactPath: string, specifier: string): string {
  return `${importerArtifactPath}\0${specifier}`;
}

function stagedUrl(directory: string, artifactPath: string): string {
  return pathToFileURL(join(directory, ...artifactPath.split("/"))).href;
}
