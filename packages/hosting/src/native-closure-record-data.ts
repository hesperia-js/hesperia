import { capturedSourceRequests } from "./native-source-requests.ts";
import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { snapshotJsonData } from "./hosting-record.ts";
import { resolveNativeTargetPolicy } from "./native-target-policy.ts";
import type {
  DevelopmentNativeTargetPolicyV1,
  NativeTargetPolicyV1,
} from "./native-target-policy.ts";
import type { ClosedClosureBindingsV1 } from "hesperia/runtime";

type NativeRuntime = "node" | "bun" | "workerd";
type ResolutionFailureCode =
  | "HOST_IMPORT"
  | "PACKAGE_IMPORT_UNSUPPORTED"
  | "MODULE_NOT_FOUND"
  | "PACKAGE_NOT_FOUND"
  | "INVALID_PACKAGE"
  | "INVALID_PACKAGE_TARGET"
  | "EXPORTS_NO_MATCH"
  | "EXPORTS_BLOCKED";
type ResolutionFailureCodeV2 = ResolutionFailureCode | "IMPORTS_NO_MATCH" | "IMPORTS_BLOCKED";
type NativePolicyProjection = {
  readonly version: 1;
  readonly binding: {
    readonly version: 1;
    readonly declaration: {
      readonly version: 1;
      readonly runtime: NativeRuntime;
      readonly profile: string;
    };
    readonly descriptorIdentity: string;
    readonly descriptorRevision: 1;
  };
  readonly moduleABI: "node-captured-esm-v1" | "bun-captured-esm-v1" | "workerd-module-worker-v1";
  readonly runtimeVersion: string;
  readonly conditions: readonly string[];
  readonly externalModules: readonly string[];
  readonly provenance: string;
};

interface NativeClosureSourceV1 {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
}

interface NativeClosureManifestV1 {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
  readonly packageName?: string;
  readonly exportsPresent: boolean;
}

/** A retained package manifest with exact V2 exports/imports presence facts. */
export interface NativeClosureManifestV2 {
  readonly filename: string;
  readonly source: string;
  readonly digest: string;
  readonly packageName?: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
}

/** A lexical request and the first identity observed for a filesystem path. */
export interface ResolutionPathV2 {
  readonly requested: string;
  readonly canonical: string;
}

/** The terminal reached by an issuer-owned package-scope walk. */
export type PackageScopeTerminalV2 =
  | { readonly kind: "manifest"; readonly path: ResolutionPathV2; readonly digest: string }
  | { readonly kind: "unavailable-manifest"; readonly path: ResolutionPathV2 }
  | { readonly kind: "node_modules" | "filesystem-root"; readonly path: ResolutionPathV2 };

/** Exact imports-map selection associated with a private package request. */
export type PackageImportSelectionV2 =
  | { readonly kind: "none" }
  | { readonly kind: "key"; readonly key: string; readonly conditionPath: readonly string[] }
  | {
      readonly kind: "target";
      readonly key: string;
      readonly conditionPath: readonly string[];
      readonly targetPath: ResolutionPathV2 | null;
    };

/** Issuer scope and map-selection facts retained on a V2 request edge. */
export type PackageImportScopeV2 =
  | {
      readonly issuer: ResolutionPathV2;
      readonly kind: "not-walked";
      readonly reason:
        | "invalid-specifier"
        | "generated-entry-collision"
        | "compiler-entry-collision"
        | "uncaptured-issuer"
        | "explicit-override";
    }
  | {
      readonly issuer: ResolutionPathV2;
      readonly kind: "walked";
      readonly absent: readonly ResolutionPathV2[];
      readonly terminal: PackageScopeTerminalV2;
      readonly selection: PackageImportSelectionV2;
    };

/** V2 provenance for exports, imports, generated aliases and direct entries. */
export type NativeResolutionProvenanceV2 = {
  readonly conditions: readonly string[];
  readonly conditionPath: readonly string[];
} & (
  | {
      readonly packageName?: string;
      readonly packageManifest: string;
      readonly packageSubpath: string;
      readonly packageImport?: never;
    }
  | {
      readonly packageName?: string;
      readonly packageManifest: string;
      readonly packageImport: string;
      readonly packageSubpath?: never;
    }
  | {
      readonly packageName?: never;
      readonly packageManifest?: never;
      readonly packageSubpath?: never;
      readonly packageImport?: never;
    }
);

/** Complete V2 ordinary resolver observation, including imports scope and refusals. */
export type ModuleObservedEdgeV2 = {
  readonly from: string;
  readonly specifier: string;
  readonly packageImportScope?: PackageImportScopeV2;
} & (
  | {
      readonly outcome: "resolved";
      readonly resolvedFilename: string;
      readonly resolvedDigest: string;
      readonly conditionPath: readonly string[];
      readonly provenance: NativeResolutionProvenanceV2;
      readonly failureCode?: never;
    }
  | {
      readonly outcome: "failed";
      readonly failureCode: ResolutionFailureCodeV2;
      readonly resolvedFilename?: never;
      readonly resolvedDigest?: never;
      readonly conditionPath?: never;
      readonly provenance?: never;
    }
);

export type NativeExternalObservedEdgeV2 = {
  readonly from: string;
  readonly specifier: string;
  readonly outcome: "external";
  readonly policyDigest: string;
};

export type ModuleResolutionResultV2 =
  | {
      readonly kind: "resolved";
      readonly filename: string;
      readonly source: string;
      readonly digest: string;
      readonly provenance: NativeResolutionProvenanceV2;
    }
  | {
      readonly kind: "failure";
      readonly code: ResolutionFailureCodeV2;
      readonly from: string;
      readonly specifier: string;
      readonly message: string;
    };

export interface ModuleResolutionRecordV2 {
  readonly observed: ModuleObservedEdgeV2;
  readonly result: ModuleResolutionResultV2;
}

export interface NativeModuleResolutionRecordV2 {
  readonly observed: ModuleObservedEdgeV2 | NativeExternalObservedEdgeV2;
  readonly result: ModuleResolutionResultV2 | NativeExternalResultV2;
}

export interface NativeExternalResultV2 {
  readonly kind: "external";
  readonly specifier: string;
  readonly policyDigest: string;
  readonly binding: NativePolicyProjection["binding"];
  readonly moduleABI: NativePolicyProjection["moduleABI"];
  readonly runtimeVersion: string;
  readonly conditions: readonly string[];
  readonly provenance: string;
}

interface NativeModuleResolutionGraphV1 {
  readonly version: 1;
  readonly target: "server";
  readonly mode: "development" | "production";
  readonly policy: NativePolicyProjection;
  readonly conditions: readonly string[];
  readonly overrides: Readonly<Record<string, never>>;
  readonly sources: readonly NativeClosureSourceV1[];
  readonly manifests: readonly NativeClosureManifestV1[];
  readonly edges: readonly NativeModuleResolutionRecordV1[];
}

export interface NativeModuleResolutionGraphV2 {
  readonly version: 2;
  readonly target: "server";
  readonly mode: "development" | "production";
  readonly policy: NativePolicyProjection;
  readonly conditions: readonly string[];
  readonly overrides: Readonly<Record<string, never>>;
  readonly sources: readonly NativeClosureSourceV1[];
  readonly manifests: readonly NativeClosureManifestV2[];
  readonly edges: readonly NativeModuleResolutionRecordV2[];
}

export type NativeModuleResolutionGraph =
  | NativeModuleResolutionGraphV1
  | NativeModuleResolutionGraphV2;

interface NativeModuleResolutionRecordV1 {
  readonly observed: NativeModuleObservedEdgeV1;
  readonly result: NativeModuleResolutionV1;
}

type NativeModuleObservedEdgeV1 =
  | {
      readonly from: string;
      readonly specifier: string;
      readonly outcome: "resolved";
      readonly resolvedFilename: string;
      readonly conditionPath: readonly string[];
    }
  | {
      readonly from: string;
      readonly specifier: string;
      readonly outcome: "failed";
      readonly failureCode: ResolutionFailureCode;
    }
  | {
      readonly from: string;
      readonly specifier: string;
      readonly outcome: "external";
      readonly policyDigest: string;
    };

type NativeModuleResolutionV1 =
  | {
      readonly kind: "resolved";
      readonly filename: string;
      readonly source: string;
      readonly digest: string;
      readonly provenance: NativeResolutionProvenanceV1;
    }
  | {
      readonly kind: "failure";
      readonly code: ResolutionFailureCode;
      readonly from: string;
      readonly specifier: string;
      readonly message: string;
    }
  | {
      readonly kind: "external";
      readonly specifier: string;
      readonly policyDigest: string;
      readonly binding: NativePolicyProjection["binding"];
      readonly moduleABI: NativePolicyProjection["moduleABI"];
      readonly runtimeVersion: string;
      readonly conditions: readonly string[];
      readonly provenance: string;
    };

interface NativeResolutionProvenanceV1 {
  readonly conditions: readonly string[];
  readonly conditionPath: readonly string[];
  readonly packageName?: string;
  readonly packageSubpath?: string;
  readonly packageManifest?: string;
}

interface NativeModuleResolutionInvocationV1<
  Mode extends "development" | "production" = "production",
> {
  readonly constructorRoot: string;
  readonly mode: Mode;
  readonly policy: NativePolicyProjection;
  readonly sourcePaths: readonly string[];
  readonly constructorGeneratedImports: null;
  readonly forkGeneratedImports: readonly (readonly [string, string])[];
  readonly requestRoots: readonly string[];
  readonly bootstrapRoots: readonly string[];
}

interface NativeRequestGraphV1 {
  readonly invocation: NativeModuleResolutionInvocationV1;
  readonly graph: NativeModuleResolutionGraphV1;
}

export interface NativeRequestGraphV2 {
  readonly invocation: NativeModuleResolutionInvocationV1;
  readonly graph: NativeModuleResolutionGraphV2;
}

/** Native request graph whose constructor and resolver snapshot selected development mode. */
export interface DevelopmentNativeRequestGraphV2 {
  readonly invocation: NativeModuleResolutionInvocationV1<"development">;
  readonly graph: NativeModuleResolutionGraphV2;
}

interface ModuleResolutionGraphV1 {
  readonly version: 1;
  readonly kind: "module-resolution-graph";
  readonly rootMapping: { readonly constructorRoot: string; readonly logicalRoot: "." };
  readonly mode: "development" | "production";
  readonly effectiveConditions: readonly string[];
  readonly overrides: Readonly<Record<string, string>>;
  readonly sources: readonly NativeClosureSourceV1[];
  readonly manifests: readonly NativeClosureManifestV1[];
  readonly edges: readonly ModuleResolutionRecordV1[];
}

export interface ModuleResolutionGraphV2 {
  readonly version: 2;
  readonly kind: "module-resolution-graph";
  readonly rootMapping: { readonly constructorRoot: string; readonly logicalRoot: "." };
  readonly mode: "development" | "production";
  readonly effectiveConditions: readonly string[];
  readonly overrides: Readonly<Record<string, string>>;
  readonly sources: readonly NativeClosureSourceV1[];
  readonly manifests: readonly NativeClosureManifestV2[];
  readonly edges: readonly ModuleResolutionRecordV2[];
}

export type ModuleResolutionGraph = ModuleResolutionGraphV1 | ModuleResolutionGraphV2;

interface ModuleResolutionRecordV1 {
  readonly observed: ModuleObservedEdgeV1;
  readonly result: ModuleResolutionResultV1;
}

type ModuleObservedEdgeV1 =
  | {
      readonly from: string;
      readonly specifier: string;
      readonly outcome: "resolved";
      readonly resolvedFilename: string;
      readonly conditionPath: readonly string[];
    }
  | {
      readonly from: string;
      readonly specifier: string;
      readonly outcome: "failed";
      readonly failureCode: ResolutionFailureCode;
    };

type ModuleResolutionResultV1 =
  | {
      readonly kind: "resolved";
      readonly filename: string;
      readonly source: string;
      readonly digest: string;
      readonly provenance: NativeResolutionProvenanceV1;
    }
  | {
      readonly kind: "failure";
      readonly code: ResolutionFailureCode;
      readonly from: string;
      readonly specifier: string;
      readonly message: string;
    };

type ModuleResolutionInvocationV1 =
  | {
      readonly operation: "construct";
      readonly constructorRoot: string;
      readonly mode: "development" | "production";
      readonly conditionsArgument: null;
      readonly effectiveConditions: readonly string[];
      readonly overrides: Readonly<Record<string, string>>;
      readonly sourcePaths: readonly string[];
      readonly generatedImports: readonly (readonly [string, string])[];
    }
  | {
      readonly operation: "forkWithGeneratedSources";
      readonly sourcePaths: readonly string[];
      readonly generatedImports: readonly (readonly [string, string])[];
    };

export type ModuleResolutionInvocationV2 =
  | {
      readonly operation: "construct";
      readonly constructorRoot: string;
      readonly mode: "development" | "production";
      readonly conditionsArgument: readonly string[] | null;
      readonly effectiveConditions: readonly string[];
      readonly overrides: Readonly<Record<string, string>>;
      readonly sourcePaths: readonly string[];
      readonly generatedImports: readonly (readonly [string, string])[];
    }
  | {
      readonly operation: "forkWithGeneratedSources";
      readonly sourcePaths: readonly string[];
      readonly generatedImports: readonly (readonly [string, string])[];
    };

export type ModuleResolutionInvocation =
  | ModuleResolutionInvocationV1
  | ModuleResolutionInvocationV2;

interface CheckedSourceEvidenceV1 {
  readonly version: 1;
  readonly rootModules: readonly { readonly filename: string; readonly digest: string }[];
  readonly inputs: readonly NativeClosureSourceV1[];
}

interface NativeServerResolverInvocationV1 {
  readonly constructorRoot: string;
  readonly sourcePaths: readonly string[];
  readonly generatedImports: readonly (readonly [string, string])[];
  readonly entrypoints: readonly string[];
}

interface BrowserResolverInvocationV1 extends NativeServerResolverInvocationV1 {
  readonly conditions: readonly string[];
}

interface NativeTargetClosureBaseV2<Target extends "server" | "resume"> {
  readonly version: 2;
  readonly kind: "hesperia-final-target-closure";
  readonly buildIdentity: string;
  readonly target: Target;
  readonly evidenceRef: "closure-evidence.json";
  readonly projectRoot: { readonly constructorPath: string; readonly logicalPath: "." };
}

/** A reconstructed request-import site; data alone does not issue import authority. @internal */
export interface NativeRequestImportWitnessSiteV1 {
  readonly routeId: string;
  readonly view: "page";
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly sourceSpan: { readonly start: number; readonly end: number };
  readonly componentId: string;
  readonly ownerParameterIndex: 0;
  readonly literalSpecifier: string;
  readonly descriptorExport: string;
  readonly carrierIndex: number;
  readonly compositionArtifact: string;
  readonly compositionExport: string;
}

/** Pair-bound candidate sites, before the independent source and output joins. @internal */
export interface NativeRequestImportWitnessV1 {
  readonly version: 1;
  readonly sites: readonly NativeRequestImportWitnessSiteV1[];
}

/** Complete target-private compiler closure fields reconstructed by the data reader. */
export interface NativeFinalServerClosureV2 extends NativeTargetClosureBaseV2<"server"> {
  readonly checked: {
    readonly sources: CheckedSourceEvidenceV1;
    readonly resolverInvocations: readonly ModuleResolutionInvocation[];
    readonly resolverGraph: ModuleResolutionGraph;
    readonly nativeRequestGraph: NativeRequestGraphV1 | NativeRequestGraphV2;
  };
  readonly delivered: {
    readonly invocation: NativeServerResolverInvocationV1;
    readonly resolverGraph: NativeModuleResolutionGraph;
  };
}

/** Complete resume target-private compiler closure fields reconstructed by the data reader. */
export interface NativeFinalResumeClosureV2 extends NativeTargetClosureBaseV2<"resume"> {
  readonly checked: {
    readonly sources: CheckedSourceEvidenceV1;
    readonly resolverInvocations: readonly ModuleResolutionInvocation[];
    readonly resolverGraph: ModuleResolutionGraph;
    readonly nativeRequestGraph: null;
    readonly enrolledWorkerdReplay?: Readonly<{
      index: number;
      checkpoint: unknown;
      invocation: unknown;
    }>;
  };
  readonly delivered: {
    readonly invocation: BrowserResolverInvocationV1;
    readonly resolverGraph: ModuleResolutionGraph;
  };
}

/** The closed server and resume target record union. */
export type NativeFinalTargetClosureV2 = NativeFinalServerClosureV2 | NativeFinalResumeClosureV2;

/** Rebuilt target pair plus the project-root identity shared by both records. */
export interface NativeClosureTargetsV2 {
  readonly server: NativeFinalServerClosureV2;
  readonly resume: NativeFinalResumeClosureV2;
  readonly projectRoot: { readonly constructorPath: string; readonly logicalPath: "." };
}

/** Reconstruct exact static plan references from the selected, verified target records. */
export function readNativeStaticClosureReferencePair(
  value: unknown,
  targets: NativeClosureTargetsV2,
  expectedBuildIdentity: string,
): ClosedClosureBindingsV1 {
  if (!expectedBuildIdentity)
    throw new TypeError("Static closure reference identity must be nonempty");

  const pair = dataFields(
    value,
    ["version", "buildIdentity", "serverClosure", "resumeClosure"],
    "static closure reference pair",
  );

  if (pair.get("version") !== 1 || pair.get("buildIdentity") !== expectedBuildIdentity)
    throw new TypeError("Static closure references belong to another build");

  const readReferenceParts = (
    input: unknown,
    target: "server" | "resume",
    graph: NativeFinalServerClosureV2 | NativeFinalResumeClosureV2,
  ): Pick<
    ClosedClosureBindingsV1["serverClosure"],
    "version" | "buildIdentity" | "evidenceRef" | "resolverGraphDigest"
  > => {
    const reference = dataFields(
      input,
      ["version", "buildIdentity", "target", "evidenceRef", "resolverGraphDigest"],
      "static " + target + " closure reference",
    );
    const evidenceRef = nonemptyString(
      reference.get("evidenceRef"),
      "static " + target + " evidence reference",
    );
    const pathParts = evidenceRef.split("/");

    if (
      reference.get("version") !== 2 ||
      reference.get("buildIdentity") !== expectedBuildIdentity ||
      reference.get("target") !== target ||
      evidenceRef.startsWith("/") ||
      evidenceRef.includes("\\") ||
      evidenceRef.includes("?") ||
      evidenceRef.includes("#") ||
      evidenceRef.includes("\0") ||
      pathParts.some((part) => part === "" || part === "." || part === "..")
    )
      throw new TypeError(
        "Static " + target + " closure reference has an invalid owner or artifact path",
      );

    const resolverGraphDigest = readDigest(
      reference.get("resolverGraphDigest"),
      "static " + target + " resolver digest",
    );
    const expectedDigest =
      "sha256-" + createHash("sha256").update(JSON.stringify(graph)).digest("hex");

    if (resolverGraphDigest !== expectedDigest)
      throw new TypeError(
        "Static " + target + " closure digest differs from its reconstructed target",
      );

    return Object.freeze({
      version: 2,
      buildIdentity: expectedBuildIdentity,
      evidenceRef,
      resolverGraphDigest,
    });
  };

  const serverParts = readReferenceParts(pair.get("serverClosure"), "server", targets.server);
  const resumeParts = readReferenceParts(pair.get("resumeClosure"), "resume", targets.resume);
  const serverClosure: ClosedClosureBindingsV1["serverClosure"] = Object.freeze({
    ...serverParts,
    target: "server",
  });
  const resumeClosure: ClosedClosureBindingsV1["resumeClosure"] = Object.freeze({
    ...resumeParts,
    target: "resume",
  });

  return Object.freeze({
    version: 1,
    buildIdentity: expectedBuildIdentity,
    serverClosure,
    resumeClosure,
  });
}

/** Server target reconstructed from an explicit Node/Bun development capture. */
export interface DevelopmentNativeFinalServerClosureV2 extends NativeTargetClosureBaseV2<"server"> {
  readonly checked: {
    readonly sources: CheckedSourceEvidenceV1;
    readonly resolverInvocations: readonly ModuleResolutionInvocationV2[];
    readonly resolverGraph: ModuleResolutionGraphV2;
    readonly nativeRequestGraph: DevelopmentNativeRequestGraphV2;
  };
  readonly delivered: {
    readonly invocation: NativeServerResolverInvocationV1;
    readonly resolverGraph: NativeModuleResolutionGraphV2;
  };
}

/** Resume target reconstructed from the same explicit Node/Bun development capture. */
export interface DevelopmentNativeFinalResumeClosureV2 extends NativeTargetClosureBaseV2<"resume"> {
  readonly checked: {
    readonly sources: CheckedSourceEvidenceV1;
    readonly resolverInvocations: readonly ModuleResolutionInvocationV2[];
    readonly resolverGraph: ModuleResolutionGraphV2;
    readonly nativeRequestGraph: null;
  };
  readonly delivered: {
    readonly invocation: BrowserResolverInvocationV1;
    readonly resolverGraph: ModuleResolutionGraphV2;
  };
}

/** Development server/resume target pair with one shared project-root identity. */
export interface DevelopmentNativeClosureTargetsV2 {
  readonly server: DevelopmentNativeFinalServerClosureV2;
  readonly resume: DevelopmentNativeFinalResumeClosureV2;
  readonly projectRoot: { readonly constructorPath: string; readonly logicalPath: "." };
}

type Fields = ReadonlyMap<string, unknown>;

const digestPattern = /^sha256-[0-9a-f]{64}$/u;

/**
 * Rebuild and validate the complete closed server/resume target pair emitted by the producer.
 * This checks own-data structure, retained bytes, policy projection, and internal graph joins;
 * it does not establish that a compiler emitted the data or that captured bytes were installed.
 * @param value - Exact `completedEvidence.targets` pair from the closed evidence envelope.
 * @param expectedBuildIdentity - Build identity already selected by the private caller.
 * @param policy - Hosting-owned native policy selected for this candidate.
 * @returns Fresh frozen target records in the producer's field and array order.
 * @throws {TypeError} If a key, digest, path, policy, graph edge or invocation relation is invalid.
 * @internal
 */
export function readNativeClosureTargets(
  value: unknown,
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
  replayScope?: "standalone-workerd",
): NativeClosureTargetsV2 {
  if (typeof expectedBuildIdentity !== "string" || expectedBuildIdentity.length === 0)
    throw new TypeError("Native closure build identity must be a nonempty string");

  const targets = dataFields(value, ["server", "resume"], "closure targets");

  if (
    replayScope === "standalone-workerd" &&
    (policy.moduleABI !== "workerd-module-worker-v1" ||
      !sameOrderedResolverData(policy, resolveNativeTargetPolicy(policy.binding.declaration)))
  )
    throw new TypeError("Enrolled Workerd replay requires the ordinary module-worker policy");

  const graphVersion = readResolverGraphCohort(targets, replayScope);

  if (replayScope === "standalone-workerd" && graphVersion !== 2)
    throw new TypeError("Enrolled Workerd replay requires V2 resolver graphs");

  const server =
    graphVersion === 1
      ? readTargetV1(targets.get("server"), "server", expectedBuildIdentity, policy)
      : readTargetV2(targets.get("server"), "server", expectedBuildIdentity, policy);
  const resume =
    graphVersion === 1
      ? readTargetV1(targets.get("resume"), "resume", expectedBuildIdentity, policy)
      : readTargetV2(
          targets.get("resume"),
          "resume",
          expectedBuildIdentity,
          policy,
          "production",
          replayScope,
        );

  if (JSON.stringify(server.projectRoot) !== JSON.stringify(resume.projectRoot))
    throw new TypeError("Server and resume project roots differ");

  if (graphVersion === 1) {
    if (
      JSON.stringify(server.checked.resolverGraph) !== JSON.stringify(resume.checked.resolverGraph)
    )
      throw new TypeError("Server and resume checked resolver graphs differ");

    if (
      JSON.stringify(server.checked.resolverInvocations) !==
      JSON.stringify(resume.checked.resolverInvocations)
    )
      throw new TypeError("Server and resume checked resolver invocations differ");
  } else {
    if (
      !sameRootModuleEvidence(
        server.projectRoot.constructorPath,
        server.checked.sources,
        resume.checked.sources,
      )
    )
      throw new TypeError("Server and resume checked root modules differ");
  }

  return Object.freeze({ server, resume, projectRoot: server.projectRoot });
}

function assertDevelopmentNativePolicy(
  policy: NativeTargetPolicyV1,
  label: string,
): asserts policy is DevelopmentNativeTargetPolicyV1 {
  const runtime = policy.binding.declaration.runtime;
  const expectedABI =
    runtime === "node"
      ? "node-captured-esm-v1"
      : runtime === "bun"
        ? "bun-captured-esm-v1"
        : undefined;

  if (expectedABI === undefined || policy.moduleABI !== expectedABI)
    throw new TypeError(label + " requires a matching Node or Bun native policy");
}

/**
 * Rebuild one complete development server/resume pair using the shared V2 validators.
 * All five resolver graphs must belong to the explicit Node/Bun development policy; no V1
 * fallback or production-policy reinterpretation is accepted.
 * @param value - Exact final `completedEvidence.targets` pair.
 * @param expectedBuildIdentity - Build identity selected by the Hosting request owner.
 * @param policy - Descriptor-correlated Node/Bun development policy.
 * @returns Frozen target records retaining the producer's field and array order.
 * @throws {TypeError} If any target, graph, policy, byte or provenance join is invalid.
 * @internal
 */
export function readDevelopmentNativeClosureTargets(
  value: unknown,
  expectedBuildIdentity: string,
  policy: DevelopmentNativeTargetPolicyV1,
): DevelopmentNativeClosureTargetsV2 {
  if (typeof expectedBuildIdentity !== "string" || expectedBuildIdentity.length === 0)
    throw new TypeError("Development native closure build identity must be a nonempty string");

  assertDevelopmentNativePolicy(policy, "Development native closure");

  const targets = dataFields(value, ["server", "resume"], "development closure targets");

  if (readResolverGraphCohort(targets) !== 2)
    throw new TypeError(
      "Development native closure requires one complete V2 resolver graph cohort",
    );

  const server = readTargetV2(
    targets.get("server"),
    "server",
    expectedBuildIdentity,
    policy,
    "development",
  );
  const resume = readTargetV2(
    targets.get("resume"),
    "resume",
    expectedBuildIdentity,
    policy,
    "development",
  );

  if (JSON.stringify(server.projectRoot) !== JSON.stringify(resume.projectRoot))
    throw new TypeError("Development server and resume project roots differ");

  if (
    !sameRootModuleEvidence(
      server.projectRoot.constructorPath,
      server.checked.sources,
      resume.checked.sources,
    )
  )
    throw new TypeError("Development server and resume checked root modules differ");

  return Object.freeze({ server, resume, projectRoot: server.projectRoot });
}

/** Strictly decode one development resolver graph cut through the shared V2 graph reader. */
export function readDevelopmentOrdinaryResolverGraphV2(
  value: unknown,
  target: "server" | "resume",
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: DevelopmentNativeTargetPolicyV1,
  generatedImports: readonly (readonly [string, string])[],
): ModuleResolutionGraphV2 {
  assertDevelopmentNativePolicy(policy, "Development ordinary resolver cut");

  const aliases = readGeneratedAliasTargets(
    generatedImports,
    "development resolver cut generated imports",
  );

  return readOrdinaryGraphV2(
    value,
    target,
    projectRoot,
    policy,
    aliases,
    `development ${target} resolver cut`,
    "development",
  );
}

/** Strictly decode a development native resolver graph cut through the shared V2 graph reader. */
export function readDevelopmentNativeResolverGraphV2(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: DevelopmentNativeTargetPolicyV1,
  generatedImports: readonly (readonly [string, string])[],
): NativeModuleResolutionGraphV2 {
  assertDevelopmentNativePolicy(policy, "Development native resolver cut");

  const aliases = readGeneratedAliasTargets(
    generatedImports,
    "development native resolver cut generated imports",
  );

  return readNativeGraphV2(
    value,
    policy,
    "development native resolver cut",
    projectRoot.constructorPath,
    aliases,
    "development",
  );
}

function readResumeCheckedFields(value: unknown, replayScope?: "standalone-workerd"): Fields {
  const required = replayScope === "standalone-workerd";

  if (required && !isRecordWithOwnKey(value, "enrolledWorkerdReplay"))
    throw new TypeError("Standalone Workerd server capture has no enrolled resolver replay");

  return dataFields(
    value,
    [
      "sources",
      "resolverInvocations",
      "resolverGraph",
      "nativeRequestGraph",
      ...(required ? ["enrolledWorkerdReplay"] : []),
    ],
    "resume.checked",
  );
}

function readResolverGraphCohort(targets: Fields, replayScope?: "standalone-workerd"): 1 | 2 {
  const server = dataFields(
    targets.get("server"),
    [
      "version",
      "kind",
      "buildIdentity",
      "target",
      "evidenceRef",
      "projectRoot",
      "checked",
      "delivered",
    ],
    "server target",
  );
  const serverChecked = dataFields(
    server.get("checked"),
    ["sources", "resolverInvocations", "resolverGraph", "nativeRequestGraph"],
    "server.checked",
  );
  const serverNativeRequest = serverChecked.get("nativeRequestGraph");
  const serverNativeGraph = ownDataField(
    serverNativeRequest,
    "graph",
    "server.checked.nativeRequestGraph",
  );
  const serverDelivered = dataFields(
    server.get("delivered"),
    ["invocation", "resolverGraph"],
    "server.delivered",
  );
  const resume = dataFields(
    targets.get("resume"),
    [
      "version",
      "kind",
      "buildIdentity",
      "target",
      "evidenceRef",
      "projectRoot",
      "checked",
      "delivered",
    ],
    "resume target",
  );
  const resumeChecked = readResumeCheckedFields(resume.get("checked"), replayScope);
  const resumeDelivered = dataFields(
    resume.get("delivered"),
    ["invocation", "resolverGraph"],
    "resume.delivered",
  );
  const versions = [
    readNestedGraphVersion(serverChecked.get("resolverGraph"), "server.checked.resolverGraph"),
    readNestedGraphVersion(serverNativeGraph, "server.checked.nativeRequestGraph.graph"),
    readNestedGraphVersion(serverDelivered.get("resolverGraph"), "server.delivered.resolverGraph"),
    readNestedGraphVersion(resumeChecked.get("resolverGraph"), "resume.checked.resolverGraph"),
    readNestedGraphVersion(resumeDelivered.get("resolverGraph"), "resume.delivered.resolverGraph"),
  ];
  const version = versions[0];

  if (version === undefined || versions.some((item) => item !== version))
    throw new TypeError("All five resolver graphs must use one V1 or V2 cohort");

  return version;
}

function readNestedGraphVersion(value: unknown, label: string): 1 | 2 {
  const version = ownDataField(value, "version", label);

  if (version !== 1 && version !== 2) throw new TypeError(`${label}.version is unsupported`);

  return version;
}

function readTargetV1(
  value: unknown,
  target: "server",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
): NativeFinalServerClosureV2;
function readTargetV1(
  value: unknown,
  target: "resume",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
): NativeFinalResumeClosureV2;
function readTargetV1(
  value: unknown,
  target: "server" | "resume",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
): NativeFinalServerClosureV2 | NativeFinalResumeClosureV2 {
  if (
    policy.binding.declaration.runtime === "workerd" ||
    policy.moduleABI === "workerd-module-worker-v1"
  )
    throw new TypeError("Workerd native closure requires V2 target records");

  const fields = dataFields(
    value,
    [
      "version",
      "kind",
      "buildIdentity",
      "target",
      "evidenceRef",
      "projectRoot",
      "checked",
      "delivered",
    ],
    `${target} target`,
  );

  if (
    fields.get("version") !== 2 ||
    fields.get("kind") !== "hesperia-final-target-closure" ||
    fields.get("buildIdentity") !== expectedBuildIdentity ||
    fields.get("target") !== target ||
    fields.get("evidenceRef") !== "closure-evidence.json"
  )
    throw new TypeError(`${target} target identity or version is invalid`);

  const projectRoot = readProjectRoot(fields.get("projectRoot"), `${target}.projectRoot`);
  const checkedFields = dataFields(
    fields.get("checked"),
    ["sources", "resolverInvocations", "resolverGraph", "nativeRequestGraph"],
    `${target}.checked`,
  );
  const checkedSources = readCheckedSources(
    checkedFields.get("sources"),
    projectRoot,
    `${target}.checked.sources`,
  );
  const generatedAliasTargets = readInvocationGeneratedAliasTargets(
    checkedFields.get("resolverInvocations"),
    `${target}.checked.resolverInvocations`,
  );
  const checkedGraph = readOrdinaryGraph(
    checkedFields.get("resolverGraph"),
    projectRoot,
    generatedAliasTargets,
    `${target}.checked.resolverGraph`,
  );
  const resolverInvocations = readModuleInvocations(
    checkedFields.get("resolverInvocations"),
    checkedGraph,
    projectRoot,
    `${target}.checked.resolverInvocations`,
  );
  const deliveredFields = dataFields(
    fields.get("delivered"),
    ["invocation", "resolverGraph"],
    `${target}.delivered`,
  );

  if (target === "server") {
    const nativeRequestGraph = readNativeRequestGraph(
      checkedFields.get("nativeRequestGraph"),
      projectRoot,
      policy,
      `${target}.checked.nativeRequestGraph`,
    );
    const deliveredInvocationFields = dataFields(
      deliveredFields.get("invocation"),
      ["constructorRoot", "sourcePaths", "generatedImports", "entrypoints"],
      `${target}.delivered.invocation`,
    );
    const deliveredAliasTargets = readGeneratedAliasTargets(
      deliveredInvocationFields.get("generatedImports"),
      `${target}.delivered.invocation.generatedImports`,
    );
    const deliveredGraphAliasTargets = new Map<string, string>();

    for (const [specifier, filename] of nativeRequestGraph.invocation.forkGeneratedImports)
      addGeneratedAliasTarget(
        deliveredGraphAliasTargets,
        specifier,
        filename,
        `${target}.checked.nativeRequestGraph.invocation.forkGeneratedImports`,
      );

    for (const [specifier, filename] of deliveredAliasTargets)
      addGeneratedAliasTarget(
        deliveredGraphAliasTargets,
        specifier,
        filename,
        `${target}.delivered.invocation.generatedImports`,
      );

    const deliveredGraph = readNativeGraph(
      deliveredFields.get("resolverGraph"),
      policy,
      `${target}.delivered.resolverGraph`,
      projectRoot.constructorPath,
      deliveredGraphAliasTargets,
    );
    const deliveredInvocation = readNativeServerInvocation(
      deliveredFields.get("invocation"),
      deliveredGraph,
      projectRoot,
      `${target}.delivered.invocation`,
    );

    assertCapturedFork(
      nativeRequestGraph.graph,
      deliveredGraph,
      `${target}.delivered.resolverGraph`,
    );
    assertForkEdges(
      nativeRequestGraph.graph.edges,
      deliveredGraph.edges,
      new Set(deliveredInvocation.generatedImports.map(([specifier]) => specifier)),
      `${target}.delivered.resolverGraph.edges`,
    );

    return Object.freeze({
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: expectedBuildIdentity,
      target,
      evidenceRef: "closure-evidence.json",
      projectRoot,
      checked: Object.freeze({
        sources: checkedSources,
        resolverInvocations,
        resolverGraph: checkedGraph,
        nativeRequestGraph,
      }),
      delivered: Object.freeze({ invocation: deliveredInvocation, resolverGraph: deliveredGraph }),
    });
  }

  if (checkedFields.get("nativeRequestGraph") !== null)
    throw new TypeError("resume.checked.nativeRequestGraph must be null");

  const deliveredGraph = readOrdinaryGraph(
    deliveredFields.get("resolverGraph"),
    projectRoot,
    generatedAliasTargets,
    `${target}.delivered.resolverGraph`,
  );
  const deliveredInvocation = readBrowserInvocation(
    deliveredFields.get("invocation"),
    deliveredGraph,
    projectRoot,
    `${target}.delivered.invocation`,
  );

  assertCapturedFork(checkedGraph, deliveredGraph, `${target}.delivered.resolverGraph`);
  assertForkEdges(
    checkedGraph.edges,
    deliveredGraph.edges,
    new Set(),
    `${target}.delivered.resolverGraph.edges`,
  );

  return Object.freeze({
    version: 2,
    kind: "hesperia-final-target-closure",
    buildIdentity: expectedBuildIdentity,
    target,
    evidenceRef: "closure-evidence.json",
    projectRoot,
    checked: Object.freeze({
      sources: checkedSources,
      resolverInvocations,
      resolverGraph: checkedGraph,
      nativeRequestGraph: null,
    }),
    delivered: Object.freeze({ invocation: deliveredInvocation, resolverGraph: deliveredGraph }),
  });
}

/** Decode candidate site data without treating it as a live-function capability. @internal */
export function readNativeRequestImportWitnessV1(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
): NativeRequestImportWitnessV1 {
  const fields = dataFields(value, ["version", "sites"], "requestImportWitness");

  if (fields.get("version") !== 1)
    throw new TypeError("The request-import witness has an invalid version");

  const aliases = new Map<string, string>();
  const indices = new Map<string, string>();
  let previous: NativeRequestImportWitnessSiteV1 | undefined;
  const sites = readArray(fields.get("sites"), "requestImportWitness.sites", (value, index) => {
    const label = `requestImportWitness.sites[${index}]`;
    const row = dataFields(
      value,
      [
        "routeId",
        "view",
        "sourceFilename",
        "sourceDigest",
        "sourceSpan",
        "componentId",
        "ownerParameterIndex",
        "literalSpecifier",
        "descriptorExport",
        "carrierIndex",
        "compositionArtifact",
        "compositionExport",
      ],
      label,
    );
    const span = dataFields(row.get("sourceSpan"), ["start", "end"], `${label}.sourceSpan`);
    const start = span.get("start");
    const end = span.get("end");
    const carrierIndex = row.get("carrierIndex");

    if (
      row.get("view") !== "page" ||
      row.get("ownerParameterIndex") !== 0 ||
      typeof start !== "number" ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      typeof end !== "number" ||
      !Number.isSafeInteger(end) ||
      end <= start ||
      typeof carrierIndex !== "number" ||
      !Number.isSafeInteger(carrierIndex) ||
      carrierIndex < 0
    )
      throw new TypeError(`${label} has an invalid view, Owner, span or carrier index`);

    const compositionArtifact = nonemptyString(
      row.get("compositionArtifact"),
      `${label}.compositionArtifact`,
    );
    const compositionExport = nonemptyString(
      row.get("compositionExport"),
      `${label}.compositionExport`,
    );

    if (
      compositionArtifact.startsWith("/") ||
      /^[A-Za-z]:/u.test(compositionArtifact) ||
      compositionArtifact.includes("\\") ||
      compositionArtifact.includes("\0") ||
      compositionArtifact.split("/").some((part) => !part || part === "." || part === "..") ||
      compositionExport === "then"
    )
      throw new TypeError(`${label} has an invalid composition artifact or export`);

    const site: NativeRequestImportWitnessSiteV1 = Object.freeze({
      routeId: nonemptyString(row.get("routeId"), `${label}.routeId`),
      view: "page",
      sourceFilename: readProjectFilename(
        nonemptyString(row.get("sourceFilename"), `${label}.sourceFilename`),
        projectRoot,
        `${label}.sourceFilename`,
      ),
      sourceDigest: readDigest(row.get("sourceDigest"), `${label}.sourceDigest`),
      sourceSpan: Object.freeze({ start, end }),
      componentId: nonemptyString(row.get("componentId"), `${label}.componentId`),
      ownerParameterIndex: 0,
      literalSpecifier: nonemptyString(row.get("literalSpecifier"), `${label}.literalSpecifier`),
      descriptorExport: nonemptyString(row.get("descriptorExport"), `${label}.descriptorExport`),
      carrierIndex,
      compositionArtifact,
      compositionExport,
    });

    if (previous && compareRequestImportSites(previous, site) >= 0)
      throw new TypeError("Request-import witness sites must have unique ordered positions");

    previous = site;

    const alias = JSON.stringify([compositionArtifact, compositionExport]);
    const binding = JSON.stringify([site.sourceFilename, site.sourceDigest, site.descriptorExport]);
    const oldBinding = aliases.get(alias);

    if (oldBinding !== undefined && oldBinding !== binding)
      throw new TypeError("A request-import composition export aliases different descriptors");

    aliases.set(alias, binding);

    const position = JSON.stringify([compositionArtifact, compositionExport, carrierIndex]);
    const identity = JSON.stringify([
      site.sourceFilename,
      site.sourceDigest,
      start,
      end,
      site.componentId,
      site.literalSpecifier,
    ]);
    const oldIdentity = indices.get(position);

    if (oldIdentity !== undefined && oldIdentity !== identity)
      throw new TypeError("A request-import carrier index aliases different source sites");

    indices.set(position, identity);
    return site;
  });

  if (sites.length === 0)
    throw new TypeError("A request-import witness must contain a selected site");

  return Object.freeze({ version: 1, sites });
}

function compareRequestImportSites(
  left: NativeRequestImportWitnessSiteV1,
  right: NativeRequestImportWitnessSiteV1,
): number {
  for (const [a, b] of [
    [left.routeId, right.routeId],
    [left.view, right.view],
    [left.sourceFilename, right.sourceFilename],
  ]) {
    if (a! < b!) return -1;
    if (a! > b!) return 1;
  }

  return (
    left.sourceSpan.start - right.sourceSpan.start || left.sourceSpan.end - right.sourceSpan.end
  );
}

function readTargetV2(
  value: unknown,
  target: "server",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
): NativeFinalServerClosureV2;
function readTargetV2(
  value: unknown,
  target: "resume",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
  expectedMode?: "production",
  replayScope?: "standalone-workerd",
): NativeFinalResumeClosureV2;
function readTargetV2(
  value: unknown,
  target: "server",
  expectedBuildIdentity: string,
  policy: DevelopmentNativeTargetPolicyV1,
  expectedMode: "development",
): DevelopmentNativeFinalServerClosureV2;
function readTargetV2(
  value: unknown,
  target: "resume",
  expectedBuildIdentity: string,
  policy: DevelopmentNativeTargetPolicyV1,
  expectedMode: "development",
): DevelopmentNativeFinalResumeClosureV2;
function readTargetV2(
  value: unknown,
  target: "server" | "resume",
  expectedBuildIdentity: string,
  policy: NativeTargetPolicyV1,
  expectedMode: "development" | "production" = "production",
  replayScope?: "standalone-workerd",
):
  | NativeFinalServerClosureV2
  | NativeFinalResumeClosureV2
  | DevelopmentNativeFinalServerClosureV2
  | DevelopmentNativeFinalResumeClosureV2 {
  const fields = dataFields(
    value,
    [
      "version",
      "kind",
      "buildIdentity",
      "target",
      "evidenceRef",
      "projectRoot",
      "checked",
      "delivered",
    ],
    `${target} target`,
  );

  if (
    fields.get("version") !== 2 ||
    fields.get("kind") !== "hesperia-final-target-closure" ||
    fields.get("buildIdentity") !== expectedBuildIdentity ||
    fields.get("target") !== target ||
    fields.get("evidenceRef") !== "closure-evidence.json"
  )
    throw new TypeError(`${target} target identity or version is invalid`);

  const projectRoot = readProjectRoot(fields.get("projectRoot"), `${target}.projectRoot`);
  const checkedFields =
    target === "resume"
      ? readResumeCheckedFields(fields.get("checked"), replayScope)
      : dataFields(
          fields.get("checked"),
          ["sources", "resolverInvocations", "resolverGraph", "nativeRequestGraph"],
          "server.checked",
        );
  const checkedSources = readCheckedSources(
    checkedFields.get("sources"),
    projectRoot,
    `${target}.checked.sources`,
  );
  const generatedAliasTargets = readInvocationGeneratedAliasTargets(
    checkedFields.get("resolverInvocations"),
    `${target}.checked.resolverInvocations`,
  );
  const checkedGraph = readOrdinaryGraphV2(
    checkedFields.get("resolverGraph"),
    target,
    projectRoot,
    policy,
    generatedAliasTargets,
    `${target}.checked.resolverGraph`,
    expectedMode === "development" ? "development" : undefined,
  );
  const resolverInvocations = readModuleInvocationsV2(
    checkedFields.get("resolverInvocations"),
    target,
    checkedGraph,
    policy,
    projectRoot,
    `${target}.checked.resolverInvocations`,
  );
  const deliveredFields = dataFields(
    fields.get("delivered"),
    ["invocation", "resolverGraph"],
    `${target}.delivered`,
  );

  if (target === "server") {
    const nativeRequestGraph =
      expectedMode === "development"
        ? readNativeRequestGraphV2(
            checkedFields.get("nativeRequestGraph"),
            projectRoot,
            policy,
            `${target}.checked.nativeRequestGraph`,
            "development",
          )
        : readNativeRequestGraphV2(
            checkedFields.get("nativeRequestGraph"),
            projectRoot,
            policy,
            `${target}.checked.nativeRequestGraph`,
          );
    const deliveredInvocationFields = dataFields(
      deliveredFields.get("invocation"),
      ["constructorRoot", "sourcePaths", "generatedImports", "entrypoints"],
      `${target}.delivered.invocation`,
    );
    const deliveredAliasTargets = readGeneratedAliasTargets(
      deliveredInvocationFields.get("generatedImports"),
      `${target}.delivered.invocation.generatedImports`,
    );
    const deliveredGraphAliasTargets = new Map<string, string>();

    for (const [specifier, filename] of nativeRequestGraph.invocation.forkGeneratedImports)
      addGeneratedAliasTarget(
        deliveredGraphAliasTargets,
        specifier,
        filename,
        `${target}.checked.nativeRequestGraph.invocation.forkGeneratedImports`,
      );

    for (const [specifier, filename] of deliveredAliasTargets)
      addGeneratedAliasTarget(
        deliveredGraphAliasTargets,
        specifier,
        filename,
        `${target}.delivered.invocation.generatedImports`,
      );

    const deliveredGraph = readNativeGraphV2(
      deliveredFields.get("resolverGraph"),
      policy,
      `${target}.delivered.resolverGraph`,
      projectRoot.constructorPath,
      deliveredGraphAliasTargets,
      expectedMode,
    );
    const deliveredInvocation = readNativeServerInvocation(
      deliveredFields.get("invocation"),
      deliveredGraph,
      projectRoot,
      `${target}.delivered.invocation`,
    );

    if (policy.conditions.includes("bun")) {
      const checkedEntries = new Map(
        checkedGraph.edges.map((edge) => [
          requestIdentity(edge.observed.from, edge.observed.specifier),
          edge,
        ]),
      );

      const originalSources = new Map(
        checkedGraph.sources.map((file) => [pathIdentity(file.filename), file.digest]),
      );
      const originalManifests = new Map(
        checkedGraph.manifests.map((file) => [pathIdentity(file.filename), file.digest]),
      );

      for (const graph of [nativeRequestGraph.graph, deliveredGraph]) {
        const sources = new Map(
          graph.sources.map((file) => [pathIdentity(file.filename), file.digest]),
        );
        const manifests = new Map(
          graph.manifests.map((file) => [pathIdentity(file.filename), file.digest]),
        );

        for (const edge of graph.edges) {
          const observed = edge.observed;
          const checked = checkedEntries.get(requestIdentity(observed.from, observed.specifier));
          const required =
            observed.outcome === "resolved" && observed.conditionPath[0] === "bun-require";
          const checkedRequire =
            checked?.observed.outcome === "resolved" &&
            checked.observed.conditionPath[0] === "bun-require";

          if (required || checkedRequire) {
            if (
              !required ||
              !checkedRequire ||
              !checked ||
              !sameOrderedResolverData(checked.result, edge.result) ||
              sources.get(pathIdentity(observed.from)) !==
                originalSources.get(pathIdentity(observed.from))
            )
              throw new TypeError("A Bun package require differs from its checked selection");

            continue;
          }

          const chosen =
            observed.outcome === "resolved" && observed.conditionPath[0] === "bun-build";
          const expected =
            checked?.observed.outcome === "resolved" &&
            checked.observed.conditionPath[0] === "bun-build";

          if (!chosen && !expected) continue;

          const issuer = pathIdentity(observed.from);
          const manifest = chosen && observed.provenance.packageManifest;

          if (
            !chosen ||
            !expected ||
            !manifest ||
            sources.get(issuer) !== originalSources.get(issuer) ||
            manifests.get(pathIdentity(manifest)) !==
              originalManifests.get(pathIdentity(manifest)) ||
            !sameOrderedResolverData(checked.result, edge.result)
          )
            throw new TypeError("A Native Bun package entry differs from its checked selection");
        }
      }
    }

    assertCapturedFork(
      nativeRequestGraph.graph,
      deliveredGraph,
      `${target}.delivered.resolverGraph`,
    );
    assertForkEdges(
      nativeRequestGraph.graph.edges,
      deliveredGraph.edges,
      new Set(deliveredInvocation.generatedImports.map(([specifier]) => specifier)),
      `${target}.delivered.resolverGraph.edges`,
    );

    if (expectedMode === "development") {
      if (
        !isDevelopmentNativeRequestGraph(nativeRequestGraph) ||
        deliveredGraph.mode !== "development"
      )
        throw new TypeError(`${target} development target has a production native resolver graph`);

      const developmentServerTarget: DevelopmentNativeFinalServerClosureV2 = Object.freeze({
        version: 2,
        kind: "hesperia-final-target-closure",
        buildIdentity: expectedBuildIdentity,
        target,
        evidenceRef: "closure-evidence.json",
        projectRoot,
        checked: Object.freeze({
          sources: checkedSources,
          resolverInvocations,
          resolverGraph: checkedGraph,
          nativeRequestGraph,
        }),
        delivered: Object.freeze({
          invocation: deliveredInvocation,
          resolverGraph: deliveredGraph,
        }),
      });

      return developmentServerTarget;
    }

    if (!isProductionNativeRequestGraph(nativeRequestGraph) || deliveredGraph.mode !== "production")
      throw new TypeError(`${target} production target has a development native resolver graph`);

    const productionServerTarget: NativeFinalServerClosureV2 = Object.freeze({
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: expectedBuildIdentity,
      target,
      evidenceRef: "closure-evidence.json",
      projectRoot,
      checked: Object.freeze({
        sources: checkedSources,
        resolverInvocations,
        resolverGraph: checkedGraph,
        nativeRequestGraph,
      }),
      delivered: Object.freeze({ invocation: deliveredInvocation, resolverGraph: deliveredGraph }),
    });

    return productionServerTarget;
  }

  if (checkedFields.get("nativeRequestGraph") !== null)
    throw new TypeError("resume.checked.nativeRequestGraph must be null");

  const deliveredGraph = readOrdinaryGraphV2(
    deliveredFields.get("resolverGraph"),
    target,
    projectRoot,
    policy,
    generatedAliasTargets,
    `${target}.delivered.resolverGraph`,
    expectedMode === "development" ? "development" : undefined,
  );
  const deliveredInvocation = readBrowserInvocation(
    deliveredFields.get("invocation"),
    deliveredGraph,
    projectRoot,
    `${target}.delivered.invocation`,
  );

  assertCapturedFork(checkedGraph, deliveredGraph, `${target}.delivered.resolverGraph`);
  assertForkEdges(
    checkedGraph.edges,
    deliveredGraph.edges,
    new Set(),
    `${target}.delivered.resolverGraph.edges`,
  );

  if (expectedMode === "development") {
    if (checkedGraph.mode !== "development" || deliveredGraph.mode !== "development")
      throw new TypeError(`${target} development target has a production resolver graph`);

    const developmentResumeTarget: DevelopmentNativeFinalResumeClosureV2 = Object.freeze({
      version: 2,
      kind: "hesperia-final-target-closure",
      buildIdentity: expectedBuildIdentity,
      target,
      evidenceRef: "closure-evidence.json",
      projectRoot,
      checked: Object.freeze({
        sources: checkedSources,
        resolverInvocations,
        resolverGraph: checkedGraph,
        nativeRequestGraph: null,
      }),
      delivered: Object.freeze({ invocation: deliveredInvocation, resolverGraph: deliveredGraph }),
    });

    return developmentResumeTarget;
  }

  const enrolled = replayScope === "standalone-workerd";

  if (enrolled && (checkedGraph.mode !== "production" || deliveredGraph.mode !== "production"))
    throw new TypeError("Enrolled Workerd replay requires production browser resolver graphs");

  const enrolledWorkerdReplay = enrolled
    ? readEnrolledWorkerdReplay(
        checkedFields.get("enrolledWorkerdReplay"),
        resolverInvocations,
        checkedGraph,
        deliveredInvocation,
        generatedAliasTargets,
      )
    : undefined;
  const resumeTarget: NativeFinalResumeClosureV2 = Object.freeze({
    version: 2,
    kind: "hesperia-final-target-closure",
    buildIdentity: expectedBuildIdentity,
    target,
    evidenceRef: "closure-evidence.json",
    projectRoot,
    checked: Object.freeze({
      sources: checkedSources,
      resolverInvocations,
      resolverGraph: checkedGraph,
      nativeRequestGraph: null,
      ...(enrolledWorkerdReplay ? { enrolledWorkerdReplay } : {}),
    }),
    delivered: Object.freeze({ invocation: deliveredInvocation, resolverGraph: deliveredGraph }),
  });

  return resumeTarget;
}

function isDevelopmentNativeRequestGraph(
  value: NativeRequestGraphV2 | DevelopmentNativeRequestGraphV2,
): value is DevelopmentNativeRequestGraphV2 {
  return value.invocation.mode === "development";
}

function isProductionNativeRequestGraph(
  value: NativeRequestGraphV2 | DevelopmentNativeRequestGraphV2,
): value is NativeRequestGraphV2 {
  return value.invocation.mode === "production";
}

function readProjectRoot(value: unknown, label: string): NativeFinalServerClosureV2["projectRoot"] {
  const fields = dataFields(value, ["constructorPath", "logicalPath"], label);
  const constructorPath = stringField(fields, "constructorPath", label);

  assertAbsolutePath(constructorPath, `${label}.constructorPath`);

  if (
    constructorPath !== slash(pathApiFor(constructorPath).resolve(constructorPath)) ||
    fields.get("logicalPath") !== "."
  )
    throw new TypeError(`${label} is not the canonical project-root mapping`);

  return Object.freeze({ constructorPath, logicalPath: "." });
}

function readCheckedSources(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): CheckedSourceEvidenceV1 {
  const fields = dataFields(value, ["version", "rootModules", "inputs"], label);

  if (fields.get("version") !== 1) throw new TypeError(`${label}.version is unsupported`);

  const inputs = readArray(fields.get("inputs"), `${label}.inputs`, (item, index) => {
    const itemLabel = `${label}.inputs[${index}]`;
    const input = dataFields(item, ["filename", "digest", "source"], itemLabel);
    const filename = readProjectFilename(
      stringField(input, "filename", itemLabel),
      projectRoot,
      `${itemLabel}.filename`,
    );
    const digest = readDigest(input.get("digest"), `${itemLabel}.digest`);
    const source = stringField(input, "source", itemLabel);

    assertContentDigest(source, digest, `${itemLabel}.source`);

    return Object.freeze({ filename, digest, source });
  });
  const inputsByPath = uniqueByPath(
    inputs,
    (item) => resolveCaptured(projectRoot.constructorPath, item.filename),
    `${label}.inputs`,
  );
  const rootModules = readArray(
    fields.get("rootModules"),
    `${label}.rootModules`,
    (item, index) => {
      const itemLabel = `${label}.rootModules[${index}]`;
      const root = dataFields(item, ["filename", "digest"], itemLabel);
      const filename = readProjectFilename(
        stringField(root, "filename", itemLabel),
        projectRoot,
        `${itemLabel}.filename`,
      );
      const digest = readDigest(root.get("digest"), `${itemLabel}.digest`);
      const input = inputsByPath.get(
        pathIdentity(resolveCaptured(projectRoot.constructorPath, filename)),
      );

      if (!input || input.digest !== digest)
        throw new TypeError(`${itemLabel} does not identify an exact checked input`);

      return Object.freeze({ filename, digest });
    },
  );

  const rootPaths = new Set<string>();

  for (const root of rootModules) {
    const key = pathIdentity(resolveCaptured(projectRoot.constructorPath, root.filename));

    if (rootPaths.has(key))
      throw new TypeError(`${label}.rootModules contains duplicate path identities`);

    rootPaths.add(key);
  }

  return Object.freeze({ version: 1, rootModules, inputs });
}

function readOrdinaryGraph(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  generatedAliasTargets: ReadonlyMap<string, string>,
  label: string,
): ModuleResolutionGraphV1 {
  const fields = dataFields(
    value,
    [
      "version",
      "kind",
      "rootMapping",
      "mode",
      "effectiveConditions",
      "overrides",
      "sources",
      "manifests",
      "edges",
    ],
    label,
  );

  if (fields.get("version") !== 1 || fields.get("kind") !== "module-resolution-graph")
    throw new TypeError(`${label} has an unsupported resolver graph version or kind`);

  const rootMappingFields = dataFields(
    fields.get("rootMapping"),
    ["constructorRoot", "logicalRoot"],
    `${label}.rootMapping`,
  );
  const constructorRoot = stringField(rootMappingFields, "constructorRoot", `${label}.rootMapping`);

  assertAbsolutePath(
    constructorRoot,
    `${label}.rootMapping.constructorRoot`,
    projectRoot.constructorPath,
  );

  if (
    constructorRoot !== slash(pathApiFor(constructorRoot).resolve(constructorRoot)) ||
    pathIdentity(constructorRoot) !== pathIdentity(projectRoot.constructorPath) ||
    rootMappingFields.get("logicalRoot") !== "."
  )
    throw new TypeError(`${label}.rootMapping does not match projectRoot`);

  const mode = fields.get("mode");

  if (mode !== "development" && mode !== "production")
    throw new TypeError(`${label}.mode is invalid`);

  const effectiveConditions = readStringArray(
    fields.get("effectiveConditions"),
    `${label}.effectiveConditions`,
  );

  if (!sameStrings(effectiveConditions, sortedStrings(["browser", "import", mode, "default"])))
    throw new TypeError(`${label}.effectiveConditions do not match the browser resolver mode`);

  const overrides = readStringRecord(fields.get("overrides"), `${label}.overrides`);
  const sources = readArray(fields.get("sources"), `${label}.sources`, (item, index) =>
    readSource(item, `${label}.sources[${index}]`, projectRoot.constructorPath),
  );
  const manifests = readArray(fields.get("manifests"), `${label}.manifests`, (item, index) =>
    readManifest(item, `${label}.manifests[${index}]`, projectRoot.constructorPath),
  );
  const sourcesByPath = uniqueByPath(sources, (item) => item.filename, `${label}.sources`);
  const manifestsByPath = uniqueByPath(manifests, (item) => item.filename, `${label}.manifests`);
  const edges = readArray(fields.get("edges"), `${label}.edges`, (item, index) =>
    readOrdinaryEdge(
      item,
      sourcesByPath,
      manifestsByPath,
      effectiveConditions,
      overrides,
      generatedAliasTargets,
      projectRoot.constructorPath,
      `${label}.edges[${index}]`,
    ),
  );

  assertUniqueRequests(edges, `${label}.edges`);

  return Object.freeze({
    version: 1,
    kind: "module-resolution-graph",
    rootMapping: Object.freeze({ constructorRoot, logicalRoot: "." }),
    mode,
    effectiveConditions,
    overrides,
    sources,
    manifests,
    edges,
  });
}

function readOrdinaryGraphV2(
  value: unknown,
  target: "server" | "resume",
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: NativeTargetPolicyV1,
  generatedAliasTargets: ReadonlyMap<string, string>,
  label: string,
  requiredMode?: "development" | "production",
): ModuleResolutionGraphV2 {
  const fields = dataFields(
    value,
    [
      "version",
      "kind",
      "rootMapping",
      "mode",
      "effectiveConditions",
      "overrides",
      "sources",
      "manifests",
      "edges",
    ],
    label,
  );

  if (fields.get("version") !== 2 || fields.get("kind") !== "module-resolution-graph")
    throw new TypeError(`${label} has an unsupported resolver graph version or kind`);

  const rootMappingFields = dataFields(
    fields.get("rootMapping"),
    ["constructorRoot", "logicalRoot"],
    `${label}.rootMapping`,
  );
  const constructorRoot = stringField(rootMappingFields, "constructorRoot", `${label}.rootMapping`);

  assertAbsolutePath(
    constructorRoot,
    `${label}.rootMapping.constructorRoot`,
    projectRoot.constructorPath,
  );

  if (
    constructorRoot !== slash(pathApiFor(constructorRoot).resolve(constructorRoot)) ||
    pathIdentity(constructorRoot) !== pathIdentity(projectRoot.constructorPath) ||
    rootMappingFields.get("logicalRoot") !== "."
  )
    throw new TypeError(`${label}.rootMapping does not match projectRoot`);

  const mode = fields.get("mode");

  if (mode !== "development" && mode !== "production")
    throw new TypeError(`${label}.mode is invalid`);

  if (target === "server" && mode !== "production" && requiredMode === undefined)
    throw new TypeError(`${label}.mode must be production for native server checking`);

  if (requiredMode !== undefined && mode !== requiredMode)
    throw new TypeError(`${label}.mode must be ${requiredMode} for this resolver graph`);

  const effectiveConditions = readStringArray(
    fields.get("effectiveConditions"),
    `${label}.effectiveConditions`,
  );
  const expectedConditions =
    target === "server"
      ? sortedStrings(policy.conditions)
      : sortedStrings(["browser", "import", mode, "default"]);

  if (!sameStrings(effectiveConditions, expectedConditions))
    throw new TypeError(
      `${label}.effectiveConditions do not match the selected ${target} resolver domain`,
    );

  const overrides = readStringRecord(fields.get("overrides"), `${label}.overrides`);

  if (target === "server" && Reflect.ownKeys(overrides).length !== 0)
    throw new TypeError(`${label}.overrides must be empty for server checking`);

  const sources = readArray(fields.get("sources"), `${label}.sources`, (item, index) =>
    readSource(item, `${label}.sources[${index}]`, projectRoot.constructorPath),
  );
  const manifests = readArray(fields.get("manifests"), `${label}.manifests`, (item, index) =>
    readManifestV2(item, `${label}.manifests[${index}]`, projectRoot.constructorPath),
  );
  const sourcesByPath = uniqueByPath(sources, (item) => item.filename, `${label}.sources`);
  const manifestsByPath = uniqueByPath(manifests, (item) => item.filename, `${label}.manifests`);
  const edges = readArray(fields.get("edges"), `${label}.edges`, (item, index) =>
    readOrdinaryEdgeV2(
      item,
      sourcesByPath,
      manifestsByPath,
      effectiveConditions,
      overrides,
      generatedAliasTargets,
      projectRoot.constructorPath,
      `${label}.edges[${index}]`,
    ),
  );

  assertUniqueRequests(edges, `${label}.edges`);

  return Object.freeze({
    version: 2,
    kind: "module-resolution-graph",
    rootMapping: Object.freeze({ constructorRoot, logicalRoot: "." }),
    mode,
    effectiveConditions,
    overrides,
    sources,
    manifests,
    edges,
  });
}

function readNativeGraph(
  value: unknown,
  policy: NativeTargetPolicyV1,
  label: string,
  projectRootPath: string,
  generatedAliasTargets: ReadonlyMap<string, string>,
): NativeModuleResolutionGraphV1 {
  const fields = dataFields(
    value,
    [
      "version",
      "target",
      "mode",
      "policy",
      "conditions",
      "overrides",
      "sources",
      "manifests",
      "edges",
    ],
    label,
  );

  if (
    fields.get("version") !== 1 ||
    fields.get("target") !== "server" ||
    fields.get("mode") !== "production"
  )
    throw new TypeError(`${label} has an unsupported native graph version, target or mode`);

  const expectedPolicy = projectNativePolicy(policy);
  const capturedPolicy = readNativePolicy(fields.get("policy"), `${label}.policy`);

  if (JSON.stringify(capturedPolicy) !== JSON.stringify(expectedPolicy))
    throw new TypeError(`${label}.policy differs from the selected Hosting policy`);

  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);

  if (!sameStrings(conditions, expectedPolicy.conditions))
    throw new TypeError(`${label}.conditions differ from the native policy`);

  const overrides = readStringRecord(fields.get("overrides"), `${label}.overrides`);

  if (Reflect.ownKeys(overrides).length !== 0)
    throw new TypeError(`${label}.overrides must be empty`);

  const sources = readArray(fields.get("sources"), `${label}.sources`, (item, index) =>
    readSource(item, `${label}.sources[${index}]`, projectRootPath),
  );
  const manifests = readArray(fields.get("manifests"), `${label}.manifests`, (item, index) =>
    readManifest(item, `${label}.manifests[${index}]`, projectRootPath),
  );
  const sourcesByPath = uniqueByPath(sources, (item) => item.filename, `${label}.sources`);
  const manifestsByPath = uniqueByPath(manifests, (item) => item.filename, `${label}.manifests`);
  const policyDigest = jsonDigest(expectedPolicy);
  const edges = readArray(fields.get("edges"), `${label}.edges`, (item, index) =>
    readNativeEdge(
      item,
      sourcesByPath,
      manifestsByPath,
      expectedPolicy,
      policyDigest,
      overrides,
      generatedAliasTargets,
      projectRootPath,
      `${label}.edges[${index}]`,
    ),
  );

  assertUniqueRequests(edges, `${label}.edges`);

  return Object.freeze({
    version: 1,
    target: "server",
    mode: "production",
    policy: capturedPolicy,
    conditions,
    overrides: Object.freeze({}),
    sources,
    manifests,
    edges,
  });
}

function readNativeGraphV2(
  value: unknown,
  policy: NativeTargetPolicyV1,
  label: string,
  projectRootPath: string,
  generatedAliasTargets: ReadonlyMap<string, string>,
  expectedMode: "development" | "production" = "production",
): NativeModuleResolutionGraphV2 {
  const fields = dataFields(
    value,
    [
      "version",
      "target",
      "mode",
      "policy",
      "conditions",
      "overrides",
      "sources",
      "manifests",
      "edges",
    ],
    label,
  );

  if (
    fields.get("version") !== 2 ||
    fields.get("target") !== "server" ||
    fields.get("mode") !== expectedMode
  )
    throw new TypeError(`${label} has an unsupported native graph version, target or mode`);

  const expectedPolicy = projectNativePolicy(policy);
  const capturedPolicy = readNativePolicy(fields.get("policy"), `${label}.policy`);

  if (JSON.stringify(capturedPolicy) !== JSON.stringify(expectedPolicy))
    throw new TypeError(`${label}.policy differs from the selected Hosting policy`);

  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);

  if (!sameStrings(conditions, expectedPolicy.conditions))
    throw new TypeError(`${label}.conditions differ from the native policy`);

  const overrides = readStringRecord(fields.get("overrides"), `${label}.overrides`);

  if (Reflect.ownKeys(overrides).length !== 0)
    throw new TypeError(`${label}.overrides must be empty`);

  const sources = readArray(fields.get("sources"), `${label}.sources`, (item, index) =>
    readSource(item, `${label}.sources[${index}]`, projectRootPath),
  );
  const manifests = readArray(fields.get("manifests"), `${label}.manifests`, (item, index) =>
    readManifestV2(item, `${label}.manifests[${index}]`, projectRootPath),
  );
  const sourcesByPath = uniqueByPath(sources, (item) => item.filename, `${label}.sources`);
  const manifestsByPath = uniqueByPath(manifests, (item) => item.filename, `${label}.manifests`);
  const policyDigest = jsonDigest(expectedPolicy);
  const edges = readArray(fields.get("edges"), `${label}.edges`, (item, index) =>
    readNativeEdgeV2(
      item,
      sourcesByPath,
      manifestsByPath,
      expectedPolicy,
      policyDigest,
      overrides,
      generatedAliasTargets,
      projectRootPath,
      `${label}.edges[${index}]`,
    ),
  );

  assertUniqueRequests(edges, `${label}.edges`);

  return Object.freeze({
    version: 2,
    target: "server",
    mode: expectedMode,
    policy: capturedPolicy,
    conditions,
    overrides: Object.freeze({}),
    sources,
    manifests,
    edges,
  });
}

function readNativeRequestGraph(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: NativeTargetPolicyV1,
  label: string,
): NativeRequestGraphV1 {
  const fields = dataFields(value, ["invocation", "graph"], label);
  const invocationFields = dataFields(
    fields.get("invocation"),
    [
      "constructorRoot",
      "mode",
      "policy",
      "sourcePaths",
      "constructorGeneratedImports",
      "forkGeneratedImports",
      "requestRoots",
      "bootstrapRoots",
    ],
    `${label}.invocation`,
  );
  const generatedAliasTargets = readGeneratedAliasTargets(
    invocationFields.get("forkGeneratedImports"),
    `${label}.invocation.forkGeneratedImports`,
  );
  const graph = readNativeGraph(
    fields.get("graph"),
    policy,
    `${label}.graph`,
    projectRoot.constructorPath,
    generatedAliasTargets,
  );
  const constructorRoot = stringField(invocationFields, "constructorRoot", `${label}.invocation`);

  if (
    pathIdentity(
      assertAbsolutePath(
        constructorRoot,
        `${label}.invocation.constructorRoot`,
        projectRoot.constructorPath,
      ),
    ) !== pathIdentity(projectRoot.constructorPath) ||
    invocationFields.get("mode") !== "production" ||
    invocationFields.get("constructorGeneratedImports") !== null
  )
    throw new TypeError(`${label}.invocation does not match the captured native graph`);

  const expectedPolicy = projectNativePolicy(policy);
  const invocationPolicy = readNativePolicy(
    invocationFields.get("policy"),
    `${label}.invocation.policy`,
  );

  if (JSON.stringify(invocationPolicy) !== JSON.stringify(expectedPolicy))
    throw new TypeError(`${label}.invocation.policy differs from the selected Hosting policy`);

  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label}.graph.sources`);
  const sourcePaths = readExistingAbsolutePaths(
    invocationFields.get("sourcePaths"),
    sourceMap,
    `${label}.invocation.sourcePaths`,
  );
  const forkGeneratedImports = readGeneratedImports(
    invocationFields.get("forkGeneratedImports"),
    sourceMap,
    `${label}.invocation.forkGeneratedImports`,
  );
  const requestRoots = readExistingAbsolutePaths(
    invocationFields.get("requestRoots"),
    sourceMap,
    `${label}.invocation.requestRoots`,
  );
  const bootstrapRoots = readExistingAbsolutePaths(
    invocationFields.get("bootstrapRoots"),
    sourceMap,
    `${label}.invocation.bootstrapRoots`,
  );

  return Object.freeze({
    invocation: Object.freeze({
      constructorRoot,
      mode: "production",
      policy: invocationPolicy,
      sourcePaths,
      constructorGeneratedImports: null,
      forkGeneratedImports,
      requestRoots,
      bootstrapRoots,
    }),
    graph,
  });
}

function readNativeRequestGraphV2(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: NativeTargetPolicyV1,
  label: string,
): NativeRequestGraphV2;
function readNativeRequestGraphV2(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: NativeTargetPolicyV1,
  label: string,
  expectedMode: "development",
): DevelopmentNativeRequestGraphV2;
function readNativeRequestGraphV2(
  value: unknown,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  policy: NativeTargetPolicyV1 | DevelopmentNativeTargetPolicyV1,
  label: string,
  expectedMode: "development" | "production" = "production",
): NativeRequestGraphV2 | DevelopmentNativeRequestGraphV2 {
  const fields = dataFields(value, ["invocation", "graph"], label);
  const invocationFields = dataFields(
    fields.get("invocation"),
    [
      "constructorRoot",
      "mode",
      "policy",
      "sourcePaths",
      "constructorGeneratedImports",
      "forkGeneratedImports",
      "requestRoots",
      "bootstrapRoots",
    ],
    `${label}.invocation`,
  );
  const generatedAliasTargets = readGeneratedAliasTargets(
    invocationFields.get("forkGeneratedImports"),
    `${label}.invocation.forkGeneratedImports`,
  );
  const graph = readNativeGraphV2(
    fields.get("graph"),
    policy,
    `${label}.graph`,
    projectRoot.constructorPath,
    generatedAliasTargets,
    expectedMode,
  );
  const constructorRoot = stringField(invocationFields, "constructorRoot", `${label}.invocation`);

  if (
    pathIdentity(
      assertAbsolutePath(
        constructorRoot,
        `${label}.invocation.constructorRoot`,
        projectRoot.constructorPath,
      ),
    ) !== pathIdentity(projectRoot.constructorPath) ||
    invocationFields.get("mode") !== expectedMode ||
    invocationFields.get("constructorGeneratedImports") !== null
  )
    throw new TypeError(`${label}.invocation does not match the captured native graph`);

  const expectedPolicy = projectNativePolicy(policy);
  const invocationPolicy = readNativePolicy(
    invocationFields.get("policy"),
    `${label}.invocation.policy`,
  );

  if (JSON.stringify(invocationPolicy) !== JSON.stringify(expectedPolicy))
    throw new TypeError(`${label}.invocation.policy differs from the selected Hosting policy`);

  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label}.graph.sources`);
  const sourcePaths = readExistingAbsolutePaths(
    invocationFields.get("sourcePaths"),
    sourceMap,
    `${label}.invocation.sourcePaths`,
  );
  const forkGeneratedImports = readGeneratedImports(
    invocationFields.get("forkGeneratedImports"),
    sourceMap,
    `${label}.invocation.forkGeneratedImports`,
  );
  const requestRoots = readExistingAbsolutePaths(
    invocationFields.get("requestRoots"),
    sourceMap,
    `${label}.invocation.requestRoots`,
  );
  const bootstrapRoots = readExistingAbsolutePaths(
    invocationFields.get("bootstrapRoots"),
    sourceMap,
    `${label}.invocation.bootstrapRoots`,
  );

  if (expectedMode === "development") {
    const invocation: DevelopmentNativeRequestGraphV2["invocation"] = Object.freeze({
      constructorRoot,
      mode: "development",
      policy: invocationPolicy,
      sourcePaths,
      constructorGeneratedImports: null,
      forkGeneratedImports,
      requestRoots,
      bootstrapRoots,
    });

    return Object.freeze({ invocation, graph });
  }

  const invocation: NativeRequestGraphV2["invocation"] = Object.freeze({
    constructorRoot,
    mode: "production",
    policy: invocationPolicy,
    sourcePaths,
    constructorGeneratedImports: null,
    forkGeneratedImports,
    requestRoots,
    bootstrapRoots,
  });

  return Object.freeze({ invocation, graph });
}

function readNativeServerInvocation(
  value: unknown,
  graph: NativeModuleResolutionGraph,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): NativeServerResolverInvocationV1 {
  const fields = dataFields(
    value,
    ["constructorRoot", "sourcePaths", "generatedImports", "entrypoints"],
    label,
  );
  const constructorRoot = stringField(fields, "constructorRoot", label);

  if (
    pathIdentity(
      assertAbsolutePath(constructorRoot, `${label}.constructorRoot`, projectRoot.constructorPath),
    ) !== pathIdentity(projectRoot.constructorPath)
  )
    throw new TypeError(`${label}.constructorRoot does not match projectRoot`);

  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label} graph sources`);
  const sourcePaths = readExistingAbsolutePaths(
    fields.get("sourcePaths"),
    sourceMap,
    `${label}.sourcePaths`,
  );
  const generatedImports = readGeneratedImports(
    fields.get("generatedImports"),
    sourceMap,
    `${label}.generatedImports`,
  );
  const entrypoints = readExistingAbsolutePaths(
    fields.get("entrypoints"),
    sourceMap,
    `${label}.entrypoints`,
  );

  return Object.freeze({ constructorRoot, sourcePaths, generatedImports, entrypoints });
}

function readBrowserInvocation(
  value: unknown,
  graph: ModuleResolutionGraph,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): BrowserResolverInvocationV1 {
  const fields = dataFields(
    value,
    ["constructorRoot", "sourcePaths", "generatedImports", "entrypoints", "conditions"],
    label,
  );
  const constructorRoot = stringField(fields, "constructorRoot", label);

  if (
    pathIdentity(
      assertAbsolutePath(constructorRoot, `${label}.constructorRoot`, projectRoot.constructorPath),
    ) !== pathIdentity(projectRoot.constructorPath)
  )
    throw new TypeError(`${label}.constructorRoot does not match projectRoot`);

  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label} graph sources`);
  const sourcePaths = readExistingAbsolutePaths(
    fields.get("sourcePaths"),
    sourceMap,
    `${label}.sourcePaths`,
  );
  const generatedImports = readGeneratedImports(
    fields.get("generatedImports"),
    sourceMap,
    `${label}.generatedImports`,
  );
  const entrypoints = readExistingAbsolutePaths(
    fields.get("entrypoints"),
    sourceMap,
    `${label}.entrypoints`,
  );
  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);

  if (!sameStrings(conditions, graph.effectiveConditions))
    throw new TypeError(`${label}.conditions differ from its resolver graph`);

  return Object.freeze({ constructorRoot, sourcePaths, generatedImports, entrypoints, conditions });
}

function readModuleInvocations(
  value: unknown,
  graph: ModuleResolutionGraphV1,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): readonly ModuleResolutionInvocationV1[] {
  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label} graph sources`);
  const invocations = readArray(value, label, (item, index): ModuleResolutionInvocationV1 => {
    const itemLabel = `${label}[${index}]`;
    const operation = ownDataField(item, "operation", itemLabel);

    if (operation === "construct") {
      const operationFields = dataFields(
        item,
        [
          "operation",
          "constructorRoot",
          "mode",
          "conditionsArgument",
          "effectiveConditions",
          "overrides",
          "sourcePaths",
          "generatedImports",
        ],
        itemLabel,
      );
      const constructorRoot = stringField(operationFields, "constructorRoot", itemLabel);
      const mode = operationFields.get("mode");

      if (
        pathIdentity(
          assertAbsolutePath(
            constructorRoot,
            `${itemLabel}.constructorRoot`,
            projectRoot.constructorPath,
          ),
        ) !== pathIdentity(projectRoot.constructorPath) ||
        (mode !== "development" && mode !== "production") ||
        mode !== graph.mode ||
        operationFields.get("conditionsArgument") !== null
      )
        throw new TypeError(`${itemLabel} does not match its checked resolver graph`);

      const effectiveConditions = readStringArray(
        operationFields.get("effectiveConditions"),
        `${itemLabel}.effectiveConditions`,
      );
      const overrides = readStringRecord(
        operationFields.get("overrides"),
        `${itemLabel}.overrides`,
      );

      if (
        !sameStrings(effectiveConditions, ["browser", "import", mode, "default"]) ||
        !sameStrings(sortedStrings(effectiveConditions), graph.effectiveConditions) ||
        JSON.stringify(overrides) !== JSON.stringify(graph.overrides)
      )
        throw new TypeError(
          `${itemLabel} conditions or overrides differ from its checked resolver graph`,
        );

      return Object.freeze({
        operation: "construct",
        constructorRoot,
        mode,
        conditionsArgument: null,
        effectiveConditions,
        overrides,
        sourcePaths: readExistingAbsolutePaths(
          operationFields.get("sourcePaths"),
          sourceMap,
          `${itemLabel}.sourcePaths`,
        ),
        generatedImports: readGeneratedImports(
          operationFields.get("generatedImports"),
          sourceMap,
          `${itemLabel}.generatedImports`,
        ),
      });
    }

    if (operation !== "forkWithGeneratedSources")
      throw new TypeError(`${itemLabel}.operation is invalid`);

    const forkFields = dataFields(
      item,
      ["operation", "sourcePaths", "generatedImports"],
      itemLabel,
    );

    return Object.freeze({
      operation: "forkWithGeneratedSources",
      sourcePaths: readExistingAbsolutePaths(
        forkFields.get("sourcePaths"),
        sourceMap,
        `${itemLabel}.sourcePaths`,
      ),
      generatedImports: readGeneratedImports(
        forkFields.get("generatedImports"),
        sourceMap,
        `${itemLabel}.generatedImports`,
      ),
    });
  });

  if (
    invocations.length === 0 ||
    invocations[0]?.operation !== "construct" ||
    invocations.slice(1).some((item) => item.operation !== "forkWithGeneratedSources")
  )
    throw new TypeError(
      `${label} must begin with one construct followed by generated-source forks`,
    );

  const aliases = new Map<string, string>();

  for (const invocation of invocations) {
    for (const [specifier, filename] of invocation.generatedImports) {
      const key = pathIdentity(filename);
      const previous = aliases.get(specifier);

      if (previous !== undefined && previous !== key)
        throw new TypeError(`${label} changes a generated import identity across resolver forks`);

      aliases.set(specifier, key);
    }
  }

  return invocations;
}

function readModuleInvocationsV2(
  value: unknown,
  target: "server" | "resume",
  graph: ModuleResolutionGraphV2,
  policy: NativeTargetPolicyV1,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): readonly ModuleResolutionInvocationV2[] {
  const sourceMap = uniqueByPath(graph.sources, (item) => item.filename, `${label} graph sources`);
  const invocations = readArray(value, label, (item, index): ModuleResolutionInvocationV2 => {
    const itemLabel = `${label}[${index}]`;
    const operation = ownDataField(item, "operation", itemLabel);

    if (operation === "construct") {
      const operationFields = dataFields(
        item,
        [
          "operation",
          "constructorRoot",
          "mode",
          "conditionsArgument",
          "effectiveConditions",
          "overrides",
          "sourcePaths",
          "generatedImports",
        ],
        itemLabel,
      );
      const constructorRoot = stringField(operationFields, "constructorRoot", itemLabel);
      const mode = operationFields.get("mode");
      const conditionsArgumentValue = operationFields.get("conditionsArgument");
      const conditionsArgument =
        target === "server"
          ? readStringArray(conditionsArgumentValue, `${itemLabel}.conditionsArgument`)
          : null;

      if (
        pathIdentity(
          assertAbsolutePath(
            constructorRoot,
            `${itemLabel}.constructorRoot`,
            projectRoot.constructorPath,
          ),
        ) !== pathIdentity(projectRoot.constructorPath) ||
        (mode !== "development" && mode !== "production") ||
        mode !== graph.mode ||
        (target === "server" &&
          (conditionsArgument === null || !sameStrings(conditionsArgument, policy.conditions))) ||
        (target === "resume" && conditionsArgumentValue !== null)
      )
        throw new TypeError(`${itemLabel} does not match its checked resolver graph`);

      const effectiveConditions = readStringArray(
        operationFields.get("effectiveConditions"),
        `${itemLabel}.effectiveConditions`,
      );
      const overrides = readStringRecord(
        operationFields.get("overrides"),
        `${itemLabel}.overrides`,
      );

      if (
        !sameStrings(effectiveConditions, graph.effectiveConditions) ||
        (target === "resume" &&
          !sameStrings(
            effectiveConditions,
            sortedStrings(["browser", "import", mode, "default"]),
          )) ||
        (target === "server" &&
          !sameStrings(effectiveConditions, sortedStrings(policy.conditions))) ||
        JSON.stringify(overrides) !== JSON.stringify(graph.overrides)
      )
        throw new TypeError(
          `${itemLabel} conditions or overrides differ from its checked resolver graph`,
        );

      return Object.freeze({
        operation: "construct",
        constructorRoot,
        mode,
        conditionsArgument,
        effectiveConditions,
        overrides,
        sourcePaths: readExistingAbsolutePaths(
          operationFields.get("sourcePaths"),
          sourceMap,
          `${itemLabel}.sourcePaths`,
        ),
        generatedImports: readGeneratedImports(
          operationFields.get("generatedImports"),
          sourceMap,
          `${itemLabel}.generatedImports`,
        ),
      });
    }

    if (operation !== "forkWithGeneratedSources")
      throw new TypeError(`${itemLabel}.operation is invalid`);

    const forkFields = dataFields(
      item,
      ["operation", "sourcePaths", "generatedImports"],
      itemLabel,
    );

    return Object.freeze({
      operation: "forkWithGeneratedSources",
      sourcePaths: readExistingAbsolutePaths(
        forkFields.get("sourcePaths"),
        sourceMap,
        `${itemLabel}.sourcePaths`,
      ),
      generatedImports: readGeneratedImports(
        forkFields.get("generatedImports"),
        sourceMap,
        `${itemLabel}.generatedImports`,
      ),
    });
  });

  if (
    invocations.length === 0 ||
    invocations[0]?.operation !== "construct" ||
    invocations.slice(1).some((item) => item.operation !== "forkWithGeneratedSources")
  )
    throw new TypeError(
      `${label} must begin with one construct followed by generated-source forks`,
    );

  const aliases = new Map<string, string>();

  for (const invocation of invocations) {
    for (const [specifier, filename] of invocation.generatedImports) {
      const key = pathIdentity(filename);
      const previous = aliases.get(specifier);

      if (previous !== undefined && previous !== key)
        throw new TypeError(`${label} changes a generated import identity across resolver forks`);

      aliases.set(specifier, key);
    }
  }

  return invocations;
}

/** The recorded resume-checking forks carry the browser Runtime alias before enrollment. @internal */
export function readEnrolledWorkerdRuntimeAlias(
  history: readonly ModuleResolutionInvocation[],
): string {
  const aliases = new Set<string>();

  for (const invocation of history) {
    if (invocation.operation !== "forkWithGeneratedSources") continue;
    if (invocation.sourcePaths.length !== 0 || invocation.generatedImports.length !== 1) continue;

    const [entry] = invocation.generatedImports;

    if (entry?.[0].startsWith("hesperia:compiler-runtime:render:")) aliases.add(entry[0]);
  }

  const [alias] = aliases;

  if (aliases.size !== 1 || !alias)
    throw new TypeError("Standalone Workerd enrolled replay has no unique checked Runtime alias");

  return alias;
}

function readEnrolledWorkerdReplay(
  value: unknown,
  history: readonly ModuleResolutionInvocationV2[],
  graph: ModuleResolutionGraphV2,
  delivered: BrowserResolverInvocationV1,
  historyAliases: ReadonlyMap<string, string>,
): NonNullable<NativeFinalResumeClosureV2["checked"]["enrolledWorkerdReplay"]> {
  const label = "standalone Workerd enrolled replay";
  const row = dataFields(
    snapshotJsonData(value, label),
    ["index", "checkpoint", "invocation"],
    label,
  );
  const checkpoint = row.get("checkpoint");
  const invocation = row.get("invocation");
  const checked = dataFields(
    checkpoint,
    [
      "version",
      "constructorInputs",
      "checkedRoots",
      "sources",
      "manifests",
      "missingSources",
      "manifestLookups",
      "generatedImports",
      "pathIdentities",
      "generatedAliasOrigins",
      "frameworkSelections",
      "requests",
      "edges",
    ],
    label + ".checkpoint",
  );
  const fork = dataFields(
    invocation,
    ["version", "operation", "offered", "sourceTable", "applied", "parent", "checkedRoots"],
    label + ".invocation",
  );

  if (
    row.get("index") !== history.length ||
    checked.get("version") !== 1 ||
    fork.get("version") !== 1 ||
    fork.get("operation") !== "forkEnrolledWorkerdSources"
  )
    throw new TypeError(label + " has a different invocation identity");

  const parent = dataFields(
    fork.get("parent"),
    [
      "root",
      "mode",
      "conditions",
      "sources",
      "missingSources",
      "manifests",
      "overrides",
      "generatedImports",
      "pathIdentities",
      "generatedAliasOrigins",
      "requests",
      "edges",
    ],
    label + ".parent",
  );
  const constructor = dataFields(
    checked.get("constructorInputs"),
    [
      "rootArgument",
      "root",
      "pathFlavor",
      "mode",
      "conditionsArgument",
      "conditions",
      "overrides",
      "sources",
      "generatedImports",
    ],
    label + ".constructorInputs",
  );
  const root = graph.rootMapping.constructorRoot;
  const flavor = pathApiFor(root) === win32 ? "win32" : "posix";
  const same = (left: unknown, right: unknown, field: string): void => {
    if (!isDeepStrictEqual(left, right)) throw new TypeError(label + " differs at " + field);
  };
  const absoluteIdentity = (path: string): string =>
    pathIdentity(assertAbsolutePath(path, label, root));

  same(constructor.get("pathFlavor"), flavor, "constructor path flavor");

  for (const path of [
    stringField(constructor, "rootArgument", label),
    stringField(constructor, "root", label),
    stringField(parent, "root", label),
  ])
    same(absoluteIdentity(path), absoluteIdentity(root), "constructor root");

  same(constructor.get("mode"), graph.mode, "constructor mode");
  same(parent.get("mode"), graph.mode, "parent mode");
  same(constructor.get("conditions"), graph.effectiveConditions, "constructor conditions");
  same(parent.get("conditions"), graph.effectiveConditions, "parent conditions");
  same(constructor.get("overrides"), graph.overrides, "constructor overrides");
  same(parent.get("overrides"), graph.overrides, "parent overrides");

  const previous = history.at(-1);

  if (previous?.operation !== "forkWithGeneratedSources")
    throw new TypeError(label + " has no preceding ordinary browser fork");

  same(constructor.get("sources"), [], "immediate fork constructor source seeds");
  same(
    constructor.get("conditionsArgument"),
    graph.effectiveConditions,
    "immediate fork conditions",
  );

  same(checked.get("sources"), graph.sources, "checked source bytes and order");
  same(checked.get("manifests"), graph.manifests, "checked manifest bytes and order");
  const digests = (rows: readonly NativeClosureSourceV1[]) =>
    rows.map(({ filename, digest }) => ({ filename, digest }));

  same(parent.get("sources"), digests(graph.sources), "parent source order");
  same(parent.get("manifests"), digests(graph.manifests), "parent manifest order");

  for (const field of [
    "missingSources",
    "generatedImports",
    "pathIdentities",
    "generatedAliasOrigins",
  ])
    same(parent.get(field), checked.get(field), field);

  const checkedEdges = graph.edges.map(({ observed }) => observed);

  same(checked.get("edges"), checkedEdges, "checkpoint edge order");
  same(parent.get("edges"), checkedEdges, "enrolled edge order");
  const edgeOrdinals = new Map(
    checkedEdges.map(({ from, specifier }, index) => [requestIdentity(from, specifier), index]),
  );
  const usedEdges = new Set<number>();
  const expectedRequests = readArray(checked.get("requests"), label + ".requests", (value) => {
    const request = dataFields(value, ["importerKey", "specifier", "result"], label + ".request");
    const importer = stringField(request, "importerKey", label);
    const specifier = stringField(request, "specifier", label);
    const edgeIndex = edgeOrdinals.get(requestIdentity(importer, specifier));

    if (edgeIndex === undefined || usedEdges.has(edgeIndex) || importer !== pathIdentity(importer))
      throw new TypeError(label + " has no bijective request/edge join");

    usedEdges.add(edgeIndex);
    const result = graph.edges[edgeIndex]!.result;

    if (result.kind === "resolved") {
      const { source: _source, ...captured } = result;

      same(request.get("result"), captured, "checkpoint resolved request");
      return { edgeIndex, ...captured };
    }

    same(request.get("result"), result, "checkpoint refused request");
    return { edgeIndex, ...result };
  });

  same(usedEdges.size, checkedEdges.length, "request/edge population");
  same(parent.get("requests"), expectedRequests, "enrolled request order or result");

  const sources = uniqueByPath(graph.sources, (source) => source.filename, label + ".sources");
  const manifests = uniqueByPath(
    graph.manifests,
    (manifest) => manifest.filename,
    label + ".manifests",
  );
  const readPairs = (input: unknown, field: string): ReadonlyMap<string, string> => {
    const pairs = new Map<string, string>();

    readArray(input, label + "." + field, (value) => {
      const parts = readStringArray(value, label + "." + field);

      if (parts.length !== 2 || !parts[0] || !parts[1] || pairs.has(parts[0]))
        throw new TypeError(label + " has a missing or duplicated " + field + " key");

      pairs.set(parts[0], parts[1]);
    });
    return pairs;
  };
  const paths = readPairs(checked.get("pathIdentities"), "path identities");

  for (const [lexical, canonical] of paths) {
    same(absoluteIdentity(lexical), lexical, "normalized lexical path");
    absoluteIdentity(canonical);
  }

  const canonical = (spelling: string): string | undefined =>
    paths.get(pathIdentity(resolveCaptured(root, spelling)));
  const aliases = readPairs(checked.get("generatedImports"), "generated imports");
  const seedAliases = readPairs(
    constructor.get("generatedImports"),
    "constructor generated imports",
  );

  for (const [specifier, spelling] of seedAliases)
    same(aliases.get(specifier), spelling, "inherited constructor alias");

  for (const [specifier, spelling] of historyAliases) {
    const target = aliases.get(specifier);

    if (
      !target ||
      pathIdentity(resolveCaptured(root, target)) !== pathIdentity(resolveCaptured(root, spelling))
    )
      throw new TypeError(label + " differs from the ordinary generated alias history");
  }

  const missingSources = new Set<string>();

  readArray(checked.get("missingSources"), label + ".missingSources", (value) => {
    if (typeof value !== "string" || absoluteIdentity(value) !== value || missingSources.has(value))
      throw new TypeError(label + " has an invalid missing-source identity");

    missingSources.add(value);
  });
  const seenLookups = new Set<string>();

  readArray(checked.get("manifestLookups"), label + ".manifestLookups", (value) => {
    const disposition = ownDataField(value, "kind", label);
    const lookup = dataFields(
      value,
      disposition === "invalid" ? ["key", "kind", "failure"] : ["key", "kind"],
      label + ".manifestLookup",
    );
    const key = stringField(lookup, "key", label);

    if (absoluteIdentity(key) !== key || seenLookups.has(key))
      throw new TypeError(label + " has an invalid manifest lookup key");

    seenLookups.add(key);

    if (disposition === "invalid" || disposition === "manifest") {
      const manifest = manifests.get(key);

      if (!manifest) throw new TypeError(label + " has no captured manifest for its lookup");

      let parsed: unknown;
      let invalidMessage: string | undefined;

      try {
        parsed = JSON.parse(manifest.source);

        if (!isRecord(parsed))
          invalidMessage = `Package manifest ${manifest.filename} must contain a JSON object.`;
      } catch {
        invalidMessage = `Package manifest ${manifest.filename} is not valid JSON.`;
      }

      same(disposition, invalidMessage ? "invalid" : "manifest", "manifest lookup disposition");

      if (invalidMessage)
        same(
          lookup.get("failure"),
          {
            kind: "failure",
            code: "INVALID_PACKAGE",
            from: constructor.get("root"),
            specifier: manifest.filename,
            message: invalidMessage,
          },
          "manifest lookup failure",
        );
    } else if ((disposition !== "missing" && disposition !== "unavailable") || manifests.has(key))
      throw new TypeError(label + " has an inconsistent manifest lookup disposition");
  });

  verifyEnrolledWorkerdAliasOrigins(
    checked,
    readEnrolledWorkerdRuntimeAlias(history),
    aliases,
    canonical,
    graph,
    sources,
    manifests,
    edgeOrdinals,
  );

  const offered = dataFields(
    fork.get("offered"),
    ["sources", "generatedImports", "projectBodies"],
    label,
  );
  const applied = dataFields(fork.get("applied"), ["sources", "generatedImports"], label);

  same(applied.get("sources"), [], "applied sources");
  same(applied.get("generatedImports"), [], "applied aliases");
  const sourceTable = readArray(fork.get("sourceTable"), label + ".sourceTable", (value) => {
    const entry = readSource(value, label + ".offered source", root);

    same(entry, sources.get(absoluteIdentity(entry.filename)), "offered canonical source bytes");
    return entry;
  });

  uniqueByPath(sourceTable, (source) => source.filename, label + ".sourceTable");
  const usedSources = new Set<number>();
  const offeredSource = (entry: Fields, spelling: string): number => {
    const index = entry.get("sourceIndex");

    if (
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      !sourceTable[index] ||
      canonical(spelling) !== sourceTable[index].filename ||
      (!usedSources.has(index) && index !== usedSources.size)
    )
      throw new TypeError(label + " offered spelling differs from the captured canonical source");

    usedSources.add(index);
    return index;
  };
  const offeredSources = new Map<string, number>();

  readArray(offered.get("sources"), label + ".offered.sources", (value) => {
    const item = dataFields(value, ["filename", "sourceIndex"], label);
    const spelling = stringField(item, "filename", label);

    if (offeredSources.has(spelling)) throw new TypeError(label + " repeats an offered source");
    offeredSources.set(spelling, offeredSource(item, spelling));
  });
  const offeredAliases = new Map<string, number>();

  readArray(offered.get("generatedImports"), label + ".offered.generatedImports", (value) => {
    const item = dataFields(value, ["specifier", "filename", "sourceIndex"], label);
    const specifier = stringField(item, "specifier", label);
    const spelling = stringField(item, "filename", label);

    if (offeredAliases.has(specifier) || aliases.get(specifier) !== spelling)
      throw new TypeError(label + " offered alias was not inherited from the checkpoint");

    offeredAliases.set(specifier, offeredSource(item, spelling));
  });
  const projectIds = new Set<string>();

  readArray(offered.get("projectBodies"), label + ".offered.projectBodies", (value) => {
    const item = dataFields(value, ["id", "filename", "sourceIndex"], label);
    const id = stringField(item, "id", label);
    const spelling = stringField(item, "filename", label);
    const index = offeredSource(item, spelling);

    if (
      projectIds.has(id) ||
      offeredAliases.get(id) !== index ||
      offeredSources.get(spelling) !== index
    )
      throw new TypeError(label + " project body lost its offered source or alias");

    projectIds.add(id);
  });
  same(usedSources.size, sourceTable.length, "offered source-table completeness");

  same(checked.get("checkedRoots"), fork.get("checkedRoots"), "checked root order");
  const roots = readArray(checked.get("checkedRoots"), label + ".checkedRoots", (value) => {
    const entry = dataFields(value, ["filename", "digest"], label + ".checkedRoot");
    const filename = stringField(entry, "filename", label);
    const source = sources.get(absoluteIdentity(filename));

    if (!source || source.digest !== entry.get("digest"))
      throw new TypeError(label + " has no checked source for its browser root");

    return absoluteIdentity(filename);
  });

  same(roots, delivered.entrypoints.map(absoluteIdentity), "selected browser entrypoint order");

  return Object.freeze({ index: history.length, checkpoint, invocation });
}

function verifyEnrolledWorkerdAliasOrigins(
  checked: Fields,
  runtimeAlias: string,
  aliases: ReadonlyMap<string, string>,
  canonical: (spelling: string) => string | undefined,
  graph: ModuleResolutionGraphV2,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  edgeOrdinals: ReadonlyMap<string, number>,
): void {
  const label = "standalone Workerd enrolled alias";
  const root = graph.rootMapping.constructorRoot;
  const selections = readArray(
    checked.get("frameworkSelections"),
    label + ".frameworkSelections",
    (value) => dataFields(value, ["alias", "selected"], label),
  );
  const seen = new Set<string>();

  readArray(checked.get("generatedAliasOrigins"), label + ".generatedAliasOrigins", (value) => {
    const kind = isRecordWithOwnKey(value, "selectionKind")
      ? ownDataField(value, "selectionKind", label)
      : undefined;
    const framework = kind === "framework-package";

    if (kind !== undefined && kind !== "package-request" && !framework)
      throw new TypeError(label + " has an unsupported selection kind");

    // Origin field order is copied from two compiler constructors. Preserve it in the artifact.
    const names = [
      "issuerFilename",
      "issuerSourceDigest",
      "requestSpecifier",
      "resolvedFilename",
      "resolvedDigest",
      "effectiveConditions",
      "conditionPath",
      "packageSubpath",
      "packageManifest",
      "packageManifestDigest",
      "aliasSpecifier",
      ...(isRecordWithOwnKey(value, "packageName") ? ["packageName"] : []),
      ...(kind === undefined ? [] : ["selectionKind"]),
      ...(framework ? ["normalRequestEdge"] : []),
    ];

    if (
      !isRecord(value) ||
      Object.keys(value).length !== names.length ||
      names.some((name) => !Object.hasOwn(value, name))
    )
      throw new TypeError(label + " has unexpected or missing origin fields");

    const issuer = ownDataField(value, "issuerFilename", label);
    const request = ownDataField(value, "requestSpecifier", label);
    const alias = ownDataField(value, "aliasSpecifier", label);
    const target = ownDataField(value, "resolvedFilename", label);
    const manifestName = ownDataField(value, "packageManifest", label);

    if (
      typeof issuer !== "string" ||
      typeof request !== "string" ||
      typeof alias !== "string" ||
      typeof target !== "string" ||
      typeof manifestName !== "string" ||
      seen.has(alias)
    )
      throw new TypeError(label + " has an invalid origin identity");

    if (
      alias !== runtimeAlias ||
      !framework ||
      request !== "hesperia/runtime" ||
      value.packageName !== "hesperia" ||
      value.packageSubpath !== "./runtime"
    )
      throw new TypeError(label + " does not belong to the checked Runtime fork");

    seen.add(alias);
    const issuerSource = sources.get(pathIdentity(issuer));
    const targetSource = sources.get(pathIdentity(target));
    const manifest = manifests.get(pathIdentity(manifestName));
    const targetSpelling = aliases.get(alias);
    const edgeIndex = edgeOrdinals.get(requestIdentity(issuer, request));
    const ordinary = edgeIndex === undefined ? undefined : graph.edges[edgeIndex];

    if (
      !issuerSource ||
      issuerSource.filename !== issuer ||
      issuerSource.digest !== value.issuerSourceDigest ||
      !targetSource ||
      targetSource.filename !== target ||
      targetSource.digest !== value.resolvedDigest ||
      !manifest ||
      manifest.filename !== manifestName ||
      manifest.digest !== value.packageManifestDigest ||
      !targetSpelling ||
      canonical(targetSpelling) !== target ||
      !ordinary ||
      !isDeepStrictEqual(graph.effectiveConditions, value.effectiveConditions)
    )
      throw new TypeError(label + " differs from its issuer, package manifest or selected source");

    const witnessed = selections[0];

    if (
      !witnessed ||
      witnessed.get("alias") !== alias ||
      !isDeepStrictEqual(value.normalRequestEdge, ordinary.observed)
    )
      throw new TypeError(label + " lost its original framework package request");

    const result = dataFields(
      witnessed.get("selected"),
      ["kind", "filename", "digest", "provenance"],
      label,
    );
    const selection = readResolutionResultV2(
      {
        kind: result.get("kind"),
        filename: result.get("filename"),
        source: targetSource.source,
        digest: result.get("digest"),
        provenance: result.get("provenance"),
      },
      label,
      sources,
      manifests,
      graph.effectiveConditions,
      request,
      ordinary.observed.packageImportScope,
      {},
      new Map(),
      root,
    );

    if (
      selection.kind !== "resolved" ||
      selection.filename !== target ||
      selection.digest !== targetSource.digest ||
      selection.provenance.packageManifest !== manifestName ||
      selection.provenance.packageSubpath !== value.packageSubpath ||
      selection.provenance.packageName !== value.packageName ||
      !isDeepStrictEqual(selection.provenance.conditionPath, value.conditionPath)
    )
      throw new TypeError(label + " lost its actual package selection");

    const manifestData: unknown = JSON.parse(manifest.source);
    const exports = isRecord(manifestData) ? manifestData.exports : undefined;
    const subpath = selection.provenance.packageSubpath;

    if (
      subpath !== "./runtime" ||
      !isRecord(exports) ||
      !Object.hasOwn(exports, subpath) ||
      Object.keys(exports).some((key) => !key.startsWith("."))
    )
      throw new TypeError(label + " has no exact retained Runtime export");

    const selected = selectEnrolledWorkerdExport(
      exports[subpath],
      new Set(graph.effectiveConditions),
      [subpath],
    );

    if (
      selected.kind !== "target" ||
      !sameStrings(selected.conditionPath, selection.provenance.conditionPath)
    )
      throw new TypeError(label + " differs from the retained Runtime export condition path");

    const packageRoot = pathApiFor(manifest.filename).dirname(manifest.filename);
    const { requested } = resolvePackageImportTargetPathV2(
      packageRoot,
      selected.target,
      root,
      label,
    );

    if (
      containsAsciiControlOrSpace(selected.target) ||
      !requested ||
      canonical(requested) !== target
    )
      throw new TypeError(label + " differs from the retained Runtime export target");
  });
  if (!seen.has(runtimeAlias)) throw new TypeError(label + " omits the checked Runtime origin");

  if (selections.length !== 1)
    throw new TypeError(label + " has surplus framework package selections");
}

function containsAsciiControlOrSpace(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) <= 0x20) return true;
  }

  return false;
}

function selectEnrolledWorkerdExport(
  value: unknown,
  conditions: ReadonlySet<string>,
  conditionPath: readonly string[],
):
  | { readonly kind: "target"; readonly target: string; readonly conditionPath: readonly string[] }
  | { readonly kind: "blocked" | "invalid-package" | "invalid" | "no-match" } {
  if (value === null) return { kind: "blocked" };

  if (typeof value === "string") {
    if (!value.startsWith("./") || value.includes("\\") || /%2f|%5c/iu.test(value))
      return { kind: "invalid" };

    let decoded: string;

    try {
      decoded = decodeURIComponent(value);
    } catch {
      return { kind: "invalid" };
    }

    if (
      decoded.includes("\\") ||
      decoded
        .slice(2)
        .split("/")
        .some((part) => part === "." || part === ".." || part === "node_modules")
    )
      return { kind: "invalid" };

    return { kind: "target", target: value, conditionPath };
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = selectEnrolledWorkerdExport(item, conditions, conditionPath);

      if (selected.kind === "target" || selected.kind === "invalid-package") return selected;
    }

    return { kind: "no-match" };
  }

  if (!isRecord(value)) return { kind: "invalid" };

  if (Object.keys(value).some(isArrayIndexKeyV2)) return { kind: "invalid-package" };

  for (const [condition, target] of Object.entries(value)) {
    if (!conditions.has(condition)) continue;

    const selected = selectEnrolledWorkerdExport(target, conditions, [...conditionPath, condition]);

    if (selected.kind !== "no-match") return selected;
  }

  return { kind: "no-match" };
}

function readInvocationGeneratedAliasTargets(
  value: unknown,
  label: string,
): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  const operations: string[] = [];
  const invocations = readArray(value, label, (item, index) => {
    const itemLabel = `${label}[${index}]`;
    const operation = ownDataField(item, "operation", itemLabel);

    operations.push(typeof operation === "string" ? operation : "");
    const fields =
      operation === "construct"
        ? dataFields(
            item,
            [
              "operation",
              "constructorRoot",
              "mode",
              "conditionsArgument",
              "effectiveConditions",
              "overrides",
              "sourcePaths",
              "generatedImports",
            ],
            itemLabel,
          )
        : operation === "forkWithGeneratedSources"
          ? dataFields(item, ["operation", "sourcePaths", "generatedImports"], itemLabel)
          : invalidInvocationOperation(itemLabel);

    return readArray(
      fields.get("generatedImports"),
      `${itemLabel}.generatedImports`,
      (pair, pairIndex) => {
        const parts = readArray(
          pair,
          `${itemLabel}.generatedImports[${pairIndex}]`,
          (part, partIndex) => {
            if (typeof part !== "string")
              throw new TypeError(
                `${itemLabel}.generatedImports[${pairIndex}][${partIndex}] must be a string`,
              );

            return part;
          },
        );

        if (parts.length !== 2 || parts[0]!.length === 0 || parts[1]!.length === 0)
          throw new TypeError(
            `${itemLabel}.generatedImports[${pairIndex}] must be a specifier/path pair`,
          );

        addGeneratedAliasTarget(
          aliases,
          parts[0]!,
          parts[1]!,
          `${itemLabel}.generatedImports[${pairIndex}]`,
        );

        return parts[0]!;
      },
    );
  });

  if (
    invocations.length === 0 ||
    operations[0] !== "construct" ||
    operations.slice(1).some((operation) => operation !== "forkWithGeneratedSources")
  )
    throw new TypeError(
      `${label} must begin with one construct invocation followed by source forks`,
    );

  return aliases;
}

function invalidInvocationOperation(label: string): never {
  throw new TypeError(`${label}.operation is invalid`);
}

function readGeneratedAliasTargets(value: unknown, label: string): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();

  readArray(value, label, (pair, index) => {
    const parts = readArray(pair, `${label}[${index}]`, (part, partIndex) => {
      if (typeof part !== "string")
        throw new TypeError(`${label}[${index}][${partIndex}] must be a string`);

      return part;
    });

    if (parts.length !== 2 || parts[0]!.length === 0 || parts[1]!.length === 0)
      throw new TypeError(`${label}[${index}] must be a specifier/path pair`);

    addGeneratedAliasTarget(aliases, parts[0]!, parts[1]!, `${label}[${index}]`);
  });

  return aliases;
}

function addGeneratedAliasTarget(
  aliases: Map<string, string>,
  specifier: string,
  filename: string,
  label: string,
): void {
  assertAbsolutePath(filename, `${label} target`);
  const existing = aliases.get(specifier);

  if (existing !== undefined && pathIdentity(existing) !== pathIdentity(filename))
    throw new TypeError(`${label} changes a generated alias target`);

  aliases.set(specifier, filename);
}

function readOrdinaryEdge(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV1>,
  conditions: readonly string[],
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
  label: string,
): ModuleResolutionRecordV1 {
  const pair = dataFields(value, ["observed", "result"], label);
  const observed = readOrdinaryObserved(pair.get("observed"), projectRootPath, `${label}.observed`);
  const result = readResolutionResult(
    pair.get("result"),
    `${label}.result`,
    sources,
    manifests,
    conditions,
    observed.specifier,
    overrides,
    generatedAliasTargets,
    projectRootPath,
  );

  if (observed.outcome === "resolved") {
    if (
      result.kind !== "resolved" ||
      pathIdentity(result.filename) !== pathIdentity(observed.resolvedFilename) ||
      !sameStrings(result.provenance.conditionPath, observed.conditionPath)
    )
      throw new TypeError(`${label} observed resolution differs from its result`);
  } else if (
    result.kind !== "failure" ||
    result.code !== observed.failureCode ||
    pathIdentity(result.from) !== pathIdentity(observed.from) ||
    result.specifier !== observed.specifier
  )
    throw new TypeError(`${label} observed failure differs from its result`);

  return Object.freeze({ observed, result });
}

function readNativeEdge(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV1>,
  policy: NativePolicyProjection,
  policyDigest: string,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
  label: string,
): NativeModuleResolutionRecordV1 {
  const pair = dataFields(value, ["observed", "result"], label);
  const observed = readNativeObserved(pair.get("observed"), projectRootPath, `${label}.observed`);
  const result = readNativeResolutionResult(
    pair.get("result"),
    `${label}.result`,
    sources,
    manifests,
    policy,
    policyDigest,
    observed.specifier,
    overrides,
    generatedAliasTargets,
    projectRootPath,
  );

  if (observed.outcome === "external") {
    if (
      result.kind !== "external" ||
      result.specifier !== observed.specifier ||
      result.policyDigest !== observed.policyDigest ||
      observed.policyDigest !== policyDigest ||
      !policy.externalModules.includes(observed.specifier)
    )
      throw new TypeError(`${label} observed external differs from its native policy result`);
  } else if (observed.outcome === "resolved") {
    if (
      result.kind !== "resolved" ||
      pathIdentity(result.filename) !== pathIdentity(observed.resolvedFilename) ||
      !sameStrings(result.provenance.conditionPath, observed.conditionPath)
    )
      throw new TypeError(`${label} observed resolution differs from its native result`);
  } else if (
    result.kind !== "failure" ||
    result.code !== observed.failureCode ||
    pathIdentity(result.from) !== pathIdentity(observed.from) ||
    result.specifier !== observed.specifier
  )
    throw new TypeError(`${label} observed failure differs from its native result`);

  return Object.freeze({ observed, result });
}

function readOrdinaryEdgeV2(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  conditions: readonly string[],
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
  label: string,
): ModuleResolutionRecordV2 {
  const pair = dataFields(value, ["observed", "result"], label);
  const observed = readOrdinaryObservedV2(
    pair.get("observed"),
    projectRootPath,
    `${label}.observed`,
  );
  const result = readResolutionResultV2(
    pair.get("result"),
    `${label}.result`,
    sources,
    manifests,
    conditions,
    observed.specifier,
    observed.packageImportScope,
    overrides,
    generatedAliasTargets,
    projectRootPath,
  );

  if (observed.outcome === "resolved") {
    if (
      result.kind !== "resolved" ||
      pathIdentity(result.filename) !== pathIdentity(observed.resolvedFilename) ||
      result.digest !== observed.resolvedDigest ||
      !sameStrings(result.provenance.conditionPath, observed.conditionPath) ||
      JSON.stringify(result.provenance) !== JSON.stringify(observed.provenance)
    )
      throw new TypeError(`${label} observed resolution differs from its result`);
  } else if (
    result.kind !== "failure" ||
    result.code !== observed.failureCode ||
    pathIdentity(result.from) !== pathIdentity(observed.from) ||
    result.specifier !== observed.specifier
  )
    throw new TypeError(`${label} observed failure differs from its result`);

  assertPackageImportResultV2(
    observed,
    result,
    sources,
    manifests,
    conditions,
    overrides,
    generatedAliasTargets,
    false,
    projectRootPath,
    label,
  );

  return Object.freeze({ observed, result });
}

function readNativeEdgeV2(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  policy: NativePolicyProjection,
  policyDigest: string,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
  label: string,
): NativeModuleResolutionRecordV2 {
  const pair = dataFields(value, ["observed", "result"], label);
  const observed = readNativeObservedV2(pair.get("observed"), projectRootPath, `${label}.observed`);
  const result = readNativeResolutionResultV2(
    pair.get("result"),
    `${label}.result`,
    sources,
    manifests,
    policy,
    policyDigest,
    observed.specifier,
    observed.outcome === "external" ? undefined : observed.packageImportScope,
    overrides,
    generatedAliasTargets,
    projectRootPath,
  );

  if (observed.outcome === "external") {
    if (
      result.kind !== "external" ||
      result.specifier !== observed.specifier ||
      result.policyDigest !== observed.policyDigest ||
      observed.policyDigest !== policyDigest ||
      !policy.externalModules.includes(observed.specifier)
    )
      throw new TypeError(`${label} observed external differs from its native policy result`);
  } else if (observed.outcome === "resolved") {
    if (
      result.kind !== "resolved" ||
      pathIdentity(result.filename) !== pathIdentity(observed.resolvedFilename) ||
      result.digest !== observed.resolvedDigest ||
      !sameStrings(result.provenance.conditionPath, observed.conditionPath) ||
      JSON.stringify(result.provenance) !== JSON.stringify(observed.provenance)
    )
      throw new TypeError(`${label} observed resolution differs from its native result`);
  } else if (
    result.kind !== "failure" ||
    result.code !== observed.failureCode ||
    pathIdentity(result.from) !== pathIdentity(observed.from) ||
    result.specifier !== observed.specifier
  )
    throw new TypeError(`${label} observed failure differs from its native result`);

  if (observed.outcome !== "external")
    assertPackageImportResultV2(
      observed,
      result,
      sources,
      manifests,
      sortedStrings(policy.conditions),
      overrides,
      generatedAliasTargets,
      true,
      projectRootPath,
      label,
    );

  return Object.freeze({ observed, result });
}

function readOrdinaryObserved(
  value: unknown,
  projectRootPath: string,
  label: string,
): ModuleObservedEdgeV1 {
  const common = dataFields(
    value,
    [
      "from",
      "specifier",
      "outcome",
      ...(isRecordWithOwnKey(value, "resolvedFilename")
        ? ["resolvedFilename", "conditionPath"]
        : ["failureCode"]),
    ],
    label,
  );
  const from = assertAbsolutePath(
    stringField(common, "from", label),
    `${label}.from`,
    projectRootPath,
  );
  const specifier = stringField(common, "specifier", label);

  if (specifier.length === 0) throw new TypeError(`${label}.specifier must be nonempty`);

  if (common.get("outcome") === "resolved") {
    const resolvedFilename = assertAbsolutePath(
      stringField(common, "resolvedFilename", label),
      `${label}.resolvedFilename`,
      projectRootPath,
    );
    const conditionPath = readStringArray(common.get("conditionPath"), `${label}.conditionPath`);

    return Object.freeze({ from, specifier, outcome: "resolved", resolvedFilename, conditionPath });
  }

  if (common.get("outcome") !== "failed") throw new TypeError(`${label}.outcome is invalid`);

  return Object.freeze({
    from,
    specifier,
    outcome: "failed",
    failureCode: readFailureCode(common.get("failureCode"), `${label}.failureCode`),
  });
}

function readNativeObserved(
  value: unknown,
  projectRootPath: string,
  label: string,
): NativeModuleObservedEdgeV1 {
  const isExternal = isRecordWithOwnKey(value, "policyDigest");
  const hasResolvedPath = isRecordWithOwnKey(value, "resolvedFilename");
  const expected = isExternal
    ? ["from", "specifier", "outcome", "policyDigest"]
    : hasResolvedPath
      ? ["from", "specifier", "outcome", "resolvedFilename", "conditionPath"]
      : ["from", "specifier", "outcome", "failureCode"];
  const fields = dataFields(value, expected, label);
  const from = assertAbsolutePath(
    stringField(fields, "from", label),
    `${label}.from`,
    projectRootPath,
  );
  const specifier = nonemptyString(fields.get("specifier"), `${label}.specifier`);

  if (isExternal) {
    if (fields.get("outcome") !== "external") throw new TypeError(`${label}.outcome is invalid`);

    return Object.freeze({
      from,
      specifier,
      outcome: "external",
      policyDigest: readDigest(fields.get("policyDigest"), `${label}.policyDigest`),
    });
  }

  if (hasResolvedPath) {
    if (fields.get("outcome") !== "resolved") throw new TypeError(`${label}.outcome is invalid`);

    return Object.freeze({
      from,
      specifier,
      outcome: "resolved",
      resolvedFilename: assertAbsolutePath(
        stringField(fields, "resolvedFilename", label),
        `${label}.resolvedFilename`,
        projectRootPath,
      ),
      conditionPath: readStringArray(fields.get("conditionPath"), `${label}.conditionPath`),
    });
  }

  if (fields.get("outcome") !== "failed") throw new TypeError(`${label}.outcome is invalid`);

  return Object.freeze({
    from,
    specifier,
    outcome: "failed",
    failureCode: readFailureCode(fields.get("failureCode"), `${label}.failureCode`),
  });
}

function readOrdinaryObservedV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): ModuleObservedEdgeV2 {
  const outcome = ownDataField(value, "outcome", label);
  const hasScope = isRecordWithOwnKey(value, "packageImportScope");
  const common = dataFields(
    value,
    outcome === "resolved"
      ? [
          "from",
          "specifier",
          "outcome",
          "resolvedFilename",
          "resolvedDigest",
          "conditionPath",
          "provenance",
          ...(hasScope ? ["packageImportScope"] : []),
        ]
      : [
          "from",
          "specifier",
          "outcome",
          "failureCode",
          ...(hasScope ? ["packageImportScope"] : []),
        ],
    label,
  );
  const from = assertAbsolutePath(
    stringField(common, "from", label),
    `${label}.from`,
    projectRootPath,
  );
  const specifier = nonemptyString(common.get("specifier"), `${label}.specifier`);
  const packageImportScope = hasScope
    ? readPackageImportScopeV2(
        common.get("packageImportScope"),
        from,
        projectRootPath,
        `${label}.packageImportScope`,
      )
    : undefined;
  const scopeField = packageImportScope === undefined ? {} : { packageImportScope };

  if (outcome === "resolved") {
    const resolvedFilename = assertAbsolutePath(
      stringField(common, "resolvedFilename", label),
      `${label}.resolvedFilename`,
      projectRootPath,
    );
    const resolvedDigest = readDigest(common.get("resolvedDigest"), `${label}.resolvedDigest`);
    const conditionPath = readStringArray(common.get("conditionPath"), `${label}.conditionPath`);
    const provenance = readObservedProvenanceV2(
      common.get("provenance"),
      projectRootPath,
      `${label}.provenance`,
    );

    return Object.freeze({
      from,
      specifier,
      outcome: "resolved",
      resolvedFilename,
      resolvedDigest,
      conditionPath,
      provenance,
      ...scopeField,
    });
  }

  if (outcome !== "failed") throw new TypeError(`${label}.outcome is invalid`);

  return Object.freeze({
    from,
    specifier,
    outcome: "failed",
    failureCode: readFailureCodeV2(common.get("failureCode"), `${label}.failureCode`),
    ...scopeField,
  });
}

function readNativeObservedV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): ModuleObservedEdgeV2 | NativeExternalObservedEdgeV2 {
  const outcome = ownDataField(value, "outcome", label);

  if (outcome === "external") {
    const fields = dataFields(value, ["from", "specifier", "outcome", "policyDigest"], label);

    return Object.freeze({
      from: assertAbsolutePath(
        stringField(fields, "from", label),
        `${label}.from`,
        projectRootPath,
      ),
      specifier: nonemptyString(fields.get("specifier"), `${label}.specifier`),
      outcome: "external",
      policyDigest: readDigest(fields.get("policyDigest"), `${label}.policyDigest`),
    });
  }

  return readOrdinaryObservedV2(value, projectRootPath, label);
}

function readObservedProvenanceV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): NativeResolutionProvenanceV2 {
  const hasPackageName = isRecordWithOwnKey(value, "packageName");
  const hasPackageSubpath = isRecordWithOwnKey(value, "packageSubpath");
  const hasPackageImport = isRecordWithOwnKey(value, "packageImport");
  const hasPackageManifest = isRecordWithOwnKey(value, "packageManifest");

  if (hasPackageSubpath && hasPackageImport)
    throw new TypeError(`${label} cannot combine exports and imports provenance`);

  const fields = dataFields(
    value,
    hasPackageSubpath
      ? [
          "conditions",
          "conditionPath",
          ...(hasPackageName ? ["packageName"] : []),
          "packageSubpath",
          "packageManifest",
        ]
      : hasPackageImport
        ? [
            "conditions",
            "conditionPath",
            ...(hasPackageName ? ["packageName"] : []),
            "packageImport",
            "packageManifest",
          ]
        : hasPackageManifest
          ? [
              "conditions",
              "conditionPath",
              ...(hasPackageName ? ["packageName"] : []),
              "packageManifest",
            ]
          : ["conditions", "conditionPath"],
    label,
  );
  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);
  const conditionPath = readStringArray(fields.get("conditionPath"), `${label}.conditionPath`);
  const packageName = hasPackageName ? stringField(fields, "packageName", label) : undefined;

  if (hasPackageSubpath) {
    if (!hasPackageManifest) throw new TypeError(`${label}.packageManifest is missing`);

    return Object.freeze({
      conditions,
      conditionPath,
      ...(packageName === undefined ? {} : { packageName }),
      packageSubpath: nonemptyString(fields.get("packageSubpath"), `${label}.packageSubpath`),
      packageManifest: assertAbsolutePath(
        stringField(fields, "packageManifest", label),
        `${label}.packageManifest`,
        projectRootPath,
      ),
    });
  }

  if (hasPackageImport) {
    if (!hasPackageManifest) throw new TypeError(`${label}.packageManifest is missing`);

    return Object.freeze({
      conditions,
      conditionPath,
      ...(packageName === undefined ? {} : { packageName }),
      packageImport: nonemptyString(fields.get("packageImport"), `${label}.packageImport`),
      packageManifest: assertAbsolutePath(
        stringField(fields, "packageManifest", label),
        `${label}.packageManifest`,
        projectRootPath,
      ),
    });
  }

  if (hasPackageManifest || hasPackageName)
    throw new TypeError(`${label} has incomplete package provenance`);

  return Object.freeze({ conditions, conditionPath });
}

function readResolutionResult(
  value: unknown,
  label: string,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV1>,
  conditions: readonly string[],
  specifier: string,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
): ModuleResolutionResultV1 {
  if (isRecordWithOwnKey(value, "filename")) {
    const fields = dataFields(value, ["kind", "filename", "source", "digest", "provenance"], label);

    if (fields.get("kind") !== "resolved") throw new TypeError(`${label}.kind is invalid`);

    const filename = assertAbsolutePath(
      stringField(fields, "filename", label),
      `${label}.filename`,
      projectRootPath,
    );
    const source = stringField(fields, "source", label);
    const digest = readDigest(fields.get("digest"), `${label}.digest`);
    const provenance = readProvenance(
      fields.get("provenance"),
      manifests,
      conditions,
      specifier,
      overrides,
      generatedAliasTargets,
      filename,
      projectRootPath,
      `${label}.provenance`,
    );
    const captured = sources.get(pathIdentity(filename));

    if (!captured || captured.source !== source || captured.digest !== digest) {
      assertContentDigest(source, digest, `${label}.source`);
      throw new TypeError(`${label} is not bound to its retained source bytes`);
    }

    return Object.freeze({
      kind: "resolved",
      filename,
      source: captured.source,
      digest,
      provenance,
    });
  }

  const fields = dataFields(value, ["kind", "code", "from", "specifier", "message"], label);

  if (fields.get("kind") !== "failure") throw new TypeError(`${label}.kind is invalid`);

  return Object.freeze({
    kind: "failure",
    code: readFailureCode(fields.get("code"), `${label}.code`),
    from: assertAbsolutePath(stringField(fields, "from", label), `${label}.from`, projectRootPath),
    specifier: nonemptyString(fields.get("specifier"), `${label}.specifier`),
    message: stringField(fields, "message", label),
  });
}

function readNativeResolutionResult(
  value: unknown,
  label: string,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV1>,
  policy: NativePolicyProjection,
  policyDigest: string,
  specifier: string,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
): NativeModuleResolutionV1 {
  if (isRecordWithOwnKey(value, "filename"))
    return readResolutionResult(
      value,
      label,
      sources,
      manifests,
      sortedStrings(policy.conditions),
      specifier,
      overrides,
      generatedAliasTargets,
      projectRootPath,
    );

  if (isRecordWithOwnKey(value, "code")) {
    const result = readResolutionResult(
      value,
      label,
      sources,
      manifests,
      sortedStrings(policy.conditions),
      specifier,
      overrides,
      generatedAliasTargets,
      projectRootPath,
    );

    if (result.kind !== "failure") throw new TypeError(`${label}.kind is invalid`);

    return result;
  }

  const fields = dataFields(
    value,
    [
      "kind",
      "specifier",
      "policyDigest",
      "binding",
      "moduleABI",
      "runtimeVersion",
      "conditions",
      "provenance",
    ],
    label,
  );

  if (fields.get("kind") !== "external") throw new TypeError(`${label}.kind is invalid`);

  const capturedSpecifier = nonemptyString(fields.get("specifier"), `${label}.specifier`);
  const actualPolicyDigest = readDigest(fields.get("policyDigest"), `${label}.policyDigest`);
  const binding = readPolicyBinding(fields.get("binding"), `${label}.binding`);
  const moduleABI = fields.get("moduleABI");
  const runtimeVersion = nonemptyString(fields.get("runtimeVersion"), `${label}.runtimeVersion`);
  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);
  const provenance = nonemptyString(fields.get("provenance"), `${label}.provenance`);

  if (
    capturedSpecifier !== specifier ||
    !policy.externalModules.includes(capturedSpecifier) ||
    actualPolicyDigest !== policyDigest ||
    JSON.stringify(binding) !== JSON.stringify(policy.binding) ||
    moduleABI !== policy.moduleABI ||
    runtimeVersion !== policy.runtimeVersion ||
    !sameStrings(conditions, policy.conditions) ||
    provenance !== policy.provenance
  )
    throw new TypeError(`${label} differs from the selected native policy`);

  return Object.freeze({
    kind: "external",
    specifier: capturedSpecifier,
    policyDigest: actualPolicyDigest,
    binding,
    moduleABI: policy.moduleABI,
    runtimeVersion,
    conditions,
    provenance,
  });
}

function readResolutionResultV2(
  value: unknown,
  label: string,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  conditions: readonly string[],
  specifier: string,
  packageImportScope: PackageImportScopeV2 | undefined,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
): ModuleResolutionResultV2 {
  if (isRecordWithOwnKey(value, "filename")) {
    const fields = dataFields(value, ["kind", "filename", "source", "digest", "provenance"], label);

    if (fields.get("kind") !== "resolved") throw new TypeError(`${label}.kind is invalid`);

    const filename = assertAbsolutePath(
      stringField(fields, "filename", label),
      `${label}.filename`,
      projectRootPath,
    );
    const source = stringField(fields, "source", label);
    const digest = readDigest(fields.get("digest"), `${label}.digest`);
    const provenance = readProvenanceV2(
      fields.get("provenance"),
      manifests,
      conditions,
      specifier,
      packageImportScope,
      overrides,
      generatedAliasTargets,
      filename,
      projectRootPath,
      `${label}.provenance`,
    );
    const captured = sources.get(pathIdentity(filename));

    if (!captured || captured.source !== source || captured.digest !== digest) {
      assertContentDigest(source, digest, `${label}.source`);
      throw new TypeError(`${label} is not bound to its retained source bytes`);
    }

    return Object.freeze({
      kind: "resolved",
      filename,
      source: captured.source,
      digest,
      provenance,
    });
  }

  const fields = dataFields(value, ["kind", "code", "from", "specifier", "message"], label);

  if (fields.get("kind") !== "failure") throw new TypeError(`${label}.kind is invalid`);

  return Object.freeze({
    kind: "failure",
    code: readFailureCodeV2(fields.get("code"), `${label}.code`),
    from: assertAbsolutePath(stringField(fields, "from", label), `${label}.from`, projectRootPath),
    specifier: nonemptyString(fields.get("specifier"), `${label}.specifier`),
    message: stringField(fields, "message", label),
  });
}

function readNativeResolutionResultV2(
  value: unknown,
  label: string,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  policy: NativePolicyProjection,
  policyDigest: string,
  specifier: string,
  packageImportScope: PackageImportScopeV2 | undefined,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  projectRootPath: string,
): ModuleResolutionResultV2 | NativeExternalResultV2 {
  if (isRecordWithOwnKey(value, "filename") || isRecordWithOwnKey(value, "code"))
    return readResolutionResultV2(
      value,
      label,
      sources,
      manifests,
      sortedStrings(policy.conditions),
      specifier,
      packageImportScope,
      overrides,
      generatedAliasTargets,
      projectRootPath,
    );

  const fields = dataFields(
    value,
    [
      "kind",
      "specifier",
      "policyDigest",
      "binding",
      "moduleABI",
      "runtimeVersion",
      "conditions",
      "provenance",
    ],
    label,
  );

  if (fields.get("kind") !== "external") throw new TypeError(`${label}.kind is invalid`);

  const capturedSpecifier = nonemptyString(fields.get("specifier"), `${label}.specifier`);
  const actualPolicyDigest = readDigest(fields.get("policyDigest"), `${label}.policyDigest`);
  const binding = readPolicyBinding(fields.get("binding"), `${label}.binding`);
  const moduleABI = fields.get("moduleABI");
  const runtimeVersion = nonemptyString(fields.get("runtimeVersion"), `${label}.runtimeVersion`);
  const conditions = readStringArray(fields.get("conditions"), `${label}.conditions`);
  const provenance = nonemptyString(fields.get("provenance"), `${label}.provenance`);

  if (
    capturedSpecifier !== specifier ||
    !policy.externalModules.includes(capturedSpecifier) ||
    actualPolicyDigest !== policyDigest ||
    JSON.stringify(binding) !== JSON.stringify(policy.binding) ||
    moduleABI !== policy.moduleABI ||
    runtimeVersion !== policy.runtimeVersion ||
    !sameStrings(conditions, policy.conditions) ||
    provenance !== policy.provenance
  )
    throw new TypeError(`${label} differs from the selected native policy`);

  return Object.freeze({
    kind: "external",
    specifier: capturedSpecifier,
    policyDigest: actualPolicyDigest,
    binding,
    moduleABI: policy.moduleABI,
    runtimeVersion,
    conditions,
    provenance,
  });
}

function readProvenance(
  value: unknown,
  manifests: ReadonlyMap<string, NativeClosureManifestV1>,
  conditions: readonly string[],
  specifier: string,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  resolvedFilename: string,
  projectRootPath: string,
  label: string,
): NativeResolutionProvenanceV1 {
  const hasManifest = isRecordWithOwnKey(value, "packageManifest");
  const hasPackageName = isRecordWithOwnKey(value, "packageName");
  const hasPackageSubpath = isRecordWithOwnKey(value, "packageSubpath");
  const fields = dataFields(
    value,
    hasManifest
      ? [
          "conditions",
          "conditionPath",
          ...(hasPackageName ? ["packageName"] : []),
          "packageSubpath",
          "packageManifest",
        ]
      : ["conditions", "conditionPath"],
    label,
  );
  const capturedConditions = readStringArray(fields.get("conditions"), `${label}.conditions`);
  const conditionPath = readStringArray(fields.get("conditionPath"), `${label}.conditionPath`);
  const hasOverride = Object.prototype.hasOwnProperty.call(overrides, specifier);
  const overrideTarget = hasOverride ? overrides[specifier] : undefined;
  const overridePrefix =
    hasOverride &&
    conditionPath.length >= 3 &&
    conditionPath[0] === "override" &&
    conditionPath[1] === specifier &&
    conditionPath[2] === overrideTarget;
  const generatedEntry =
    conditionPath.length === 2 &&
    conditionPath[0] === "generated-entry" &&
    conditionPath[1] === specifier &&
    generatedAliasTargets.has(specifier) &&
    pathIdentity(generatedAliasTargets.get(specifier)!) === pathIdentity(resolvedFilename);
  const compilerEntry =
    conditionPath.length === 2 &&
    conditionPath[0] === "compiler-entry" &&
    conditionPath[1] === specifier;
  const selectedSpecifier = overridePrefix ? overrideTarget! : specifier;

  if (!sameStrings(capturedConditions, conditions))
    throw new TypeError(`${label}.conditions differ from the resolver graph`);

  if (hasManifest && hasOverride && !overridePrefix)
    throw new TypeError(`${label}.conditionPath does not preserve its selected browser override`);

  if (!hasManifest) {
    if (hasPackageName || hasPackageSubpath)
      throw new TypeError(`${label} has incomplete package provenance`);

    if (hasOverride && !overridePrefix && !generatedEntry && !compilerEntry)
      throw new TypeError(
        `${label}.conditionPath does not preserve its selected browser resolver path`,
      );

    if (conditionPath[0] === "generated-entry" && !generatedEntry)
      throw new TypeError(`${label}.conditionPath does not identify a captured generated alias`);

    if (conditionPath[0] === "compiler-entry" && !compilerEntry)
      throw new TypeError(`${label}.conditionPath does not match a compiler-selected entry`);

    if (
      parsePackageSpecifier(selectedSpecifier, projectRootPath) !== undefined &&
      !generatedEntry &&
      !compilerEntry
    )
      throw new TypeError(`${label} omits package provenance for its selected resolver target`);

    return Object.freeze({ conditions: capturedConditions, conditionPath });
  }

  if (!hasPackageSubpath) throw new TypeError(`${label}.packageSubpath is missing`);

  const packageName = hasPackageName ? stringField(fields, "packageName", label) : undefined;
  const packageSubpath = nonemptyString(fields.get("packageSubpath"), `${label}.packageSubpath`);
  const packageManifest = assertAbsolutePath(
    stringField(fields, "packageManifest", label),
    `${label}.packageManifest`,
    projectRootPath,
  );
  const manifest = manifests.get(pathIdentity(packageManifest));
  const packageRequest = parsePackageSpecifier(selectedSpecifier, projectRootPath);
  const packagePath = pathApiFor(packageManifest);
  const packageDisplacement = packagePath.relative(
    packagePath.dirname(packageManifest),
    resolvedFilename,
  );

  if (
    !manifest ||
    manifest.packageName !== packageName ||
    !packageRequest ||
    packageRequest.subpath !== packageSubpath ||
    packageDisplacement === "" ||
    isAbsoluteCaptured(packageDisplacement, packagePath) ||
    packageDisplacement === ".." ||
    packageDisplacement.startsWith(`..${packagePath.sep}`)
  )
    throw new TypeError(`${label} does not identify its retained package manifest`);

  return Object.freeze({
    conditions: capturedConditions,
    conditionPath,
    ...(packageName === undefined ? {} : { packageName }),
    packageSubpath,
    packageManifest,
  });
}

// A Bun selection records the kinds of the imports that Bun saw. Its target
// must still be an exact declared ESM file inside this retained package.
function isDeclaredEntry(
  manifest: NativeClosureManifestV2,
  filename: string,
  specifier: string,
  conditions: readonly string[],
  conditionPath: readonly string[],
): boolean {
  if (manifest.packageName !== specifier || !specifier || specifier.endsWith("/")) return false;
  const bun = conditions.includes("bun") && !conditions.includes("browser");

  if (bun) {
    if (
      conditionPath[0] !== "bun-build" ||
      conditionPath.length < 2 ||
      !conditionPath
        .slice(1)
        .every((kind) => kind === "import-statement" || kind === "dynamic-import")
    )
      return false;
  } else if (
    !conditions.includes("browser") ||
    conditions.includes("workerd") ||
    conditionPath.length !== 0
  )
    return false;

  const fields = JSON.parse(manifest.source) as {
    module?: unknown;
    main?: unknown;
    type?: unknown;
  };
  const paths = pathApiFor(manifest.filename);
  const directory = paths.dirname(manifest.filename);
  const hasModule = Object.hasOwn(fields, "module");
  const field = hasModule ? fields.module : bun ? fields.main : undefined;

  if (typeof field !== "string" || !field || field.startsWith("/") || /[\\?#*:]/u.test(field))
    return false;

  if (bun ? field.includes("%") : /%2f|%5c/iu.test(field)) return false;

  if (!hasModule && fields.type !== "module" && !field.endsWith(".mjs")) return false;

  let name: string;

  try {
    name = decodeURIComponent(field.startsWith("./") ? field.slice(2) : field);
  } catch {
    return false;
  }

  if (name.includes("\\") || name.includes("\0")) return false;

  if (
    name
      .split("/")
      .some((part) => !part || part === "." || part === ".." || part === "node_modules")
  )
    return false;

  if (!/\.(?:js|mjs|ts|mts|tsx)$/u.test(name) || /\.d\.m?ts$/u.test(name)) return false;

  return paths.resolve(directory, name) === filename;
}

function readProvenanceV2(
  value: unknown,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  conditions: readonly string[],
  specifier: string,
  packageImportScope: PackageImportScopeV2 | undefined,
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  resolvedFilename: string,
  projectRootPath: string,
  label: string,
): NativeResolutionProvenanceV2 {
  const provenance = readObservedProvenanceV2(value, projectRootPath, label);
  const conditionPath = provenance.conditionPath;
  const hasOverride = Object.prototype.hasOwnProperty.call(overrides, specifier);
  const overrideTarget = hasOverride ? overrides[specifier] : undefined;
  const overridePrefix =
    hasOverride &&
    conditionPath.length >= 3 &&
    conditionPath[0] === "override" &&
    conditionPath[1] === specifier &&
    conditionPath[2] === overrideTarget;
  const generatedEntry =
    conditionPath.length === 2 &&
    conditionPath[0] === "generated-entry" &&
    conditionPath[1] === specifier &&
    generatedAliasTargets.has(specifier) &&
    pathIdentity(generatedAliasTargets.get(specifier)!) === pathIdentity(resolvedFilename);
  const compilerEntry =
    conditionPath.length === 2 &&
    conditionPath[0] === "compiler-entry" &&
    conditionPath[1] === specifier;
  const selectedSpecifier = overridePrefix ? overrideTarget! : specifier;

  if (!sameStrings(provenance.conditions, conditions))
    throw new TypeError(`${label}.conditions differ from the resolver graph`);

  if (
    conditionPath[0] === "bun-require" &&
    (!conditions.includes("bun") ||
      conditions.includes("browser") ||
      !specifier.startsWith(".") ||
      hasOverride ||
      generatedAliasTargets.has(specifier) ||
      provenance.packageManifest !== undefined)
  )
    throw new TypeError("Invalid relative Bun package request");

  if (
    packageImportScope?.kind === "not-walked" &&
    packageImportScope.reason !== "explicit-override"
  )
    throw new TypeError(
      `${label} cannot resolve a package import whose issuer scope was not walked`,
    );

  if (packageImportScope?.kind === "not-walked" && !overridePrefix)
    throw new TypeError(`${label}.conditionPath does not preserve its selected browser override`);

  if (hasOverride && !overridePrefix && !generatedEntry && !compilerEntry)
    throw new TypeError(
      `${label}.conditionPath does not preserve its selected browser resolver path`,
    );

  if (provenance.packageImport !== undefined) {
    const scope = packageImportScope;

    if (
      !scope ||
      scope.kind !== "walked" ||
      scope.terminal.kind !== "manifest" ||
      scope.selection.kind !== "target" ||
      scope.selection.key !== specifier ||
      provenance.packageImport !== specifier ||
      hasOverride ||
      provenance.packageSubpath !== undefined
    )
      throw new TypeError(`${label} does not match its walked private imports selection`);

    const manifest = manifests.get(pathIdentity(scope.terminal.path.canonical));

    if (
      !manifest ||
      provenance.packageManifest === undefined ||
      scope.selection.targetPath === null ||
      pathIdentity(provenance.packageManifest) !== pathIdentity(manifest.filename) ||
      pathIdentity(provenance.packageManifest) !== pathIdentity(scope.terminal.path.canonical) ||
      scope.terminal.digest !== manifest.digest ||
      manifest.packageName !== provenance.packageName ||
      !sameStrings(scope.selection.conditionPath, conditionPath) ||
      pathIdentity(scope.selection.targetPath.canonical) !== pathIdentity(resolvedFilename)
    )
      throw new TypeError(`${label} does not identify the selected imports manifest and target`);

    return provenance;
  }

  if (
    packageImportScope?.kind === "walked" &&
    packageImportScope.selection.kind === "target" &&
    specifier.startsWith("#")
  )
    throw new TypeError(`${label} omits the selected package-import provenance`);

  if (provenance.packageManifest === undefined) {
    if (provenance.packageName !== undefined || provenance.packageSubpath !== undefined)
      throw new TypeError(`${label} has incomplete package provenance`);

    if (conditionPath[0] === "generated-entry" && !generatedEntry)
      throw new TypeError(`${label}.conditionPath does not identify a captured generated alias`);

    if (conditionPath[0] === "compiler-entry" && !compilerEntry)
      throw new TypeError(`${label}.conditionPath does not match a compiler-selected entry`);

    if (
      parsePackageSpecifier(selectedSpecifier, projectRootPath) !== undefined &&
      !generatedEntry &&
      !compilerEntry
    )
      throw new TypeError(`${label} omits package provenance for its selected resolver target`);

    return provenance;
  }

  if (provenance.packageSubpath === undefined)
    throw new TypeError(`${label}.packageSubpath is missing`);

  const packageName = provenance.packageName;
  const packageSubpath = provenance.packageSubpath;
  const packageManifest = assertAbsolutePath(
    provenance.packageManifest,
    `${label}.packageManifest`,
    projectRootPath,
  );
  const manifest = manifests.get(pathIdentity(packageManifest));
  const packageRequest = parsePackageSpecifier(selectedSpecifier, projectRootPath);
  const packagePath = pathApiFor(packageManifest);
  const packageDisplacement = packagePath.relative(
    packagePath.dirname(packageManifest),
    resolvedFilename,
  );

  if (
    !manifest ||
    (manifest.exportsPresent
      ? conditionPath[0] === "bun-build"
      : hasOverride ||
        generatedEntry ||
        compilerEntry ||
        generatedAliasTargets.has(specifier) ||
        packageSubpath !== "." ||
        !isDeclaredEntry(manifest, resolvedFilename, specifier, conditions, conditionPath)) ||
    manifest.packageName !== packageName ||
    !packageRequest ||
    packageRequest.subpath !== packageSubpath ||
    packageDisplacement === "" ||
    isAbsoluteCaptured(packageDisplacement, packagePath) ||
    packageDisplacement === ".." ||
    packageDisplacement.startsWith(`..${packagePath.sep}`)
  )
    throw new TypeError(`${label} does not identify its retained package manifest`);

  return provenance;
}

function readResolutionPathV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): ResolutionPathV2 {
  const fields = dataFields(value, ["requested", "canonical"], label);
  const requested = assertAbsolutePath(
    stringField(fields, "requested", label),
    `${label}.requested`,
    projectRootPath,
  );
  const canonical = assertAbsolutePath(
    stringField(fields, "canonical", label),
    `${label}.canonical`,
    projectRootPath,
  );
  const rootPath = pathApiFor(projectRootPath);

  if (pathApiFor(requested) !== rootPath || pathApiFor(canonical) !== rootPath)
    throw new TypeError(`${label} uses a different path flavor from projectRoot`);

  return Object.freeze({ requested, canonical });
}

function readPackageImportScopeV2(
  value: unknown,
  observedFrom: string,
  projectRootPath: string,
  label: string,
): PackageImportScopeV2 {
  const kind = ownDataField(value, "kind", label);
  const fields =
    kind === "not-walked"
      ? dataFields(value, ["kind", "issuer", "reason"], label)
      : kind === "walked"
        ? dataFields(value, ["kind", "issuer", "absent", "terminal", "selection"], label)
        : invalidPackageImportScope(label);
  const issuer = readResolutionPathV2(fields.get("issuer"), projectRootPath, `${label}.issuer`);

  if (pathIdentity(issuer.canonical) !== pathIdentity(observedFrom))
    throw new TypeError(`${label}.issuer does not match the observed importer`);

  if (kind === "not-walked") {
    const reason = fields.get("reason");

    if (
      reason !== "invalid-specifier" &&
      reason !== "generated-entry-collision" &&
      reason !== "compiler-entry-collision" &&
      reason !== "uncaptured-issuer" &&
      reason !== "explicit-override"
    )
      throw new TypeError(`${label}.reason is invalid`);

    return Object.freeze({ kind: "not-walked", issuer, reason });
  }

  const absent = readArray(fields.get("absent"), `${label}.absent`, (item, index) =>
    readResolutionPathV2(item, projectRootPath, `${label}.absent[${index}]`),
  );
  const terminal = readPackageScopeTerminalV2(
    fields.get("terminal"),
    projectRootPath,
    `${label}.terminal`,
  );
  const selection = readPackageImportSelectionV2(
    fields.get("selection"),
    projectRootPath,
    `${label}.selection`,
  );

  return Object.freeze({ kind: "walked", issuer, absent, terminal, selection });
}

function invalidPackageImportScope(label: string): never {
  throw new TypeError(`${label}.kind is invalid`);
}

function readPackageScopeTerminalV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): PackageScopeTerminalV2 {
  const kind = ownDataField(value, "kind", label);

  if (kind === "manifest") {
    const fields = dataFields(value, ["kind", "path", "digest"], label);

    return Object.freeze({
      kind,
      path: readResolutionPathV2(fields.get("path"), projectRootPath, `${label}.path`),
      digest: readDigest(fields.get("digest"), `${label}.digest`),
    });
  }

  if (kind === "unavailable-manifest") {
    const fields = dataFields(value, ["kind", "path"], label);

    return Object.freeze({
      kind,
      path: readResolutionPathV2(fields.get("path"), projectRootPath, `${label}.path`),
    });
  }

  if (kind === "node_modules" || kind === "filesystem-root") {
    const fields = dataFields(value, ["kind", "path"], label);

    return Object.freeze({
      kind,
      path: readResolutionPathV2(fields.get("path"), projectRootPath, `${label}.path`),
    });
  }

  throw new TypeError(`${label}.kind is invalid`);
}

function readPackageImportSelectionV2(
  value: unknown,
  projectRootPath: string,
  label: string,
): PackageImportSelectionV2 {
  const kind = ownDataField(value, "kind", label);

  if (kind === "none") {
    dataFields(value, ["kind"], label);
    return Object.freeze({ kind });
  }

  if (kind === "key") {
    const fields = dataFields(value, ["kind", "key", "conditionPath"], label);

    return Object.freeze({
      kind,
      key: nonemptyString(fields.get("key"), `${label}.key`),
      conditionPath: readStringArray(fields.get("conditionPath"), `${label}.conditionPath`),
    });
  }

  if (kind === "target") {
    const fields = dataFields(value, ["kind", "key", "conditionPath", "targetPath"], label);
    const targetPathValue = fields.get("targetPath");

    return Object.freeze({
      kind,
      key: nonemptyString(fields.get("key"), `${label}.key`),
      conditionPath: readStringArray(fields.get("conditionPath"), `${label}.conditionPath`),
      targetPath:
        targetPathValue === null
          ? null
          : readResolutionPathV2(targetPathValue, projectRootPath, `${label}.targetPath`),
    });
  }

  throw new TypeError(`${label}.kind is invalid`);
}

function assertPackageImportResultV2(
  observed: ModuleObservedEdgeV2,
  result: ModuleResolutionResultV2 | NativeExternalResultV2,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  conditions: readonly string[],
  overrides: Readonly<Record<string, string>>,
  generatedAliasTargets: ReadonlyMap<string, string>,
  native: boolean,
  projectRootPath: string,
  label: string,
): void {
  const specifier = observed.specifier;
  const scope = observed.packageImportScope;

  if (!specifier.startsWith("#")) {
    if (scope !== undefined)
      throw new TypeError(`${label} attaches package-import scope to a non-private request`);

    if (observed.outcome === "resolved" && observed.conditionPath[0] === "bun-build") {
      const issuer = sources.get(pathIdentity(observed.from));

      if (
        !issuer ||
        !conditions.includes("bun") ||
        !observed.provenance.packageManifest ||
        observed.provenance.packageSubpath !== "." ||
        observed.provenance.packageName !== specifier
      )
        throw new TypeError("A Bun package entry has no matching captured importer or package");

      const kinds = capturedSourceRequests(issuer.filename, issuer.source)
        .filter((request) => request.specifier === specifier)
        .map((request) => request.kind)
        .sort();

      if (!kinds.length || !sameStrings(observed.conditionPath, ["bun-build", ...kinds]))
        throw new TypeError("A Bun package entry differs from its retained import occurrences");
    }

    return;
  }

  if (!scope) throw new TypeError(`${label} omits required package-import scope evidence`);

  if (scope.kind === "not-walked") {
    let failureCode: ResolutionFailureCodeV2 | undefined;

    switch (scope.reason) {
      case "invalid-specifier":
        if (isValidPackageImportSpecifierV2(specifier))
          throw new TypeError(
            `${label} records an invalid-specifier scope for a valid private key`,
          );

        failureCode = "PACKAGE_IMPORT_UNSUPPORTED";
        break;
      case "generated-entry-collision":
        failureCode = "PACKAGE_IMPORT_UNSUPPORTED";
        break;
      case "compiler-entry-collision":
        failureCode = "PACKAGE_IMPORT_UNSUPPORTED";
        break;
      case "uncaptured-issuer":
        if (sources.has(pathIdentity(observed.from)))
          throw new TypeError(
            `${label} records an uncaptured issuer that is present in the source graph`,
          );

        failureCode = "MODULE_NOT_FOUND";
        break;
      case "explicit-override":
        if (native || !Object.prototype.hasOwnProperty.call(overrides, specifier))
          throw new TypeError(
            `${label} records an explicit override outside its browser override map`,
          );

        break;
    }

    if (
      scope.reason !== "explicit-override" &&
      (result.kind !== "failure" || result.code !== failureCode)
    )
      throw new TypeError(`${label} does not preserve its package-import refusal`);

    if (result.kind === "external")
      throw new TypeError(`${label} cannot externalize a package-private request`);

    return;
  }

  if (!isValidPackageImportSpecifierV2(specifier))
    throw new TypeError(`${label} walked an invalid package-private specifier`);

  if (!sources.has(pathIdentity(observed.from)))
    throw new TypeError(`${label} walked a package scope without a captured issuer source`);

  assertPackageScopeWalkV2(
    scope,
    observed.from,
    manifests,
    projectRootPath,
    `${label}.packageImportScope`,
  );

  if (scope.terminal.kind === "unavailable-manifest") {
    assertImportFailureV2(
      result,
      "INVALID_PACKAGE",
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  if (scope.terminal.kind !== "manifest") {
    assertImportFailureV2(
      result,
      "PACKAGE_NOT_FOUND",
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  const packageRoot = pathApiFor(scope.terminal.path.requested).dirname(
    scope.terminal.path.requested,
  );
  const manifest = manifests.get(pathIdentity(scope.terminal.path.canonical));

  if (!manifest || manifest.digest !== scope.terminal.digest)
    throw new TypeError(`${label} scope terminal does not match retained manifest bytes`);

  let parsed: unknown;

  try {
    parsed = JSON.parse(manifest.source) as unknown;
  } catch {
    parsed = undefined;
  }

  if (!isRecord(parsed)) {
    assertImportFailureV2(
      result,
      "INVALID_PACKAGE",
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  if (!manifest.importsPresent) {
    assertImportFailureV2(
      result,
      "IMPORTS_NO_MATCH",
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  const imports = parsed.imports;

  if (!isRecord(imports)) {
    assertImportFailureV2(
      result,
      "PACKAGE_IMPORT_UNSUPPORTED",
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  const importKeys = Object.keys(imports);

  if (!Object.prototype.hasOwnProperty.call(imports, specifier)) {
    const failureCode = importKeys.some((key) => packageImportPatternCouldMatchV2(key, specifier))
      ? "PACKAGE_IMPORT_UNSUPPORTED"
      : "IMPORTS_NO_MATCH";

    assertImportFailureV2(
      result,
      failureCode,
      Object.freeze({ kind: "none" }),
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  const runtimeConditions = new Set(
    conditions.filter(
      (condition) =>
        condition !== "types" && !condition.startsWith("types@") && !condition.startsWith("types:"),
    ),
  );
  const selected = selectPackageImportTargetV2(imports[specifier], runtimeConditions, [specifier]);

  if (selected.kind === "no-match") {
    const expected = Object.freeze({
      kind: "key" as const,
      key: specifier,
      conditionPath: Object.freeze([specifier]),
    });

    assertImportFailureV2(result, "IMPORTS_NO_MATCH", expected, scope.selection, `${label}.result`);
    return;
  }

  if (selected.kind === "blocked") {
    const expected = Object.freeze({
      kind: "key" as const,
      key: specifier,
      conditionPath: selected.conditionPath,
    });

    assertImportFailureV2(result, "IMPORTS_BLOCKED", expected, scope.selection, `${label}.result`);
    return;
  }

  if (
    selected.kind === "unsupported" ||
    selected.kind === "invalid-package" ||
    selected.kind === "invalid-target"
  ) {
    const expected = Object.freeze({
      kind: "key" as const,
      key: specifier,
      conditionPath: selected.conditionPath,
    });

    assertImportFailureV2(
      result,
      selected.kind === "unsupported"
        ? "PACKAGE_IMPORT_UNSUPPORTED"
        : selected.kind === "invalid-package"
          ? "INVALID_PACKAGE"
          : "INVALID_PACKAGE_TARGET",
      expected,
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  const targetPath = resolvePackageImportTargetPathV2(
    packageRoot,
    selected.target,
    projectRootPath,
    `${label}.target`,
  );

  if (targetPath.failureCode) {
    const expectedSelection: PackageImportSelectionV2 = Object.freeze({
      kind: "target",
      key: specifier,
      conditionPath: selected.conditionPath,
      targetPath: null,
    });

    assertImportFailureV2(
      result,
      targetPath.failureCode,
      expectedSelection,
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  if (!targetPath.requested || scope.selection.kind !== "target" || !scope.selection.targetPath)
    throw new TypeError(`${label} selected an imports target without path evidence`);

  const capturedTargetPath = scope.selection.targetPath;
  const expectedSelection: PackageImportSelectionV2 = Object.freeze({
    kind: "target",
    key: specifier,
    conditionPath: selected.conditionPath,
    targetPath: capturedTargetPath,
  });

  if (pathIdentity(capturedTargetPath.requested) !== pathIdentity(targetPath.requested))
    throw new TypeError(`${label} selected target request differs from its package-map string`);

  const targetWithinRoot = isWithinPackageImportRootV2(packageRoot, capturedTargetPath.canonical);

  if (!targetWithinRoot) {
    assertImportFailureV2(
      result,
      "INVALID_PACKAGE_TARGET",
      expectedSelection,
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  if (
    ![".js", ".mjs", ".cjs"].includes(
      pathApiFor(capturedTargetPath.canonical).extname(capturedTargetPath.canonical).toLowerCase(),
    )
  ) {
    assertImportFailureV2(
      result,
      "INVALID_PACKAGE_TARGET",
      expectedSelection,
      scope.selection,
      `${label}.result`,
    );
    return;
  }

  if (result.kind === "failure") {
    if (
      result.code !== "MODULE_NOT_FOUND" ||
      sources.has(pathIdentity(capturedTargetPath.canonical))
    )
      throw new TypeError(
        `${label} target-path failure does not match the missing captured module`,
      );

    if (JSON.stringify(scope.selection) !== JSON.stringify(expectedSelection))
      throw new TypeError(`${label} selected target path differs from its package-map result`);

    return;
  }

  if (
    result.kind !== "resolved" ||
    pathIdentity(result.filename) !== pathIdentity(capturedTargetPath.canonical)
  )
    throw new TypeError(`${label} resolved package import differs from its selected target path`);

  if (JSON.stringify(scope.selection) !== JSON.stringify(expectedSelection))
    throw new TypeError(`${label} selected target path differs from its package-map result`);
}

function assertPackageScopeWalkV2(
  scope: Extract<PackageImportScopeV2, { readonly kind: "walked" }>,
  observedFrom: string,
  manifests: ReadonlyMap<string, NativeClosureManifestV2>,
  projectRootPath: string,
  label: string,
): void {
  if (pathIdentity(scope.issuer.canonical) !== pathIdentity(observedFrom))
    throw new TypeError(`${label}.issuer does not match the observed request`);

  const pathApi = pathApiFor(projectRootPath);
  let directory = pathApi.dirname(scope.issuer.canonical);

  for (const [index, path] of scope.absent.entries()) {
    if (pathApi.basename(directory) === "node_modules")
      throw new TypeError(`${label}.absent continues past the node_modules boundary`);

    const expectedManifest = pathApi.resolve(pathApi.join(directory, "package.json"));

    if (
      pathIdentity(path.requested) !== pathIdentity(expectedManifest) ||
      pathIdentity(path.canonical) !== pathIdentity(path.requested)
    )
      throw new TypeError(
        `${label}.absent[${index}] does not match the ordered package-scope walk`,
      );

    directory = pathApi.dirname(directory);
  }

  const terminalPath = scope.terminal.path;

  if (scope.terminal.kind === "node_modules") {
    if (
      pathApi.basename(directory) !== "node_modules" ||
      pathIdentity(terminalPath.requested) !== pathIdentity(directory) ||
      pathIdentity(terminalPath.canonical) !== pathIdentity(directory)
    )
      throw new TypeError(`${label}.terminal does not match the node_modules boundary`);

    return;
  }

  if (scope.terminal.kind === "filesystem-root") {
    if (
      pathApi.dirname(directory) !== directory ||
      pathIdentity(terminalPath.requested) !== pathIdentity(directory) ||
      pathIdentity(terminalPath.canonical) !== pathIdentity(directory)
    )
      throw new TypeError(`${label}.terminal does not match the filesystem-root boundary`);

    return;
  }

  const expectedManifest = pathApi.resolve(pathApi.join(directory, "package.json"));

  if (pathIdentity(terminalPath.requested) !== pathIdentity(expectedManifest))
    throw new TypeError(`${label}.terminal does not match the next package-scope manifest`);

  if (scope.terminal.kind === "manifest") {
    const manifest = manifests.get(pathIdentity(terminalPath.canonical));

    if (!manifest || manifest.digest !== scope.terminal.digest)
      throw new TypeError(`${label}.terminal does not match retained manifest bytes`);
  } else if (manifests.has(pathIdentity(terminalPath.canonical))) {
    throw new TypeError(`${label}.terminal marks a retained manifest as unavailable`);
  }
}

function assertImportFailureV2(
  result: ModuleResolutionResultV2 | NativeExternalResultV2,
  code: ResolutionFailureCodeV2,
  expectedSelection: PackageImportSelectionV2,
  actualSelection: PackageImportSelectionV2,
  label: string,
): void {
  if (
    result.kind !== "failure" ||
    result.code !== code ||
    JSON.stringify(actualSelection) !== JSON.stringify(expectedSelection)
  )
    throw new TypeError(`${label} does not match its retained package-import decision`);
}

function selectPackageImportTargetV2(
  value: unknown,
  conditions: ReadonlySet<string>,
  conditionPath: readonly string[],
):
  | { readonly kind: "target"; readonly target: string; readonly conditionPath: readonly string[] }
  | { readonly kind: "no-match" }
  | { readonly kind: "blocked"; readonly conditionPath: readonly string[] }
  | { readonly kind: "unsupported"; readonly conditionPath: readonly string[] }
  | { readonly kind: "invalid-package"; readonly conditionPath: readonly string[] }
  | { readonly kind: "invalid-target"; readonly conditionPath: readonly string[] } {
  if (value === null) return { kind: "blocked", conditionPath };
  if (typeof value === "string") return { kind: "target", target: value, conditionPath };
  if (Array.isArray(value)) return { kind: "unsupported", conditionPath };
  if (!isRecord(value)) return { kind: "invalid-target", conditionPath };
  if (Object.keys(value).some(isArrayIndexKeyV2)) return { kind: "invalid-package", conditionPath };

  for (const [condition, target] of Object.entries(value)) {
    if (condition !== "default" && !conditions.has(condition)) continue;
    const selected = selectPackageImportTargetV2(target, conditions, [...conditionPath, condition]);

    if (selected.kind !== "no-match") return selected;
  }

  return { kind: "no-match" };
}

function isArrayIndexKeyV2(key: string): boolean {
  if (!/^\d+$/u.test(key)) return false;

  const value = Number(key);

  return value < 4_294_967_295 && String(value) === key;
}

function packageImportPatternCouldMatchV2(key: string, specifier: string): boolean {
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

function isValidPackageImportSpecifierV2(specifier: string): boolean {
  const key = specifier.slice(1);

  return (
    specifier.startsWith("#") &&
    key.length > 0 &&
    !key.startsWith("/") &&
    !key.endsWith("/") &&
    !/[*?\\#]/u.test(key) &&
    !key.includes("://")
  );
}

function resolvePackageImportTargetPathV2(
  packageRoot: string,
  target: string,
  projectRootPath: string,
  label: string,
): { readonly requested?: string; readonly failureCode?: ResolutionFailureCodeV2 } {
  if (!target.startsWith("./") || target.includes("*"))
    return { failureCode: "PACKAGE_IMPORT_UNSUPPORTED" };

  if (/[?#]/u.test(target) || target.includes("\\") || /%2f|%5c/iu.test(target))
    return { failureCode: "INVALID_PACKAGE_TARGET" };

  let decoded: string;

  try {
    decoded = decodeURIComponent(target);
  } catch {
    return { failureCode: "INVALID_PACKAGE_TARGET" };
  }

  if (
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded
      .slice(2)
      .split("/")
      .some((part) => part === "." || part === ".." || part === "node_modules")
  )
    return { failureCode: "INVALID_PACKAGE_TARGET" };

  const pathApi = pathApiFor(projectRootPath);
  const requested = pathApi.resolve(packageRoot, decoded);

  if (pathApiFor(requested) !== pathApi)
    throw new TypeError(`${label} uses a different path flavor from projectRoot`);

  const displacement = pathApi.relative(packageRoot, requested);

  if (!displacement || isAbsoluteCaptured(displacement, pathApi) || displacement.startsWith(".."))
    return { failureCode: "INVALID_PACKAGE_TARGET" };

  if (![".js", ".mjs", ".cjs"].includes(pathApi.extname(requested).toLowerCase()))
    return { failureCode: "INVALID_PACKAGE_TARGET" };

  return { requested };
}

function isWithinPackageImportRootV2(root: string, filename: string): boolean {
  const pathApi = pathApiFor(root);
  const displacement = pathApi.relative(pathApi.resolve(root), pathApi.resolve(filename));

  return (
    displacement !== "" &&
    !isAbsoluteCaptured(displacement, pathApi) &&
    !displacement.startsWith("..")
  );
}

function readSource(value: unknown, label: string, projectRootPath: string): NativeClosureSourceV1 {
  const fields = dataFields(value, ["filename", "source", "digest"], label);
  const filename = assertAbsolutePath(
    stringField(fields, "filename", label),
    `${label}.filename`,
    projectRootPath,
  );

  const source = stringField(fields, "source", label);
  const digest = readDigest(fields.get("digest"), `${label}.digest`);

  assertContentDigest(source, digest, `${label}.source`);

  return Object.freeze({ filename, source, digest });
}

function readManifest(
  value: unknown,
  label: string,
  projectRootPath: string,
): NativeClosureManifestV1 {
  const hasPackageName = isRecordWithOwnKey(value, "packageName");
  const fields = dataFields(
    value,
    hasPackageName
      ? ["filename", "source", "digest", "packageName", "exportsPresent"]
      : ["filename", "source", "digest", "exportsPresent"],
    label,
  );
  const filename = assertAbsolutePath(
    stringField(fields, "filename", label),
    `${label}.filename`,
    projectRootPath,
  );
  const source = stringField(fields, "source", label);
  const digest = readDigest(fields.get("digest"), `${label}.digest`);
  const packageName = hasPackageName ? stringField(fields, "packageName", label) : undefined;
  const exportsPresent = fields.get("exportsPresent");

  assertContentDigest(source, digest, `${label}.source`);

  if (typeof exportsPresent !== "boolean")
    throw new TypeError(`${label}.exportsPresent must be boolean`);

  let parsed: unknown = {};

  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    parsed = {};
  }

  const parsedName = isRecord(parsed) && typeof parsed.name === "string" ? parsed.name : undefined;
  const parsedExports = isRecord(parsed) && Object.prototype.hasOwnProperty.call(parsed, "exports");

  if (packageName !== parsedName || exportsPresent !== parsedExports)
    throw new TypeError(`${label} package metadata differs from its retained JSON bytes`);

  return Object.freeze({
    filename,
    source,
    digest,
    ...(packageName === undefined ? {} : { packageName }),
    exportsPresent,
  });
}

function readManifestV2(
  value: unknown,
  label: string,
  projectRootPath: string,
): NativeClosureManifestV2 {
  const hasPackageName = isRecordWithOwnKey(value, "packageName");
  const fields = dataFields(
    value,
    hasPackageName
      ? ["filename", "source", "digest", "packageName", "exportsPresent", "importsPresent"]
      : ["filename", "source", "digest", "exportsPresent", "importsPresent"],
    label,
  );
  const filename = assertAbsolutePath(
    stringField(fields, "filename", label),
    `${label}.filename`,
    projectRootPath,
  );
  const source = stringField(fields, "source", label);
  const digest = readDigest(fields.get("digest"), `${label}.digest`);
  const packageName = hasPackageName ? stringField(fields, "packageName", label) : undefined;
  const exportsPresent = fields.get("exportsPresent");
  const importsPresent = fields.get("importsPresent");

  assertContentDigest(source, digest, `${label}.source`);

  if (typeof exportsPresent !== "boolean" || typeof importsPresent !== "boolean")
    throw new TypeError(`${label} exportsPresent and importsPresent must be boolean`);

  let parsed: unknown;
  let validObject = false;

  try {
    parsed = JSON.parse(source) as unknown;
    validObject = isRecord(parsed);
  } catch {
    parsed = undefined;
  }

  const parsedObject = validObject && isRecord(parsed) ? parsed : undefined;
  const parsedName =
    parsedObject && typeof parsedObject.name === "string" ? parsedObject.name : undefined;
  const parsedExports =
    parsedObject !== undefined && Object.prototype.hasOwnProperty.call(parsedObject, "exports");
  const parsedImports =
    parsedObject !== undefined && Object.prototype.hasOwnProperty.call(parsedObject, "imports");

  if (
    packageName !== parsedName ||
    exportsPresent !== parsedExports ||
    importsPresent !== parsedImports
  )
    throw new TypeError(`${label} package metadata differs from its retained JSON bytes`);

  return Object.freeze({
    filename,
    source,
    digest,
    ...(packageName === undefined ? {} : { packageName }),
    exportsPresent,
    importsPresent,
  });
}

function readNativePolicy(value: unknown, label: string): NativePolicyProjection {
  const fields = dataFields(
    value,
    [
      "version",
      "binding",
      "moduleABI",
      "runtimeVersion",
      "conditions",
      "externalModules",
      "provenance",
    ],
    label,
  );
  const binding = readPolicyBinding(fields.get("binding"), `${label}.binding`);
  const moduleABI = fields.get("moduleABI");

  if (
    fields.get("version") !== 1 ||
    (moduleABI !== "node-captured-esm-v1" &&
      moduleABI !== "bun-captured-esm-v1" &&
      moduleABI !== "workerd-module-worker-v1")
  )
    throw new TypeError(`${label} version or module ABI is invalid`);

  if (
    (binding.declaration.runtime === "node" && moduleABI !== "node-captured-esm-v1") ||
    (binding.declaration.runtime === "bun" && moduleABI !== "bun-captured-esm-v1") ||
    (binding.declaration.runtime === "workerd" && moduleABI !== "workerd-module-worker-v1")
  )
    throw new TypeError(label + " module ABI does not match its runtime binding");

  return Object.freeze({
    version: 1,
    binding,
    moduleABI,
    runtimeVersion: nonemptyString(fields.get("runtimeVersion"), `${label}.runtimeVersion`),
    conditions: readStringArray(fields.get("conditions"), `${label}.conditions`),
    externalModules: readStringArray(fields.get("externalModules"), `${label}.externalModules`),
    provenance: nonemptyString(fields.get("provenance"), `${label}.provenance`),
  });
}

function readPolicyBinding(value: unknown, label: string): NativePolicyProjection["binding"] {
  const fields = dataFields(
    value,
    ["version", "declaration", "descriptorIdentity", "descriptorRevision"],
    label,
  );
  const declarationFields = dataFields(
    fields.get("declaration"),
    ["version", "runtime", "profile"],
    `${label}.declaration`,
  );
  const runtime = declarationFields.get("runtime");
  const profile = declarationFields.get("profile");
  const descriptorIdentity = nonemptyString(
    fields.get("descriptorIdentity"),
    `${label}.descriptorIdentity`,
  );

  if (
    fields.get("version") !== 1 ||
    declarationFields.get("version") !== 1 ||
    fields.get("descriptorRevision") !== 1
  )
    throw new TypeError(`${label} version or descriptor revision is invalid`);

  if (
    (runtime !== "node" && runtime !== "bun" && runtime !== "workerd") ||
    typeof profile !== "string" ||
    (runtime === "node" &&
      (profile !== "fetch" || descriptorIdentity !== "hesperia.target/node-fetch/1")) ||
    (runtime === "bun" &&
      !(
        (profile === "elysia" && descriptorIdentity === "hesperia.target/bun-elysia/1") ||
        (profile === "hono" && descriptorIdentity === "hesperia.target/bun-hono/1") ||
        (profile === "h3" && descriptorIdentity === "hesperia.target/bun-h3/1")
      )) ||
    (runtime === "workerd" &&
      (profile !== "module-worker" ||
        descriptorIdentity !== "hesperia.target/workerd-module-worker/1"))
  )
    throw new TypeError(`${label} declaration and descriptor do not match`);

  return Object.freeze({
    version: 1,
    declaration: Object.freeze({ version: 1, runtime, profile }),
    descriptorIdentity,
    descriptorRevision: 1,
  });
}

function projectNativePolicy(policy: NativeTargetPolicyV1): NativePolicyProjection {
  const binding = policy.binding;

  return Object.freeze({
    version: policy.version,
    binding: Object.freeze({
      version: binding.version,
      declaration: Object.freeze({
        version: binding.declaration.version,
        runtime: binding.declaration.runtime,
        profile: binding.declaration.profile,
      }),
      descriptorIdentity: binding.descriptorIdentity,
      descriptorRevision: binding.descriptorRevision,
    }),
    moduleABI: policy.moduleABI,
    runtimeVersion: policy.runtimeVersion,
    conditions: Object.freeze([...policy.conditions]),
    externalModules: Object.freeze([...policy.externalModules]),
    provenance: policy.provenance,
  }) as NativePolicyProjection;
}

function readExistingAbsolutePaths(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  label: string,
): readonly string[] {
  const paths = readStringArray(value, label);
  const seen = new Set<string>();

  for (const filename of paths) {
    assertAbsolutePath(filename, label);
    const key = pathIdentity(filename);

    if (!sources.has(key) || seen.has(key))
      throw new TypeError(`${label} has a duplicate or uncaptured path`);

    seen.add(key);
  }

  return paths;
}

function readGeneratedImports(
  value: unknown,
  sources: ReadonlyMap<string, NativeClosureSourceV1>,
  label: string,
): readonly (readonly [string, string])[] {
  const aliases = new Set<string>();
  const imports = readArray(value, label, (item, index) => {
    const pair = readArray(item, `${label}[${index}]`, (part, partIndex) => {
      if (typeof part !== "string")
        throw new TypeError(`${label}[${index}][${partIndex}] must be a string`);

      return part;
    });

    if (pair.length !== 2 || pair[0]!.length === 0)
      throw new TypeError(`${label}[${index}] must be a specifier/path pair`);

    const specifier = pair[0]!;
    const filename = pair[1]!;

    assertAbsolutePath(filename, `${label}[${index}][1]`);

    if (aliases.has(specifier) || !sources.has(pathIdentity(filename)))
      throw new TypeError(`${label}[${index}] is duplicated or names uncaptured source bytes`);

    aliases.add(specifier);

    return Object.freeze([specifier, filename] as const);
  });

  return imports;
}

function readProjectFilename(
  filename: string,
  projectRoot: NativeFinalServerClosureV2["projectRoot"],
  label: string,
): string {
  if (filename.length === 0) throw new TypeError(`${label} must be nonempty`);

  const projectPath = pathApiFor(projectRoot.constructorPath);
  const normalized = filename.replaceAll("\\", "/");
  const detectedPath = pathApiFor(normalized);

  if (
    detectedPath !== projectPath &&
    isAbsoluteCaptured(normalized, detectedPath) &&
    !(projectPath === posix && normalized.startsWith("//"))
  )
    throw new TypeError(`${label} uses a different captured path flavor from projectRoot`);

  if (isAbsoluteCaptured(normalized, projectPath)) {
    const absolute = projectPath.resolve(normalized);
    const displacement = projectPath.relative(projectRoot.constructorPath, absolute);
    const inside = !isOutsideRoot(displacement, projectPath);

    if (inside || normalized !== slash(absolute))
      throw new TypeError(`${label} is not the producer's canonical project-relative filename`);

    return filename;
  }

  if (normalized.split("/").some((part) => part === ".."))
    throw new TypeError(`${label} escapes projectRoot without an absolute identity`);

  const absolute = projectPath.resolve(projectRoot.constructorPath, normalized);
  const displacement = projectPath
    .relative(projectRoot.constructorPath, absolute)
    .replaceAll("\\", "/");

  if (displacement !== normalized)
    throw new TypeError(`${label} is not the producer's canonical project-relative filename`);

  return filename;
}

function readStringRecord(value: unknown, label: string): Readonly<Record<string, string>> {
  if (!isRecord(value)) throw new TypeError(`${label} must be a record`);

  const output: Record<string, string> = {};

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(`${label} cannot contain symbol keys`);

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string")
      throw new TypeError(`${label}.${key} must be an own string data field`);

    Object.defineProperty(output, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return Object.freeze(output);
}

function readStringArray(value: unknown, label: string): readonly string[] {
  return readArray(value, label, (item, index) => {
    if (typeof item !== "string") throw new TypeError(`${label}[${index}] must be a string`);

    return item;
  });
}

function readArray<T>(
  value: unknown,
  label: string,
  readItem: (item: unknown, index: number) => T,
): readonly T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError(`${label} must be a plain array`);

  const keys = Reflect.ownKeys(value);
  const lengthDescriptor = Reflect.getOwnPropertyDescriptor(value, "length");

  if (!lengthDescriptor || !("value" in lengthDescriptor))
    throw new TypeError(`${label}.length must be an own data field`);

  const length = lengthDescriptor.value;

  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0)
    throw new TypeError(`${label}.length must be an own data field`);

  if (keys.length !== length + 1 || keys[length] !== "length")
    throw new TypeError(`${label} must be a dense array without extra keys`);

  for (let index = 0; index < length; index++)
    if (keys[index] !== String(index))
      throw new TypeError(`${label} must be a dense array without extra keys`);

  const output: T[] = [];

  for (let index = 0; index < length; index++) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`${label}[${index}] must be an own data element`);

    output.push(readItem(descriptor.value, index));
  }

  return Object.freeze(output);
}

function dataFields(value: unknown, expected: readonly string[], label: string): Fields {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);

  const keys = Reflect.ownKeys(value);

  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]))
    throw new TypeError(`${label} has unexpected, missing or misordered own fields`);

  const fields = new Map<string, unknown>();

  for (const key of expected) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`${label}.${key} must be an own data field`);

    fields.set(key, descriptor.value);
  }

  return fields;
}

function ownDataField(value: unknown, key: string, label: string): unknown {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);

  const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

  if (!descriptor || !("value" in descriptor))
    throw new TypeError(`${label}.${key} must be an own data field`);

  return descriptor.value;
}

function stringField(fields: Fields, key: string, label: string): string {
  const value = fields.get(key);

  if (typeof value !== "string") throw new TypeError(`${label}.${key} must be a string`);

  return value;
}

function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be a nonempty string`);

  return value;
}

function readDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !digestPattern.test(value))
    throw new TypeError(`${label} must be a lowercase SHA-256 digest`);

  return value;
}

function readFailureCode(value: unknown, label: string): ResolutionFailureCode {
  if (
    value !== "HOST_IMPORT" &&
    value !== "PACKAGE_IMPORT_UNSUPPORTED" &&
    value !== "MODULE_NOT_FOUND" &&
    value !== "PACKAGE_NOT_FOUND" &&
    value !== "INVALID_PACKAGE" &&
    value !== "INVALID_PACKAGE_TARGET" &&
    value !== "EXPORTS_NO_MATCH" &&
    value !== "EXPORTS_BLOCKED"
  )
    throw new TypeError(`${label} is not a recognized resolver failure code`);

  return value;
}

function readFailureCodeV2(value: unknown, label: string): ResolutionFailureCodeV2 {
  if (value === "IMPORTS_NO_MATCH" || value === "IMPORTS_BLOCKED") return value;

  return readFailureCode(value, label);
}

function assertContentDigest(source: string, digest: string, label: string): void {
  if (contentDigest(source) !== digest)
    throw new TypeError(`${label} digest does not match its UTF-8 bytes`);
}

function contentDigest(source: string): string {
  return `sha256-${createHash("sha256").update(source, "utf8").digest("hex")}`;
}

function jsonDigest(value: unknown): string {
  const serialized = JSON.stringify(value);

  if (typeof serialized !== "string")
    throw new TypeError("Native policy did not serialize as JSON data");

  return `sha256-${createHash("sha256").update(serialized, "utf8").digest("hex")}`;
}

function assertAbsolutePath(value: string, label: string, referencePath?: string): string {
  const pathApi = pathApiFor(referencePath ?? value);

  if (!isAbsoluteCaptured(value, pathApi))
    throw new TypeError(`${label} must be absolute in its captured path flavor`);

  return value;
}

function pathIdentity(value: string): string {
  const pathApi = pathApiFor(value);

  if (!isAbsoluteCaptured(value, pathApi)) throw new TypeError("Path identity must be absolute");

  const normalized = slash(pathApi.normalize(value));

  return pathApi === win32 ? normalized.toLowerCase() : normalized;
}

function resolveCaptured(root: string, value: string): string {
  const pathApi = pathApiFor(root);

  return isAbsoluteCaptured(value, pathApi) ? pathApi.resolve(value) : pathApi.resolve(root, value);
}

function pathApiFor(value: string): typeof posix | typeof win32 {
  return /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith("\\\\") ||
    /^\/\/[^/]+\/[^/]+(?:\/|$)/u.test(value)
    ? win32
    : posix;
}

function isAbsoluteCaptured(value: string, pathApi: typeof posix | typeof win32): boolean {
  if (pathApi === posix) return posix.isAbsolute(value);

  return (
    /^[A-Za-z]:[\\/]/u.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/u.test(value)
  );
}

function isOutsideRoot(displacement: string, pathApi: typeof posix | typeof win32): boolean {
  return (
    isAbsoluteCaptured(displacement, pathApi) ||
    displacement === ".." ||
    displacement.startsWith(`..${pathApi.sep}`)
  );
}

function slash(value: string): string {
  return value.replaceAll("\\", "/");
}

function uniqueByPath<T>(
  items: readonly T[],
  filenameOf: (item: T) => string,
  label: string,
): Map<string, T> {
  const values = new Map<string, T>();

  for (const item of items) {
    const filename = filenameOf(item);
    const key = pathIdentity(filename);

    if (values.has(key)) throw new TypeError(`${label} contains duplicate path identities`);

    values.set(key, item);
  }

  return values;
}

function assertUniqueRequests(
  items: readonly { readonly observed: { readonly from: string; readonly specifier: string } }[],
  label: string,
): void {
  const keys = new Set<string>();

  for (const { observed } of items) {
    const key = JSON.stringify([pathIdentity(observed.from), observed.specifier]);

    if (keys.has(key)) throw new TypeError(`${label} contains duplicate request identities`);

    keys.add(key);
  }
}

function sameRootModuleEvidence(
  projectRoot: string,
  left: CheckedSourceEvidenceV1,
  right: CheckedSourceEvidenceV1,
): boolean {
  if (left.rootModules.length !== right.rootModules.length) return false;

  const absoluteFilename = (item: { readonly filename: string }) =>
    resolveCaptured(projectRoot, item.filename);
  const leftInputs = uniqueByPath(left.inputs, absoluteFilename, "server.checked.sources.inputs");
  const rightInputs = uniqueByPath(right.inputs, absoluteFilename, "resume.checked.sources.inputs");
  const rightRoots = new Map(
    right.rootModules.map((item) => [pathIdentity(absoluteFilename(item)), item.digest]),
  );

  return left.rootModules.every((item) => {
    const key = pathIdentity(absoluteFilename(item));
    const leftInput = leftInputs.get(key);
    const rightInput = rightInputs.get(key);

    return (
      rightRoots.get(key) === item.digest &&
      leftInput !== undefined &&
      rightInput !== undefined &&
      leftInput.digest === item.digest &&
      rightInput.digest === item.digest &&
      leftInput.source === rightInput.source
    );
  });
}

function assertCapturedFork(
  base: {
    readonly sources: readonly NativeClosureSourceV1[];
    readonly manifests: readonly (NativeClosureManifestV1 | NativeClosureManifestV2)[];
  },
  delivered: {
    readonly sources: readonly NativeClosureSourceV1[];
    readonly manifests: readonly (NativeClosureManifestV1 | NativeClosureManifestV2)[];
  },
  label: string,
): void {
  const deliveredSources = uniqueByPath(
    delivered.sources,
    (item) => item.filename,
    `${label}.sources`,
  );
  const deliveredManifests = uniqueByPath(
    delivered.manifests,
    (item) => item.filename,
    `${label}.manifests`,
  );

  for (const source of base.sources) {
    const captured = deliveredSources.get(pathIdentity(source.filename));

    if (!captured || !sameOrderedResolverData(captured, source))
      throw new TypeError(`${label} dropped or changed an inherited source`);
  }

  for (const manifest of base.manifests) {
    const captured = deliveredManifests.get(pathIdentity(manifest.filename));

    if (!captured || !sameOrderedResolverData(captured, manifest))
      throw new TypeError(`${label} dropped or changed an inherited manifest`);
  }
}

function assertForkEdges<
  T extends { readonly observed: { readonly from: string; readonly specifier: string } },
>(
  base: readonly T[],
  delivered: readonly T[],
  replacedSpecifiers: ReadonlySet<string>,
  label: string,
): void {
  const deliveredByRequest = new Map(
    delivered.map((edge) => [requestIdentity(edge.observed.from, edge.observed.specifier), edge]),
  );

  for (const edge of base) {
    if (replacedSpecifiers.has(edge.observed.specifier)) continue;

    const captured = deliveredByRequest.get(
      requestIdentity(edge.observed.from, edge.observed.specifier),
    );

    if (!captured || !sameOrderedResolverData(captured, edge))
      throw new TypeError(`${label} dropped or changed an inherited request`);
  }
}

/** Compare the ordered, normalized records emitted by the resolver evidence readers. */
function sameOrderedResolverData(left: unknown, right: unknown): boolean {
  if (left === right) return true;

  if (Array.isArray(left))
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameOrderedResolverData(value, right[index]))
    );

  if (Array.isArray(right) || !isRecord(left) || !isRecord(right)) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) => key === rightKeys[index] && sameOrderedResolverData(left[key], right[key]),
    )
  );
}

function requestIdentity(from: string, specifier: string): string {
  return JSON.stringify([pathIdentity(from), specifier]);
}

function sameStrings(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    actual.length === expected.length && actual.every((item, index) => item === expected[index])
  );
}

function sortedStrings(values: readonly string[]): readonly string[] {
  return [...values].sort();
}

function parsePackageSpecifier(
  specifier: string,
  projectRootPath: string,
): { readonly packageName: string; readonly subpath: string } | undefined {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:") ||
    specifier.startsWith("bun:") ||
    pathApiFor(projectRootPath).isAbsolute(specifier)
  )
    return undefined;

  const parts = specifier.split("/");
  const packageName = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];

  if (!packageName || (specifier.startsWith("@") && parts.length < 2)) return undefined;

  const suffix = specifier.slice(packageName.length).replace(/^\//u, "");

  return { packageName, subpath: suffix ? `./${suffix}` : "." };
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function isRecordWithOwnKey(value: unknown, key: string): boolean {
  return isRecord(value) && Reflect.ownKeys(value).includes(key);
}
