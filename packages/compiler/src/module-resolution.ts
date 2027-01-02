import {
  captureCommonJsPackage,
  commonJsEntry,
  closedPackageLeaf,
  type BunCommonJsPackage,
} from "./bun-commonjs.ts";
import { moduleImportCoverage } from "./native-module-imports.ts";
import {
  bunRequestKey,
  observeBunPackageEntries,
  type BunEntrySelection,
  type BunEntryRequest,
} from "./bun-package-entries.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { absolutePathKey as pathKey } from "./utils.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkedResumeCheckingDeclarations } from "./render-emission.ts";
import type { CheckingSession } from "./checking.ts";
import { takeCheckingDeclarations } from "./checking-origin.ts";
import type { CompileResult } from "./compilation.ts";
import type { ProjectCompilation } from "./project-compilation.ts";

/** @internal Actual Tooling selection retained by a generated checking resolver. */
export interface ResumeCheckingExpectation {
  readonly inputPreparation: object;
  readonly pair: { readonly server: ProjectCompilation; readonly resume: ProjectCompilation };
  readonly modules: readonly {
    readonly specifier: string;
    readonly filename: string;
    readonly moduleId: string;
    readonly result: CompileResult;
  }[];
  readonly generatedIssuers: readonly {
    readonly filename: string;
    readonly source: string;
    readonly kind: string;
  }[];
  readonly runtimeAliasSelection: {
    readonly issuerFilename: string;
    readonly aliasSpecifier: string;
    readonly browser: { readonly filename: string; readonly digest: string };
    readonly native: { readonly filename: string; readonly digest: string };
  };
}

interface ResumeCheckingBinding {
  readonly expectation: ResumeCheckingExpectation;
  readonly role: "browser" | "native";
  readonly declarations: ReadonlyMap<
    string,
    { readonly filename: string; readonly source: string }
  >;
  readonly inputPreparation: object;
  readonly pair: ResumeCheckingExpectation["pair"];
  readonly server: ProjectCompilation;
  readonly resume: ProjectCompilation;
  readonly modules: ResumeCheckingExpectation["modules"];
  readonly issuers: ResumeCheckingExpectation["generatedIssuers"];
  readonly runtime: ResumeCheckingExpectation["runtimeAliasSelection"];
}

/** The two browser build modes whose package conditions are part of resolution. */
export type BrowserBuildMode = "development" | "production";

/** Exact import names mapped to packages or project-config-relative replacement modules. */
export type BrowserResolutionOverrides = Readonly<Record<string, string>>;

/** Per-target project resolution settings shared by checking and tooling. */
export interface ProjectResolutionOverrides {
  /** Browser replacements apply once to exact import names; package conditions still apply. */
  readonly browser: BrowserResolutionOverrides;
}

/** Failure classes returned by the resolver before a compiler diagnostic is attached. */
export type ModuleResolutionFailureCodeV2 =
  | "HOST_IMPORT"
  | "PACKAGE_IMPORT_UNSUPPORTED"
  | "MODULE_NOT_FOUND"
  | "PACKAGE_NOT_FOUND"
  | "INVALID_PACKAGE"
  | "INVALID_PACKAGE_TARGET"
  | "EXPORTS_NO_MATCH"
  | "EXPORTS_BLOCKED"
  | "IMPORTS_NO_MATCH"
  | "IMPORTS_BLOCKED";

/** Failure-code union emitted by the current resolver graph. */
export type ModuleResolutionFailureCode = ModuleResolutionFailureCodeV2;

/** A source captured by this resolution snapshot, including its stable content digest. */
export interface CapturedModuleSource {
  /** Canonical absolute path whose first captured bytes are used for this build. */
  readonly filename: string;
  /** Exact UTF-8 source captured for this path; later filesystem changes are ignored. */
  readonly source: string;
  /** Full SHA-256 digest of `source`, prefixed with `sha256-` for build records. */
  readonly digest: string;
}

/** A package manifest captured in a V2 resolver graph. */
export interface CapturedPackageManifestV2 {
  /** Canonical absolute package.json path observed while resolving a dependency. */
  readonly filename: string;
  /** Exact manifest bytes observed for this path, including malformed JSON when present. */
  readonly source: string;
  /** Full SHA-256 digest of `source`, prefixed with `sha256-`. */
  readonly digest: string;
  /** Authored package name when the manifest contains a string `name` field. */
  readonly packageName?: string;
  /** Whether valid captured JSON object bytes explicitly own an `exports` field. */
  readonly exportsPresent: boolean;
  /** Whether valid captured JSON object bytes explicitly own an `imports` field. */
  readonly importsPresent: boolean;
}

/** Manifest payload used by current resolver snapshots. */
export type CapturedPackageManifest = CapturedPackageManifestV2;

/** A path request and the first path identity observed by the resolver. */
export interface ResolutionPathV2 {
  /** Absolute lexical path requested at the actual resolver boundary. */
  readonly requested: string;
  /** First canonical path identity recorded for that request. */
  readonly canonical: string;
}

/** The final owner or boundary reached by an issuer's package-scope walk. */
export type PackageScopeTerminalV2 =
  | {
      /** The nearest readable manifest, including malformed JSON bytes. */
      readonly kind: "manifest";
      /** Requested and recorded identities for the owner manifest. */
      readonly path: ResolutionPathV2;
      /** Digest of the exact captured manifest bytes. */
      readonly digest: string;
    }
  | {
      /** The nearest package manifest could not be read. */
      readonly kind: "unavailable-manifest";
      /** Requested and recorded identities for the unreadable manifest. */
      readonly path: ResolutionPathV2;
    }
  | {
      /** Scope traversal stopped at Node's dependency directory boundary or filesystem root. */
      readonly kind: "node_modules" | "filesystem-root";
      /** Requested and recorded identities for the boundary directory. */
      readonly path: ResolutionPathV2;
    };

/** Selection result retained for one private package-import request. */
export type PackageImportSelectionV2 =
  | {
      /** No exact imports key was selected. */
      readonly kind: "none";
    }
  | {
      /** An exact private key matched, but no supported string target was selected. */
      readonly kind: "key";
      /** Exact key from the owning manifest's imports object. */
      readonly key: string;
      /** Key followed by the actual ordered condition branch reached. */
      readonly conditionPath: readonly string[];
    }
  | {
      /** An exact private key selected a string target. */
      readonly kind: "target";
      /** Exact key from the owning manifest's imports object. */
      readonly key: string;
      /** Key followed by the actual ordered condition branch selected. */
      readonly conditionPath: readonly string[];
      /** Actual target path identity; null when target syntax was refused before lookup. */
      readonly targetPath: ResolutionPathV2 | null;
    };

/** Package-scope and imports-map evidence retained on one resolver edge. */
export type PackageImportScopeV2 = {
  /** Issuer path identities at the resolver boundary that performed this lookup. */
  readonly issuer: ResolutionPathV2;
} & (
  | {
      /** The resolver did not consult the issuer's imports map. */
      readonly kind: "not-walked";
      /** Why the request did not reach an imports map. */
      readonly reason:
        | "invalid-specifier"
        | "generated-entry-collision"
        | "compiler-entry-collision"
        | "uncaptured-issuer"
        | "explicit-override";
    }
  | {
      /** The resolver inspected each listed absent manifest, then reached `terminal`. */
      readonly kind: "walked";
      /** Ordered absent manifest paths observed before the terminal scope result. */
      readonly absent: readonly ResolutionPathV2[];
      /** Nearest owning manifest, unreadable manifest, or stopping directory. */
      readonly terminal: PackageScopeTerminalV2;
      /** Exact imports-map match and target observation, when one was reached. */
      readonly selection: PackageImportSelectionV2;
    }
);

/** The package decision that led to one resolved module in a V2 graph. */
export type ModuleResolutionProvenanceV2 = {
  /** Complete resolver condition set used for this request. */
  readonly conditions: readonly string[];
  /** Ordered package-map keys or resolver selection markers recorded for this request. */
  readonly conditionPath: readonly string[];
} & (
  | {
      /** Package owning the selected exports target, when present. */
      readonly packageName?: string;
      /** Captured manifest that supplied the selected exports map. */
      readonly packageManifest: string;
      /** Requested package subpath, such as `.` or `./feature`. */
      readonly packageSubpath: string;
      /** Imports-map key is absent from exports provenance. */
      readonly packageImport?: never;
    }
  | {
      /** Package owning the selected imports target, when present. */
      readonly packageName?: string;
      /** Captured manifest that supplied the selected imports map. */
      readonly packageManifest: string;
      /** Exact private key selected by this package's imports map. */
      readonly packageImport: string;
      /** Exports subpath is absent from imports provenance. */
      readonly packageSubpath?: never;
    }
  | {
      /** Non-package selections have no package name. */
      readonly packageName?: never;
      /** Non-package selections have no package manifest. */
      readonly packageManifest?: never;
      /** Non-package selections have no exports subpath. */
      readonly packageSubpath?: never;
      /** Non-package selections have no private import key. */
      readonly packageImport?: never;
    }
);

/** Provenance shape emitted by the current resolver graph. */
export type ModuleResolutionProvenance = ModuleResolutionProvenanceV2;

/** A successfully resolved source module. */
export interface ResolvedModule {
  /** This result contains a captured source rather than a live filesystem path. */
  readonly kind: "resolved";
  /** Canonical absolute source path selected by the resolver. */
  readonly filename: string;
  /** Exact captured source bytes for `filename`. */
  readonly source: string;
  /** Digest matching `source` and the resolver snapshot record. */
  readonly digest: string;
  /** Conditions and package-map decisions that selected this source. */
  readonly provenance: ModuleResolutionProvenance;
}

/** A structured resolution failure. */
export interface ModuleResolutionFailure {
  /** This request was rejected and must not be delegated to another resolver. */
  readonly kind: "failure";
  /** Stable failure class suitable for compiler diagnostics and build records. */
  readonly code: ModuleResolutionFailureCode;
  /** Canonical importer path used for the request. */
  readonly from: string;
  /** Authored import text that failed resolution. */
  readonly specifier: string;
  /** Human-readable explanation retaining the selected failure cause. */
  readonly message: string;
}

/** A result from one cached module request. */
export type ModuleResolution = ResolvedModule | ModuleResolutionFailure;

/** One dependency request observed by the immutable resolver snapshot. */
export type ModuleResolutionEdgeV2 = {
  /** Canonical importer path, ordered by first observation in the snapshot. */
  readonly from: string;
  /** Authored import text requested by `from`. */
  readonly specifier: string;
  /** Scope and selection evidence for private imports, including their refusals. */
  readonly packageImportScope?: PackageImportScopeV2;
} & (
  | {
      /** The request selected captured source bytes. */
      readonly outcome: "resolved";
      /** Canonical selected source path. */
      readonly resolvedFilename: string;
      /** Digest of the exact captured bytes selected by this request. */
      readonly resolvedDigest: string;
      /** Ordered package-map keys or resolver selection markers. */
      readonly conditionPath: readonly string[];
      /** Deeply frozen conditions and package decision for this success. */
      readonly provenance: ModuleResolutionProvenanceV2;
      /** Resolved edges have no failure code. */
      readonly failureCode?: never;
    }
  | {
      /** The request ended in a structured refusal. */
      readonly outcome: "failed";
      /** Stable refusal class. */
      readonly failureCode: ModuleResolutionFailureCodeV2;
      /** Failed edges have no selected source. */
      readonly resolvedFilename?: never;
      /** Failed edges have no selected source digest. */
      readonly resolvedDigest?: never;
      /** Failed edges have no selected condition path. */
      readonly conditionPath?: never;
      /** Failed edges have no success provenance. */
      readonly provenance?: never;
    }
);

/** @internal Data for replay of one owner-verified Workerd emitter fork. */
export interface WorkerdEnrolledResolverInvocation {
  readonly version: 1;
  readonly operation: "forkEnrolledWorkerdSources";
  readonly checkedRoots: readonly { readonly filename: string; readonly digest: string }[];
  readonly sourceTable: readonly CapturedModuleSource[];
  readonly offered: {
    readonly sources: readonly { readonly filename: string; readonly sourceIndex: number }[];
    readonly generatedImports: readonly {
      readonly specifier: string;
      readonly filename: string;
      readonly sourceIndex: number;
    }[];
    readonly projectBodies: readonly {
      readonly id: string;
      readonly filename: string;
      readonly sourceIndex: number;
    }[];
  };
  readonly applied: { readonly sources: readonly []; readonly generatedImports: readonly [] };
  readonly parent: {
    readonly root: string;
    readonly mode: BrowserBuildMode;
    readonly conditions: readonly string[];
    readonly overrides: BrowserResolutionOverrides;
    readonly sources: readonly { readonly filename: string; readonly digest: string }[];
    readonly missingSources: readonly string[];
    readonly manifests: readonly { readonly filename: string; readonly digest: string }[];
    readonly generatedImports: readonly (readonly [string, string])[];
    readonly pathIdentities: readonly (readonly [string, string])[];
    readonly generatedAliasOrigins: readonly CapturedGeneratedAliasOrigin[];
    readonly requests: readonly (
      | {
          readonly edgeIndex: number;
          readonly kind: "resolved";
          readonly filename: string;
          readonly digest: string;
          readonly provenance: ModuleResolutionProvenance;
        }
      | {
          readonly edgeIndex: number;
          readonly kind: "failure";
          readonly from: string;
          readonly specifier: string;
          readonly code: ModuleResolutionFailureCode;
          readonly message: string;
        }
    )[];
    readonly edges: readonly ModuleResolutionEdge[];
  };
}

type WorkerdRequestResult =
  | Readonly<ModuleResolutionFailure>
  | Readonly<Omit<ResolvedModule, "source">>;

interface WorkerdConstructorInputs {
  readonly rootArgument: string;
  readonly root: string;
  readonly pathFlavor: "win32" | "posix";
  readonly mode: BrowserBuildMode;
  readonly conditionsArgument: readonly string[] | null;
  readonly conditions: readonly string[];
  readonly overrides: BrowserResolutionOverrides;
  readonly sources: readonly {
    readonly spelling: string;
    readonly filename: string;
    readonly digest: string;
  }[];
  readonly generatedImports: readonly (readonly [string, string])[];
}

/** @internal Independent observations from the live browser resolver before its enrolled fork. */
export interface WorkerdPreForkCheckpoint {
  readonly version: 1;
  readonly constructorInputs: WorkerdConstructorInputs;
  readonly checkedRoots: WorkerdEnrolledResolverInvocation["checkedRoots"];
  readonly sources: readonly CapturedModuleSource[];
  readonly manifests: readonly CapturedPackageManifest[];
  readonly missingSources: readonly string[];
  readonly manifestLookups: readonly {
    readonly key: string;
    readonly kind: ManifestLookup["kind"];
    readonly failure?: ModuleResolutionFailure;
  }[];
  readonly generatedImports: readonly (readonly [string, string])[];
  readonly pathIdentities: readonly (readonly [string, string])[];
  readonly generatedAliasOrigins: readonly CapturedGeneratedAliasOrigin[];
  readonly frameworkSelections: readonly {
    readonly alias: string;
    readonly selected: WorkerdRequestResult;
  }[];
  readonly requests: readonly {
    readonly importerKey: string;
    readonly specifier: string;
    readonly result: WorkerdRequestResult;
  }[];
  readonly edges: readonly ModuleResolutionEdge[];
}

function workerdStringPairs(
  rows: ReadonlyMap<string, string>,
): readonly (readonly [string, string])[] {
  return Object.freeze([...rows].map(([key, value]) => Object.freeze([key, value] as const)));
}

function checkpointResult(result: ModuleResolution): WorkerdRequestResult {
  if (result.kind === "failure") return Object.freeze({ ...result });
  return Object.freeze({
    kind: result.kind,
    filename: result.filename,
    digest: result.digest,
    provenance: copyModuleResolutionProvenanceV2(result.provenance),
  });
}

function matchesCheckpointResult(result: ModuleResolution, saved: WorkerdRequestResult): boolean {
  if (result.kind === "failure")
    return (
      saved.kind === "failure" &&
      result.code === saved.code &&
      result.from === saved.from &&
      result.specifier === saved.specifier &&
      result.message === saved.message
    );
  return (
    saved.kind === "resolved" &&
    result.filename === saved.filename &&
    result.digest === saved.digest &&
    sameModuleResolutionProvenanceV2(result.provenance, saved.provenance)
  );
}

const enrolledParentOwners = new WeakMap<
  ModuleResolver,
  {
    readonly parent: ModuleResolver;
    readonly invocation: Omit<WorkerdEnrolledResolverInvocation, "checkedRoots">;
  }
>();

/** Edge shape emitted by the current resolver graph. */
export type ModuleResolutionEdge = ModuleResolutionEdgeV2;

interface CapturedGeneratedAliasOriginFields {
  /** Captured issuer path that made the actual package request. */
  readonly issuerFilename: string;
  /** Full digest of the issuer bytes already captured by this resolver. */
  readonly issuerSourceDigest: string;
  /** Package request spelling used to select the generated alias target. */
  readonly requestSpecifier: string;
  /** Canonical package source selected for the generated alias. */
  readonly resolvedFilename: string;
  /** Full digest of the exact captured selected source bytes. */
  readonly resolvedDigest: string;
  /** Canonically sorted conditions used for the generated alias package selection. */
  readonly effectiveConditions: readonly string[];
  /** Actual ordered package-map path recorded for the generated alias selection. */
  readonly conditionPath: readonly string[];
  /** Package name captured from the selected manifest, when present. */
  readonly packageName?: string;
  /** Actual package subpath selected by the resolver. */
  readonly packageSubpath: string;
  /** Captured manifest that supplied the selected package decision. */
  readonly packageManifest: string;
  /** Full digest of the exact captured manifest bytes. */
  readonly packageManifestDigest: string;
}

/**
 * A resolver-owned package selection associated with one generated alias.
 * @internal This inventory is descriptive and cannot be supplied back as authority.
 */
export type CapturedGeneratedAliasOrigin = CapturedGeneratedAliasOriginFields & {
  /** Generated import name associated with the captured package selection. */
  readonly aliasSpecifier: string;
} & (
    | {
        /** The ordinary override-aware package request selected the alias target. */
        readonly selectionKind?: "package-request";
        readonly normalRequestEdge?: never;
      }
    | {
        /** Compiler-private package selection is separate from the ordinary request edge. */
        readonly selectionKind: "framework-package";
        /** Exact override-aware request edge observed for the real importer/specifier. */
        readonly normalRequestEdge: ModuleResolutionEdgeV2;
      }
  );

export interface SelectedStyleResolverSource {
  readonly filename: string;
  readonly source: string;
  readonly specifiers: readonly string[];
}

interface StyleResolverOccurrence {
  readonly specifier: string;
  readonly edge: ModuleResolutionEdge;
  readonly failureMessage: string | null;
  readonly target: CapturedModuleSource | null;
  readonly alias: {
    readonly spelling: string;
    readonly target: CapturedModuleSource;
    readonly origin: CapturedGeneratedAliasOrigin | null;
  } | null;
}

export interface SelectedStyleResolverFacts {
  readonly filename: string;
  readonly canonical: string;
  readonly digest: string;
  readonly occurrences: readonly StyleResolverOccurrence[];
}

// A framework origin has two real selections; only the override-aware request is cached by key.
const styleFrameworkSelections = new WeakMap<
  CapturedGeneratedAliasOrigin,
  {
    readonly normal: ModuleResolution;
    readonly selected: ModuleResolution;
  }
>();

function sameOrderedWorkerdMap<K, T>(
  map: ReadonlyMap<K, T>,
  rows: readonly (readonly [K, T])[],
): boolean {
  const entries = Map.prototype.entries.call(map) as IterableIterator<[K, T]>;
  for (const [key, value] of rows) {
    const next = entries.next();
    if (next.done || next.value[0] !== key || next.value[1] !== value) return false;
  }
  return entries.next().done === true;
}

function retainedWorkerdMap<T>(
  map: ReadonlyMap<string, T>,
  select: (resolver: ModuleResolver) => ReadonlyMap<string, T>,
): (resolver: ModuleResolver) => boolean {
  const rows = [...map];
  return (resolver) => sameOrderedWorkerdMap(select(resolver), rows);
}

const issuedWorkerdFrameworkSelections = new WeakMap<
  CapturedGeneratedAliasOrigin,
  {
    readonly normal: ModuleResolution;
    readonly selected: ModuleResolution;
  }
>();

type CapturedGeneratedAliasPackageSelection = CapturedGeneratedAliasOriginFields;

interface PackageManifest {
  readonly filename: string;
  readonly packageRoot: string;
  readonly source: string;
  readonly packageName?: string;
  readonly exportsPresent: boolean;
  readonly importsPresent: boolean;
  readonly exports?: unknown;
  readonly imports?: unknown;
  readonly module?: unknown;
}

interface TargetSelection {
  readonly kind: "target";
  readonly target: string;
  readonly conditionPath: readonly string[];
}

type TargetResult =
  | TargetSelection
  | { readonly kind: "no-match" }
  | { readonly kind: "blocked" }
  | { readonly kind: "invalid-package" }
  | { readonly kind: "invalid" };

type PackageImportTargetResult =
  | TargetSelection
  | { readonly kind: "no-match" }
  | { readonly kind: "blocked"; readonly conditionPath: readonly string[] }
  | { readonly kind: "unsupported"; readonly conditionPath: readonly string[] }
  | { readonly kind: "invalid-package"; readonly conditionPath: readonly string[] }
  | { readonly kind: "invalid-target"; readonly conditionPath: readonly string[] };

type BrowserModuleFile =
  | { readonly filename: string }
  | Pick<ModuleResolutionFailure, "code" | "message">;

type ManifestLookup =
  | { readonly kind: "missing" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "invalid"; readonly failure: ModuleResolutionFailure }
  | { readonly kind: "manifest"; readonly value: PackageManifest };

type ManifestCapture =
  | { readonly kind: "missing" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "captured"; readonly manifest: CapturedPackageManifestV2 };

const HOST_BUILTINS = new Set([
  "assert",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "fs",
  "http",
  "https",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "punycode",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "sys",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

const MODULE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs"] as const;

/** @internal Preserve the regular resolver's spelling for aliases and virtual paths. */
export function canonicalModuleFilename(absolute: string): string {
  if (process.platform === "win32" && /^[A-Za-z]:\\/u.test(absolute)) {
    try {
      // Avoid a component-by-component walk only for an already canonical local path.
      if (realpathSync.native(absolute) === absolute) return absolute;
    } catch (error) {
      // A dangling link also fails realpath. Only skip the second walk for an absent entry.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        try {
          if (lstatSync(absolute, { throwIfNoEntry: false }) === undefined) return absolute;
        } catch {
          // Keep the regular resolver's behavior for inaccessible paths.
        }
      }
    }
  }

  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

export let captureGeneratedDeclarationPaths: (session: CheckingSession) => void;

interface RetainedRuntimeCapabilityReads {
  capturedEntry(filename: string): CapturedModuleSource | undefined;
  current(): boolean;
}

/**
 * Resolve dependencies against one build-local capture set. Each observed path is immutable
 * after its first read; distinct dependency paths and manifests are discovered lazily.
 *
 * The active conditions are a set for package matching; package object order remains authoritative.
 * Returned source, manifest, request, and edge collections preserve those first observations and
 * never reread an already captured path.
 * Existing files use their physical paths, so linked packages share one module instance with
 * compiler-selected entries. Unsaved and generated modules retain their virtual paths.
 */
export class ModuleResolver {
  readonly #root: string;
  readonly #mode: BrowserBuildMode;
  readonly #constructorInputs: WorkerdConstructorInputs;
  readonly #snapshotIdentity = {};
  #generatedForkParent: object | undefined;
  #resumeChecking: ResumeCheckingBinding | undefined;
  readonly #conditions: ReadonlySet<string>;
  readonly #sources = new Map<string, CapturedModuleSource>();
  readonly #missingSources = new Set<string>();
  readonly #manifests = new Map<string, CapturedPackageManifest>();
  readonly #manifestLookups = new Map<string, ManifestLookup>();
  readonly #browserModuleFiles = new Map<PackageManifest, BrowserModuleFile>();
  readonly #bunPackageRoots = new Map<string, string>();
  readonly #bunPackages = new Map<string, BunCommonJsPackage>();
  readonly #bunCommonJs = new Map<string, BunCommonJsPackage>();
  readonly #bunEntries = new Map<string, BunEntrySelection>();
  #pendingBunManifests?: Map<string, { manifest: PackageManifest; allowed: readonly string[] }>;
  readonly #requests = new Map<string, ModuleResolution>();
  readonly #edges = new Map<string, ModuleResolutionEdge>();
  readonly #generatedAliasOrigins = new Map<string, CapturedGeneratedAliasOrigin>();
  readonly #pathIdentities = new Map<string, string>();
  readonly #declarationOwners = new Map<string, string>();

  readonly #overrides: BrowserResolutionOverrides;
  readonly #generatedImports: Map<string, string>;

  static {
    captureGeneratedDeclarationPaths = (session) => {
      const selected = takeCheckingDeclarations(session);

      if (!selected) return;

      const { resolver, root, page } = selected;

      if (pathKey(root) !== pathKey(resolver.#root))
        throw new TypeError("Checking declarations require the selected resolver root");

      const filenames = [
        ...(page !== undefined ? [join(root, "hesperia.d.ts")] : []),
        join(root, ".hesperia", "jsx.d.ts"),
      ];
      const pending = new Map<string, string>();
      const owners = new Map<string, string>();

      for (const filename of filenames) {
        const key = pathKey(filename);
        const canonical = resolver.#pathIdentities.get(key) ?? canonicalModuleFilename(filename);
        const target = pathKey(canonical);

        if (owners.has(target))
          throw new TypeError("Generated declarations share a canonical path");

        pending.set(key, canonical);
        owners.set(target, key);
      }

      for (const [key, canonical] of resolver.#pathIdentities) {
        const owner = owners.get(pathKey(canonical));

        if (owner !== undefined && owner !== key)
          throw new TypeError("A generated declaration aliases another captured path");
      }

      for (const [key, canonical] of pending) resolver.#pathIdentities.set(key, canonical);
      for (const [target, key] of owners) resolver.#declarationOwners.set(target, key);
    };
  }

  constructor(
    root: string,
    sources: ReadonlyMap<string, string>,
    mode: BrowserBuildMode,
    overrides: BrowserResolutionOverrides = {},
    generatedImports: ReadonlyMap<string, string> = new Map(),
    /** @internal Exact native policy conditions; omission retains browser resolution. */
    conditions?: readonly string[],
    /** @internal Originating checker for a Native resolver in this build. */
    checked?: ModuleResolver,
  ) {
    this.#root = resolve(root);
    this.#mode = mode;
    this.#overrides = Object.freeze({ ...overrides });
    this.#generatedImports = new Map(generatedImports);
    const conditionsArgument = conditions === undefined ? null : Object.freeze([...conditions]);
    this.#conditions = new Set(conditionsArgument ?? ["browser", "import", mode, "default"]);

    if (checked && this.#conditions.has("bun")) {
      if (
        checked.#root !== this.#root ||
        checked.#mode !== mode ||
        !sameStringArray(checked.activeConditions, this.activeConditions)
      )
        throw new TypeError("Bun resolver inputs differ from the originating checker");
      copyMap(checked.#bunEntries, this.#bunEntries);
      copyMap(checked.#bunPackages, this.#bunPackages);
    }

    const seeds: { spelling: string; filename: string; digest: string }[] = [];
    for (const [filename, source] of sources) {
      const captured = this.captureSource(resolve(this.#root, filename), source);
      seeds.push(
        Object.freeze({
          spelling: filename,
          filename: captured.filename,
          digest: source === captured.source ? captured.digest : digest(source),
        }),
      );
    }
    this.#constructorInputs = Object.freeze({
      rootArgument: root,
      root: this.#root,
      pathFlavor: sep === "/" ? "posix" : "win32",
      mode,
      conditionsArgument,
      conditions: Object.freeze([...this.#conditions].sort()),
      overrides: this.#overrides,
      sources: Object.freeze(seeds),
      generatedImports: workerdStringPairs(this.#generatedImports),
    });
  }

  /** Prepare the Bun server's bare-package selections before opening this checker. */
  async prepareBunPackageEntries(externalModules: readonly string[] = []): Promise<void> {
    if (
      !this.#conditions.has("bun") ||
      this.#conditions.has("browser") ||
      typeof Bun === "undefined"
    )
      return;

    // Discover prospective requests on a fork. Only a real lookup on this resolver
    // may add the corresponding paths, edges and source bytes to its snapshot.
    const probe = this.forkWithGeneratedSources(new Map(), new Map());
    const pending = new Map<string, { manifest: PackageManifest; allowed: readonly string[] }>();
    const external = new Set(externalModules);
    const seen = new Set<string>();
    const queue = [...this.#sources.values()];
    const prepared = new Map<string, BunEntrySelection>();
    const packages = new Map<
      string,
      { entry: ResolvedModule; manifest: CapturedPackageManifest }
    >();
    probe.#pendingBunManifests = pending;

    while (queue.length) {
      const requests = new Map<string, BunEntryRequest>();

      for (const { filename, source } of queue) {
        const id = pathKey(filename);

        if (seen.has(id)) continue;

        seen.add(id);
        for (const ref of moduleImportCoverage(filename, source, false, true).imports) {
          const specifier = ref.specifier;
          if (ref.typeOnly || external.has(specifier)) continue;

          const result = probe.resolve(filename, specifier);

          if (result.kind === "resolved") {
            const path = result.provenance.packageManifest;
            const manifest = path ? probe.#manifests.get(pathKey(path)) : undefined;
            if (
              manifest &&
              !packages.has(result.filename) &&
              commonJsEntry(result, specifier, manifest)
            )
              packages.set(result.filename, { entry: result, manifest });

            if (!seen.has(pathKey(result.filename))) queue.push(result);
            continue;
          }

          const key = bunRequestKey(filename, specifier);
          const candidate = pending.get(key);

          if (!candidate) continue;

          const { manifest, allowed } = candidate;
          const req: BunEntryRequest = requests.get(key) ?? {
            from: filename,
            source,
            specifier,
            manifest: manifest.filename,
            manifestSource: manifest.source,
            allowed,
            kinds: [],
          };

          req.kinds.push(ref.kind === "dynamic" ? "dynamic-import" : "import-statement");
          requests.set(key, req);
        }
      }

      queue.length = 0;
      const entries = await observeBunPackageEntries(requests);
      for (const [key, item] of entries) {
        const captured = probe.captureSourceFromDisk(item.filename);
        if (!captured || captured.source !== item.source || this.#requests.has(key)) continue;

        prepared.set(key, item);
        queue.push(captured);
      }
    }

    for (const { entry, manifest } of packages.values()) {
      const observed = await captureCommonJsPackage(entry, manifest);
      if (observed) this.#bunPackages.set(entry.filename, observed);
    }

    for (const [key, entry] of prepared)
      if (!this.#requests.has(key)) this.#bunEntries.set(key, entry);
  }

  /** Return the literal calls of a package reached by this resolver, in source order. */
  capturedPackageRequires(filename: string, source: string): readonly string[] | undefined {
    const file = this.#bunCommonJs.get(filename)?.files.get(filename);
    if (file?.source === source) return file.requests;

    // A package may contain an import-free UMD exporter or a local reference
    // to a Function prototype method. Neither introduces a dependency.
    if (
      this.#bunPackageRoots.has(filename) &&
      this.#sources.get(pathKey(filename))?.source === source &&
      closedPackageLeaf(filename, source)
    )
      return Object.freeze([]);
    return undefined;
  }

  /** @internal Observe the two real resolvers without resolving a request or discovering a path. */
  static retainStyleForkFacts(
    parent: ModuleResolver,
    child: ModuleResolver,
    inputs: readonly SelectedStyleResolverSource[],
  ) {
    if (
      parent === child ||
      child.#generatedForkParent !== parent.#snapshotIdentity ||
      child.#root !== parent.#root ||
      child.#mode !== parent.#mode ||
      !sameStringArray(child.activeConditions, parent.activeConditions)
    )
      return undefined;
    const checks: (() => boolean)[] = [];
    const cachedSource = (r: ModuleResolver, spelling: string) => {
      const lexical = pathKey(resolve(r.#root, spelling));
      const canonical = r.#pathIdentities.get(lexical);
      const row = canonical && r.#sources.get(pathKey(canonical));
      if (
        !row ||
        canonical !== row.filename ||
        !Object.isFrozen(row) ||
        digest(row.source) !== row.digest
      )
        throw new TypeError("Selected stylesheet path has no captured source");
      checks.push(
        () =>
          r.#pathIdentities.get(lexical) === canonical &&
          r.#sources.get(pathKey(row.filename)) === row,
      );
      return row;
    };
    const manifests = (r: ModuleResolver, filename: string | undefined) => {
      if (filename === undefined) return;
      const key = pathKey(filename);
      const manifest = r.#manifests.get(key);
      if (
        !manifest ||
        manifest.filename !== filename ||
        !Object.isFrozen(manifest) ||
        digest(manifest.source) !== manifest.digest
      )
        throw new TypeError("Uncaptured stylesheet selection manifest");
      checks.push(() => r.#manifests.get(key) === manifest);
    };
    const pair = (r: ModuleResolver, filename: string, specifier: string) => {
      const key = pathKey(filename) + "\0" + specifier;
      const result = r.#requests.get(key);
      const edge = r.#edges.get(key);
      if (
        !result ||
        !edge ||
        edge.from !== filename ||
        edge.specifier !== specifier ||
        !moduleResolutionMatchesEdge(result, edge)
      )
        throw new TypeError("Uncaptured stylesheet request");
      const saved = copyModuleResolutionEdgeV2(edge);
      const failureMessage = result.kind === "failure" ? result.message : null;
      const target = result.kind === "resolved" ? cachedSource(r, result.filename) : null;
      if (result.kind === "resolved") {
        if (!target || target.source !== result.source || target.digest !== result.digest)
          throw new TypeError("Unbound stylesheet request target");
        manifests(r, result.provenance.packageManifest);
      }
      checks.push(
        () =>
          r.#requests.get(key) === result &&
          r.#edges.get(key) === edge &&
          sameModuleResolutionEdgeV2(edge, saved) &&
          moduleResolutionMatchesEdge(result, saved) &&
          (result.kind === "failure"
            ? result.message === failureMessage
            : !!target && target.source === result.source),
      );
      return { edge: saved, target, failureMessage, result };
    };
    const selected = (
      r: ModuleResolver,
      filename: string,
      specifier: string,
    ): StyleResolverOccurrence => {
      const { edge, target, failureMessage } = pair(r, filename, specifier);
      const spelling = r.#generatedImports.get(specifier);
      const origin = r.#generatedAliasOrigins.get(specifier);
      checks.push(
        () =>
          r.#generatedImports.get(specifier) === spelling &&
          r.#generatedAliasOrigins.get(specifier) === origin,
      );
      if (spelling === undefined && origin) throw new TypeError("Missing stylesheet alias mapping");
      const aliasTarget = spelling === undefined ? undefined : cachedSource(r, spelling);
      if (aliasTarget && target && target !== aliasTarget)
        throw new TypeError("Stylesheet alias target differs");
      if (origin) {
        if (
          !aliasTarget ||
          origin.aliasSpecifier !== specifier ||
          origin.resolvedFilename !== aliasTarget.filename ||
          origin.resolvedDigest !== aliasTarget.digest
        )
          throw new TypeError("Stylesheet alias origin differs");
        const issuer = cachedSource(r, origin.issuerFilename);
        if (issuer.digest !== origin.issuerSourceDigest)
          throw new TypeError("Stylesheet alias issuer differs");
        manifests(r, origin.packageManifest);
        const normal = pair(r, issuer.filename, origin.requestSpecifier);
        if (origin.selectionKind === "framework-package") {
          const issued = styleFrameworkSelections.get(origin);
          if (
            !issued ||
            issued.normal !== normal.result ||
            issued.selected.kind !== "resolved" ||
            !sameModuleResolutionEdgeV2(normal.edge, origin.normalRequestEdge)
          )
            throw new TypeError("Missing issued framework stylesheet alias");
          // Revalidate the original no-override result against captured source and manifest bytes.
          // The ordinary alias verifier instead re-runs the package selection.
          const selectedResult = issued.selected;
          const provenance = copyModuleResolutionProvenanceV2(selectedResult.provenance);
          const valid = () =>
            sameModuleResolutionProvenanceV2(selectedResult.provenance, provenance) &&
            sameGeneratedAliasPackageSelection(
              origin,
              r.readCapturedPackageSelection(
                issuer.filename,
                origin.requestSpecifier,
                selectedResult,
              ),
            );
          if (!valid()) throw new TypeError("Stale framework stylesheet selection");
          checks.push(valid);
        } else {
          if (
            normal.result.kind !== "resolved" ||
            !sameGeneratedAliasPackageSelection(
              origin,
              r.readCapturedPackageSelection(
                issuer.filename,
                origin.requestSpecifier,
                normal.result,
                normal.edge,
              ),
            )
          )
            throw new TypeError("Stale stylesheet package selection");
        }
      }
      const alias =
        spelling === undefined || !aliasTarget
          ? null
          : Object.freeze({ spelling, target: aliasTarget, origin: origin ?? null });
      return Object.freeze({ specifier, edge, failureMessage, target, alias });
    };
    const rows: SelectedStyleResolverFacts[] = [];
    for (const input of inputs) {
      const source = cachedSource(parent, input.filename);
      if (source.source !== input.source || cachedSource(child, input.filename) !== source)
        return undefined;
      const occurrences: StyleResolverOccurrence[] = [];
      for (const specifier of input.specifiers) {
        const left = selected(parent, source.filename, specifier);
        const right = selected(child, source.filename, specifier);
        if (
          !sameModuleResolutionEdgeV2(left.edge, right.edge) ||
          left.target !== right.target ||
          left.failureMessage !== right.failureMessage ||
          left.alias?.spelling !== right.alias?.spelling ||
          left.alias?.target !== right.alias?.target ||
          left.alias?.origin !== right.alias?.origin
        )
          return undefined;
        occurrences.push(left);
      }
      rows.push(
        Object.freeze({
          filename: input.filename,
          canonical: source.filename,
          digest: source.digest,
          occurrences: Object.freeze(occurrences),
        }),
      );
    }
    return Object.freeze({
      rows: Object.freeze(rows),
      current: () =>
        child.#generatedForkParent === parent.#snapshotIdentity && checks.every((check) => check()),
    });
  }

  /** Build mode used by this snapshot. */
  get mode(): BrowserBuildMode {
    return this.#mode;
  }

  /** Canonically sorted active conditions for reproducibility records. */
  get activeConditions(): readonly string[] {
    return Object.freeze([...this.#conditions].sort());
  }

  /**
   * @internal Read a lexical-to-canonical path identity already captured by this resolver.
   * This lookup never reads the filesystem or adds a path identity.
   * @param filename A path spelling used to look up an existing normalized absolute lexical key.
   * @returns The stored normalized lexical key and canonical path, or undefined when uncaptured.
   */
  capturedPathIdentity(
    filename: string,
  ): { readonly lexicalPath: string; readonly canonicalPath: string } | undefined {
    const lexicalPath = resolve(this.#root, filename);
    const lexicalKey = pathKey(lexicalPath);
    const canonicalPath = this.#pathIdentities.get(lexicalKey);

    return canonicalPath === undefined
      ? undefined
      : Object.freeze({ lexicalPath: lexicalKey, canonicalPath });
  }

  /** @internal The same resolver or its immediate, compiler-created generated-source fork. */
  preservesGeneratedForkOf(origin: ModuleResolver): boolean {
    return this === origin || this.#generatedForkParent === origin.#snapshotIdentity;
  }

  /** @internal Called on the original resolver after the checked pair authenticates its owner. */
  static captureWorkerdPreFork(
    parent: ModuleResolver,
    roots: WorkerdPreForkCheckpoint["checkedRoots"],
  ) {
    const sourceRows = [...parent.#sources];
    const declarationOwners = [...parent.#declarationOwners];
    const manifestRows = [...parent.#manifests];
    const lookupRows = [...parent.#manifestLookups];
    const originRows = [...parent.#generatedAliasOrigins];
    const requestRows = [...parent.#requests];
    const edgeRows = [...parent.#edges];
    if (requestRows.length !== edgeRows.length) return undefined;

    const validCapture = ([key, row]: [string, CapturedModuleSource]) =>
      key === pathKey(row.filename) && row.digest === digest(row.source) && Object.isFrozen(row);
    if (!sourceRows.every(validCapture) || !manifestRows.every(validCapture)) return undefined;
    const manifestLookups = Object.freeze(
      lookupRows.map(([key, row]) => {
        const manifest = parent.#manifests.get(key);
        if (
          row.kind === "manifest" &&
          (!manifest ||
            row.value.source !== manifest.source ||
            row.value.filename !== manifest.filename)
        )
          throw new Error("Unbound pre-fork manifest");
        if (row.kind === "invalid" && !manifest)
          throw new Error("Missing pre-fork invalid manifest");
        return row.kind === "invalid"
          ? Object.freeze({ key, kind: row.kind, failure: Object.freeze({ ...row.failure }) })
          : Object.freeze({ key, kind: row.kind });
      }),
    );
    const requests = Object.freeze(
      requestRows.map(([key, result]) => {
        const boundary = key.indexOf("\0");
        const importerKey = key.slice(0, boundary);
        const specifier = key.slice(boundary + 1);
        const edge = parent.#edges.get(key);
        if (
          boundary < 0 ||
          !edge ||
          pathKey(edge.from) !== importerKey ||
          edge.specifier !== specifier ||
          !moduleResolutionMatchesEdge(result, edge)
        )
          throw new Error("Unbound pre-fork request");
        if (result.kind === "resolved") {
          const source = parent.#sources.get(pathKey(result.filename));
          if (
            !source ||
            source.filename !== result.filename ||
            source.source !== result.source ||
            source.digest !== result.digest
          )
            throw new Error("Unbound pre-fork request source");
        }
        return Object.freeze({ importerKey, specifier, result: checkpointResult(result) });
      }),
    );
    const edges = Object.freeze(edgeRows.map(([, edge]) => copyModuleResolutionEdgeV2(edge)));
    const frameworkSelections: {
      readonly alias: string;
      readonly selected: WorkerdRequestResult;
    }[] = [];
    const origins = Object.freeze(
      originRows.map(([alias, origin]) => {
        if (alias !== origin.aliasSpecifier) throw new Error("Unbound pre-fork alias");
        parent.assertGeneratedAliasOriginIntact(origin, true);
        const paths = {
          effectiveConditions: Object.freeze([...origin.effectiveConditions]),
          conditionPath: Object.freeze([...origin.conditionPath]),
        };
        if (origin.selectionKind !== "framework-package")
          return Object.freeze({ ...origin, ...paths });
        const witness = issuedWorkerdFrameworkSelections.get(origin);
        if (!witness) throw new Error("Unbound pre-fork framework selection");
        frameworkSelections.push(
          Object.freeze({ alias, selected: checkpointResult(witness.selected) }),
        );
        return Object.freeze({
          ...origin,
          ...paths,
          normalRequestEdge: copyModuleResolutionEdgeV2(origin.normalRequestEdge),
        });
      }),
    );
    const checkpoint: WorkerdPreForkCheckpoint = Object.freeze({
      version: 1,
      constructorInputs: parent.#constructorInputs,
      checkedRoots: roots,
      sources: Object.freeze(sourceRows.map(([, row]) => row)),
      manifests: Object.freeze(manifestRows.map(([, row]) => row)),
      missingSources: Object.freeze([...parent.#missingSources]),
      manifestLookups,
      generatedImports: workerdStringPairs(parent.#generatedImports),
      pathIdentities: workerdStringPairs(parent.#pathIdentities),
      generatedAliasOrigins: origins,
      frameworkSelections: Object.freeze(frameworkSelections),
      requests,
      edges,
    });
    const current = () =>
      sameOrderedWorkerdMap(parent.#requests, requestRows) &&
      sameOrderedWorkerdMap(parent.#edges, edgeRows) &&
      sameOrderedWorkerdMap(parent.#sources, sourceRows) &&
      sameOrderedWorkerdMap(parent.#manifests, manifestRows) &&
      sameOrderedWorkerdMap(parent.#manifestLookups, lookupRows) &&
      sameOrderedWorkerdMap(parent.#generatedAliasOrigins, originRows) &&
      sameOrderedWorkerdMap(parent.#generatedImports, checkpoint.generatedImports) &&
      sameOrderedWorkerdMap(parent.#pathIdentities, checkpoint.pathIdentities) &&
      sameOrderedWorkerdMap(parent.#declarationOwners, declarationOwners) &&
      sameStringArray([...parent.#missingSources], checkpoint.missingSources) &&
      requestRows.every(
        ([, result], i) =>
          matchesCheckpointResult(result, requests[i]!.result) &&
          (result.kind === "failure" ||
            parent.#sources.get(pathKey(result.filename))?.source === result.source),
      ) &&
      edgeRows.every(([, edge], i) => sameModuleResolutionEdgeV2(edge, edges[i]!)) &&
      originRows.every(([, origin], i) => sameGeneratedAliasOrigin(origin, origins[i]!)) &&
      frameworkSelections.every(({ alias, selected }) => {
        const origin = parent.#generatedAliasOrigins.get(alias);
        const witness = origin && issuedWorkerdFrameworkSelections.get(origin);
        return !!witness && matchesCheckpointResult(witness.selected, selected);
      }) &&
      lookupRows.every(([, row], i) => {
        const saved = manifestLookups[i]!;
        return (
          saved.kind === row.kind &&
          (row.kind !== "invalid" ||
            (saved.kind === "invalid" && matchesCheckpointResult(row.failure, saved.failure)))
        );
      });
    const owns = (
      child: ModuleResolver,
      invocation: Omit<WorkerdEnrolledResolverInvocation, "checkedRoots">,
    ) => {
      const issued = enrolledParentOwners.get(child);
      return issued?.parent === parent && issued.invocation === invocation;
    };
    const enroll = (...args: Parameters<ModuleResolver["forkEnrolledWorkerdSources"]>) =>
      enrollOriginalWorkerdSources.call(parent, ...args);
    return Object.freeze({ checkpoint, current, owns, enroll });
  }

  /** @internal Fork a verified emission overlay without resolving or enrolling any proposed row. */
  forkEnrolledWorkerdSources(
    sources: ReadonlyMap<string, string>,
    aliases: ReadonlyMap<string, string>,
    projectBodies: readonly {
      readonly id: string;
      readonly filename: string;
      readonly source: string;
    }[],
    scopeCurrent: () => boolean,
  ):
    | {
        readonly resolver: ModuleResolver;
        readonly current: () => boolean;
        readonly invocation: Omit<WorkerdEnrolledResolverInvocation, "checkedRoots">;
      }
    | undefined {
    const bodyRows = Array.from(
      Map.prototype.entries.call(sources) as IterableIterator<[string, string]>,
    );
    const aliasRows = Array.from(
      Map.prototype.entries.call(aliases) as IterableIterator<[string, string]>,
    );
    const bodies = projectBodies.map((body) => ({
      body,
      id: body.id,
      filename: body.filename,
      source: body.source,
    }));
    const captured = (filename: string): CapturedModuleSource | undefined => {
      const identity = this.capturedPathIdentity(filename);
      const row = identity && this.#sources.get(pathKey(identity.canonicalPath));
      return row &&
        identity &&
        pathKey(row.filename) === pathKey(identity.canonicalPath) &&
        row.digest === digest(row.source)
        ? row
        : undefined;
    };
    const checkOverlay = (): boolean => {
      if (!sameOrderedWorkerdMap(sources, bodyRows) || !sameOrderedWorkerdMap(aliases, aliasRows))
        return false;
      for (const [filename, source] of bodyRows) {
        const row = captured(filename);
        if (!row || row.source !== source) return false;
      }
      for (const [specifier, filename] of aliasRows) {
        if (this.#generatedImports.get(specifier) !== filename || !captured(filename)) return false;
      }
      if (projectBodies.length !== bodies.length) return false;
      for (const [index, row] of bodies.entries()) {
        const body = projectBodies[index];
        if (
          !body ||
          body !== row.body ||
          body.id !== row.id ||
          body.filename !== row.filename ||
          body.source !== row.source
        )
          return false;
        const filename = Map.prototype.get.call(aliases, body.id) as string | undefined;
        const bodySource = captured(body.filename);
        if (
          !filename ||
          !bodySource ||
          captured(filename) !== bodySource ||
          Map.prototype.get.call(sources, body.filename) !== body.source ||
          bodySource.source !== body.source
        )
          return false;
      }
      return true;
    };
    if (!checkOverlay()) return undefined;
    const requestRows = [...this.#requests];
    const edgeRows = [...this.#edges];
    const requestsIntact = (): boolean => {
      if (requestRows.length !== edgeRows.length) return false;
      for (const [key, edge] of edgeRows) {
        const issued = this.#requests.get(key);
        if (
          !issued ||
          key !== pathKey(edge.from) + "\0" + edge.specifier ||
          !moduleResolutionMatchesEdge(issued, edge)
        )
          return false;
        const target = Map.prototype.get.call(aliases, edge.specifier) as string | undefined;
        if (target !== undefined) {
          const row = captured(target);
          if (
            !row ||
            !captured(edge.from) ||
            issued.kind !== "resolved" ||
            issued.filename !== row.filename ||
            issued.source !== row.source ||
            issued.digest !== row.digest ||
            !sameStringArray(issued.provenance.conditions, this.activeConditions)
          )
            return false;
        }
      }
      for (const origin of this.#generatedAliasOrigins.values())
        this.assertGeneratedAliasOriginIntact(origin, true);
      return true;
    };
    if (!requestsIntact()) return undefined;

    const browserFiles = [...this.#browserModuleFiles];
    const originalTables = [
      retainedWorkerdMap(this.#sources, (r) => r.#sources),
      retainedWorkerdMap(this.#manifests, (r) => r.#manifests),
      retainedWorkerdMap(this.#manifestLookups, (r) => r.#manifestLookups),
      retainedWorkerdMap(this.#generatedImports, (r) => r.#generatedImports),
      retainedWorkerdMap(this.#generatedAliasOrigins, (r) => r.#generatedAliasOrigins),
      retainedWorkerdMap(this.#pathIdentities, (r) => r.#pathIdentities),
      retainedWorkerdMap(this.#declarationOwners, (r) => r.#declarationOwners),
    ];
    const missing = [...this.#missingSources];
    const tablesIntact = (r: ModuleResolver) =>
      originalTables.every((matches) => matches(r)) &&
      sameOrderedWorkerdMap(r.#browserModuleFiles, browserFiles) &&
      sameStringArray([...r.#missingSources], missing) &&
      sameOrderedWorkerdMap(r.#requests, requestRows) &&
      sameOrderedWorkerdMap(r.#edges, edgeRows);
    if (!scopeCurrent() || !tablesIntact(this) || !checkOverlay() || !requestsIntact())
      return undefined;

    const fork = new ModuleResolver(
      this.#root,
      new Map(),
      this.#mode,
      this.#overrides,
      this.#generatedImports,
      this.activeConditions,
    );
    copyMap(this.#sources, fork.#sources);
    copySet(this.#missingSources, fork.#missingSources);
    copyMap(this.#manifests, fork.#manifests);
    copyMap(this.#manifestLookups, fork.#manifestLookups);
    copyMap(this.#requests, fork.#requests);
    copyMap(this.#edges, fork.#edges);
    copyMap(this.#pathIdentities, fork.#pathIdentities);
    copyMap(this.#declarationOwners, fork.#declarationOwners);
    copyMap(this.#generatedAliasOrigins, fork.#generatedAliasOrigins);
    copyMap(this.#browserModuleFiles, fork.#browserModuleFiles);
    fork.#resumeChecking = this.#resumeChecking;
    fork.#generatedForkParent = this.#snapshotIdentity;
    const current = () =>
      checkOverlay() && tablesIntact(this) && tablesIntact(fork) && requestsIntact();
    if (!current()) return undefined;

    // Keep path spellings in the offered order, but retain each captured canonical source only once.
    const sourceTable: CapturedModuleSource[] = [];
    const indices = new Map<CapturedModuleSource, number>();
    const sourceIndex = (filename: string): number => {
      const row = captured(filename);
      if (!row) throw new Error("An enrolled Workerd input lost its captured source");
      const prior = indices.get(row);
      if (prior !== undefined) return prior;
      const index = sourceTable.length;
      sourceTable.push(
        Object.freeze({ filename: row.filename, source: row.source, digest: row.digest }),
      );
      indices.set(row, index);
      return index;
    };
    const offered = Object.freeze({
      sources: Object.freeze(
        bodyRows.map(([filename]) =>
          Object.freeze({ filename, sourceIndex: sourceIndex(filename) }),
        ),
      ),
      generatedImports: Object.freeze(
        aliasRows.map(([specifier, filename]) =>
          Object.freeze({ specifier, filename, sourceIndex: sourceIndex(filename) }),
        ),
      ),
      projectBodies: Object.freeze(
        bodies.map(({ id, filename }) =>
          Object.freeze({ id, filename, sourceIndex: sourceIndex(filename) }),
        ),
      ),
    });
    const edges = Object.freeze(edgeRows.map(([, edge]) => copyModuleResolutionEdgeV2(edge)));
    const edgeIndices = new Map(edgeRows.map(([key], i) => [key, i] as const));
    const requests = Object.freeze(
      requestRows.map(([key, result]) => {
        const edgeIndex = edgeIndices.get(key);
        if (edgeIndex === undefined)
          throw new Error("An enrolled Workerd request lost its original edge");
        return result.kind === "failure"
          ? Object.freeze({
              edgeIndex,
              kind: result.kind,
              from: result.from,
              specifier: result.specifier,
              code: result.code,
              message: result.message,
            })
          : Object.freeze({
              edgeIndex,
              kind: result.kind,
              filename: result.filename,
              digest: result.digest,
              provenance: copyModuleResolutionProvenanceV2(result.provenance),
            });
      }),
    );
    const origins = Object.freeze(
      [...this.#generatedAliasOrigins.values()].map((origin) => {
        const paths = {
          effectiveConditions: Object.freeze([...origin.effectiveConditions]),
          conditionPath: Object.freeze([...origin.conditionPath]),
        };
        return origin.selectionKind === "framework-package"
          ? Object.freeze({
              ...origin,
              ...paths,
              normalRequestEdge: copyModuleResolutionEdgeV2(origin.normalRequestEdge),
            })
          : Object.freeze({ ...origin, ...paths });
      }),
    );
    const invocation: Omit<WorkerdEnrolledResolverInvocation, "checkedRoots"> = Object.freeze({
      version: 1,
      operation: "forkEnrolledWorkerdSources",
      offered,
      sourceTable: Object.freeze(sourceTable),
      applied: Object.freeze({
        sources: Object.freeze([] as const),
        generatedImports: Object.freeze([] as const),
      }),
      parent: Object.freeze({
        root: this.#root,
        mode: this.#mode,
        conditions: this.activeConditions,
        sources: Object.freeze(
          [...this.#sources.values()].map(({ filename, digest }) =>
            Object.freeze({ filename, digest }),
          ),
        ),
        missingSources: Object.freeze([...this.#missingSources]),
        manifests: Object.freeze(
          [...this.#manifests.values()].map(({ filename, digest }) =>
            Object.freeze({ filename, digest }),
          ),
        ),
        overrides: this.#overrides,
        generatedImports: Object.freeze(
          [...this.#generatedImports].map(([a, b]) => Object.freeze([a, b] as const)),
        ),
        pathIdentities: Object.freeze(
          [...this.#pathIdentities].map(([a, b]) => Object.freeze([a, b] as const)),
        ),
        generatedAliasOrigins: origins,
        requests,
        edges,
      }),
    });
    const invocationCurrent = () =>
      current() &&
      edgeRows.every(([, edge], i) => sameModuleResolutionEdgeV2(edge, edges[i]!)) &&
      requestRows.every(([, result], i) => {
        const recorded = requests[i]!;
        return result.kind === "failure"
          ? recorded.kind === "failure" && result.message === recorded.message
          : recorded.kind === "resolved" &&
              result.filename === recorded.filename &&
              result.digest === recorded.digest &&
              sameModuleResolutionProvenanceV2(result.provenance, recorded.provenance);
      }) &&
      [...this.#generatedAliasOrigins.values()].every((origin, i) =>
        sameGeneratedAliasOrigin(origin, origins[i]!),
      );
    if (!invocationCurrent()) return undefined;
    enrolledParentOwners.set(fork, { parent: this, invocation });
    return Object.freeze({ resolver: fork, current: invocationCurrent, invocation });
  }

  /** @internal Exact alias and canonical-path tables of the selected Workerd emitter fork. */
  retainWorkerdGeneratedTables(origin: ModuleResolver): (() => boolean) | undefined {
    if (!this.preservesGeneratedForkOf(origin)) return undefined;
    const aliases = [...origin.#generatedImports];
    const paths = [...origin.#pathIdentities];
    const declarations = [...origin.#declarationOwners];
    const matches = (
      map: ReadonlyMap<string, string>,
      rows: readonly (readonly [string, string])[],
    ) => map.size === rows.length && rows.every(([key, value]) => map.get(key) === value);
    const current = () =>
      matches(this.#generatedImports, aliases) &&
      matches(origin.#generatedImports, aliases) &&
      matches(this.#pathIdentities, paths) &&
      matches(origin.#pathIdentities, paths) &&
      matches(this.#declarationOwners, declarations) &&
      matches(origin.#declarationOwners, declarations);
    return current() ? current : undefined;
  }

  /** @internal Read the exact edge of a previously resolved request without resolving it again. */
  capturedRequestEdge(from: string, specifier: string): ModuleResolutionEdge | undefined {
    const importer = this.capturedPathIdentity(from)?.canonicalPath;

    return importer === undefined
      ? undefined
      : this.#edges.get(pathKey(importer) + "\0" + specifier);
  }

  /** Exact browser import replacements captured by this resolver snapshot. */
  get resolutionOverrides(): BrowserResolutionOverrides {
    return this.#overrides;
  }

  /** Resolve a project override target once, without applying another override to that target. */
  resolveProjectTarget(target: string): ModuleResolution {
    const importer = target.startsWith(".")
      ? join(this.#root, "override.ts")
      : join(this.#root, ".hesperia", "override.ts");
    return this.resolveUncached(importer, target, false);
  }

  /** Resolve the public TypeScript declaration selected by a project package target. */
  resolveProjectTypesTarget(target: string): ModuleResolution {
    const runtime = this.resolveProjectTarget(target);

    if (runtime.kind === "failure") return runtime;

    return this.resolvePackageTypesTarget(runtime) ?? runtime;
  }

  /**
   * Resolve a package-origin generated alias through its actual captured package request.
   * @internal A copied origin is descriptive; the resolver verifies its own retained relation.
   * @param origin Captured package request already bound to this generated alias.
   * @returns Its selected package type source, or undefined when no exact type target is captured.
   * @throws Error if the resolver's retained alias or package request is inconsistent.
   */
  resolveGeneratedAliasTypesTarget(
    origin: CapturedGeneratedAliasOrigin,
  ): ResolvedModule | undefined {
    const capturedOrigin = this.#generatedAliasOrigins.get(origin.aliasSpecifier);

    if (!capturedOrigin || !sameGeneratedAliasOrigin(capturedOrigin, origin)) return undefined;

    this.assertGeneratedAliasOriginIntact(capturedOrigin);

    const runtime =
      capturedOrigin.selectionKind === "framework-package"
        ? this.resolveUncached(
            capturedOrigin.issuerFilename,
            capturedOrigin.requestSpecifier,
            false,
          )
        : this.resolve(capturedOrigin.issuerFilename, capturedOrigin.requestSpecifier);

    if (
      runtime.kind === "failure" ||
      runtime.filename !== capturedOrigin.resolvedFilename ||
      runtime.digest !== capturedOrigin.resolvedDigest ||
      !sameStringArray(runtime.provenance.conditions, capturedOrigin.effectiveConditions) ||
      !sameStringArray(runtime.provenance.conditionPath, capturedOrigin.conditionPath) ||
      runtime.provenance.packageName !== capturedOrigin.packageName ||
      runtime.provenance.packageSubpath !== capturedOrigin.packageSubpath ||
      runtime.provenance.packageManifest !== capturedOrigin.packageManifest
    )
      return undefined;

    const selected = this.resolvePackageTypesTarget(runtime, true);

    if (
      !selected ||
      selected.provenance.conditionPath[0] !== "types" ||
      !selected.provenance.conditionPath.slice(1).includes("types") ||
      !sameStringArray(selected.provenance.conditions, capturedOrigin.effectiveConditions) ||
      selected.provenance.packageName !== capturedOrigin.packageName ||
      selected.provenance.packageSubpath !== capturedOrigin.packageSubpath ||
      selected.provenance.packageManifest !== capturedOrigin.packageManifest
    )
      return undefined;

    return selected;
  }

  private resolvePackageTypesTarget(
    runtime: ResolvedModule,
    requireExportTypes = false,
  ): ResolvedModule | undefined {
    const manifestPath = runtime.provenance.packageManifest;

    if (!manifestPath) return undefined;

    const manifest = this.#manifests.get(pathKey(manifestPath));

    if (!manifest) return undefined;

    let value: { readonly exports?: unknown; readonly types?: unknown; readonly typings?: unknown };

    try {
      value = JSON.parse(manifest.source) as typeof value;
    } catch {
      return undefined;
    }

    const conditions = new Set(["types", ...this.#conditions]);
    const selected =
      value.exports === undefined
        ? undefined
        : selectExport(value.exports, runtime.provenance.packageSubpath ?? ".", conditions);
    const selectedTarget =
      selected?.kind === "target" && selected.conditionPath.includes("types")
        ? selected.target
        : undefined;

    if (requireExportTypes && selectedTarget === undefined) return undefined;

    const typeTarget =
      selectedTarget ??
      (typeof value.types === "string"
        ? value.types
        : typeof value.typings === "string"
          ? value.typings
          : undefined);

    if (!typeTarget) return undefined;

    const filename = validatePackageTarget(dirname(manifest.filename), typeTarget);

    if (!filename) return undefined;

    const source = this.captureSourceFromDisk(filename);

    if (!source) return undefined;

    return {
      kind: "resolved",
      filename: source.filename,
      source: source.source,
      digest: source.digest,
      provenance: {
        ...runtime.provenance,
        conditionPath: ["types", ...(selected?.kind === "target" ? selected.conditionPath : [])],
      },
    };
  }

  /** Captured module contents, including authored and lazily discovered dependencies. */
  get capturedSources(): readonly CapturedModuleSource[] {
    return Object.freeze([...this.#sources.values()]);
  }

  /** Captured package manifests, including their original bytes and content digests. */
  get capturedManifests(): readonly CapturedPackageManifest[] {
    return Object.freeze([...this.#manifests.values()]);
  }

  /** Dependency requests resolved or rejected by this snapshot. */
  get capturedEdges(): readonly ModuleResolutionEdge[] {
    return Object.freeze([...this.#edges.values()]);
  }

  /**
   * Resolver-owned package origins for generated aliases, copied as immutable records.
   * @internal These records describe resolver decisions and cannot be supplied back as authority.
   * This getter rechecks retained resolver data without discovering paths or rereading files.
   * @throws Error synchronously if a retained package request or alias cache is inconsistent.
   */
  get capturedGeneratedAliasOrigins(): readonly CapturedGeneratedAliasOrigin[] {
    for (const origin of this.#generatedAliasOrigins.values())
      this.assertGeneratedAliasOriginIntact(origin);

    return Object.freeze([...this.#generatedAliasOrigins.values()]);
  }

  /**
   * Bind a captured generated alias to an actual package request from an already captured issuer.
   * @internal This operation records resolver facts; it does not prove Program consumption.
   * @param issuerFilename Captured module used as the package-request issuer; the reader checks its
   * Program import separately.
   * @param requestSpecifier Package request resolved by this resolver.
   * @param aliasSpecifier Generated import name that may select the same captured source.
   * @throws Error when any issuer, package, alias, or cached edge fact is missing or inconsistent.
   */
  bindGeneratedAliasToPackageRequest(
    issuerFilename: string,
    requestSpecifier: string,
    aliasSpecifier: string,
  ): void {
    if (requestSpecifier.startsWith("#") || aliasSpecifier.startsWith("#"))
      throw new Error(
        "Generated aliases cannot originate from or replace package-private imports.",
      );

    if (!aliasSpecifier || aliasSpecifier === requestSpecifier)
      throw new Error("Generated alias must be a distinct, non-empty specifier.");

    const origin = this.createGeneratedAliasOrigin(
      issuerFilename,
      requestSpecifier,
      aliasSpecifier,
    );

    this.bindGeneratedAliasOrigin(origin);
  }

  /**
   * Bind a generated alias to a framework package selected at the actual issuer without overrides.
   * @internal The ordinary request edge is retained separately and remains override-aware.
   * @param issuerFilename Captured module that supplies the same-issuer package selection.
   * @param requestSpecifier Authored package request whose normal edge must remain unchanged.
   * @param aliasSpecifier Compiler-generated alias that selects the framework package target.
   * @param expected Role-specific framework package selection captured by the owning Tooling stage.
   * @throws Error when the actual request edge or same-issuer package selection is inconsistent.
   */
  bindGeneratedAliasToFrameworkPackageRequest(
    issuerFilename: string,
    requestSpecifier: string,
    aliasSpecifier: string,
    expected: {
      readonly packageName: string;
      readonly packageSubpath: string;
      readonly filename: string;
      readonly digest: string;
    },
  ): void {
    if (requestSpecifier.startsWith("#") || aliasSpecifier.startsWith("#"))
      throw new Error(
        "Generated aliases cannot originate from or replace package-private imports.",
      );

    if (!aliasSpecifier || aliasSpecifier === requestSpecifier)
      throw new Error("Generated alias must be a distinct, non-empty specifier.");

    const origin = this.createFrameworkGeneratedAliasOrigin(
      issuerFilename,
      requestSpecifier,
      aliasSpecifier,
      expected,
    );

    this.bindGeneratedAliasOrigin(origin);
  }

  private bindGeneratedAliasOrigin(origin: CapturedGeneratedAliasOrigin): void {
    const existingOrigin = this.#generatedAliasOrigins.get(origin.aliasSpecifier);

    if (existingOrigin) {
      this.assertGeneratedAliasOriginIntact(existingOrigin);

      if (sameGeneratedAliasOrigin(existingOrigin, origin)) return;

      throw new Error(`Generated alias origin conflicts for ${origin.aliasSpecifier}.`);
    }

    const aliasFilename = this.#generatedImports.get(origin.aliasSpecifier);

    if (aliasFilename !== undefined) {
      const aliasIdentity = this.capturedPathIdentity(aliasFilename);

      if (
        !aliasIdentity ||
        pathKey(aliasIdentity.canonicalPath) !== pathKey(origin.resolvedFilename)
      )
        throw new Error(
          `Generated alias ${origin.aliasSpecifier} does not select its captured package source.`,
        );
    }

    this.assertGeneratedAliasEdgesIntact(origin);

    this.#generatedImports.set(origin.aliasSpecifier, origin.resolvedFilename);

    this.#generatedAliasOrigins.set(origin.aliasSpecifier, origin);

    this.assertGeneratedAliasOriginIntact(origin);
  }

  /**
   * Create a resolver over this snapshot plus generated sources and virtual import identities.
   * Captured bytes, manifests, missing paths, and prior non-generated edges remain pinned; request
   * caches are copied so declared virtual IDs that were intentionally deferred can resolve now.
   */
  forkWithGeneratedSources(
    sources: ReadonlyMap<string, string>,
    generatedImports: ReadonlyMap<string, string>,
    resumeChecking?: {
      readonly expectation: ResumeCheckingExpectation;
      readonly role: "browser" | "native";
    },
  ): ModuleResolver {
    for (const origin of this.#generatedAliasOrigins.values()) {
      this.assertGeneratedAliasOriginIntact(origin);

      const requestCacheKey = `${pathKey(origin.issuerFilename)}\0${origin.requestSpecifier}`;

      if (
        [...generatedImports.keys()].some((specifier) => requestCacheKey.endsWith(`\0${specifier}`))
      )
        throw new Error(
          `Generated fork invalidates the package origin request for ${origin.aliasSpecifier}.`,
        );
    }

    for (const specifier of generatedImports.keys()) {
      if (
        specifier.startsWith("#") &&
        [...this.#edges.values()].some((edge) => edge.specifier === specifier)
      )
        throw new Error(
          `Generated fork conflicts with a captured private import request ${specifier}.`,
        );
    }

    const imports = new Map(this.#generatedImports);

    for (const [specifier, filename] of generatedImports) {
      const existing = imports.get(specifier);

      if (existing !== undefined && pathKey(existing) !== pathKey(filename))
        throw new Error(`Generated import identity conflicts for ${specifier}.`);

      imports.set(specifier, filename);
    }

    const fork = new ModuleResolver(
      this.#root,
      new Map(),
      this.#mode,
      this.#overrides,
      imports,
      this.activeConditions,
    );

    copyMap(this.#sources, fork.#sources);

    copySet(this.#missingSources, fork.#missingSources);

    copyMap(this.#manifests, fork.#manifests);

    copyMap(this.#manifestLookups, fork.#manifestLookups);

    copyMap(this.#browserModuleFiles, fork.#browserModuleFiles);

    const deferredSpecifiers = [...generatedImports.keys()].filter(
      (specifier) => !this.#generatedAliasOrigins.has(specifier),
    );

    const copyUnaffectedRequests = <T>(source: ReadonlyMap<string, T>, target: Map<string, T>) => {
      for (const [cacheKey, value] of source) {
        if (deferredSpecifiers.some((specifier) => cacheKey.endsWith(`\0${specifier}`))) continue;

        target.set(cacheKey, value);
      }
    };

    copyUnaffectedRequests(this.#bunEntries, fork.#bunEntries);
    copyMap(this.#bunPackages, fork.#bunPackages);
    copyMap(this.#bunPackageRoots, fork.#bunPackageRoots);
    copyMap(this.#bunCommonJs, fork.#bunCommonJs);

    copyUnaffectedRequests(this.#requests, fork.#requests);

    copyUnaffectedRequests(this.#edges, fork.#edges);

    copyMap(this.#pathIdentities, fork.#pathIdentities);
    copyMap(this.#declarationOwners, fork.#declarationOwners);

    copyMap(this.#generatedAliasOrigins, fork.#generatedAliasOrigins);

    fork.#resumeChecking = this.#resumeChecking;

    for (const [filename, source] of sources) {
      const canonical = fork.pathIdentity(resolve(fork.#root, filename));
      const existing = fork.#sources.get(pathKey(canonical));
      const owned = [...fork.#generatedAliasOrigins.values()].some(
        (origin) =>
          pathKey(origin.issuerFilename) === pathKey(canonical) ||
          pathKey(origin.resolvedFilename) === pathKey(canonical) ||
          (origin.selectionKind === "framework-package" &&
            origin.normalRequestEdge.outcome === "resolved" &&
            pathKey(origin.normalRequestEdge.resolvedFilename) === pathKey(canonical)),
      );
      const ownedManifest = [...fork.#generatedAliasOrigins.values()].some(
        (origin) =>
          pathKey(origin.packageManifest) === pathKey(canonical) ||
          (origin.selectionKind === "framework-package" &&
            origin.normalRequestEdge.outcome === "resolved" &&
            origin.normalRequestEdge.provenance.packageManifest !== undefined &&
            pathKey(origin.normalRequestEdge.provenance.packageManifest) === pathKey(canonical)),
      );
      const existingManifest = fork.#manifests.get(pathKey(canonical));

      if (owned && existing && existing.source !== source)
        throw new Error(`Generated fork changes bytes owned by alias origin ${filename}.`);

      if (ownedManifest && (!existingManifest || existingManifest.source !== source))
        throw new Error(`Generated fork changes manifest bytes owned by alias origin ${filename}.`);

      const capturedPackageImportBytes = existing?.source ?? existingManifest?.source;

      if (capturedPackageImportBytes !== source) {
        for (const edge of this.#edges.values()) {
          if (packageImportScopeOwnsPath(edge.packageImportScope, canonical))
            throw new Error(`Generated fork changes a captured package-import path ${filename}.`);
        }
      }

      fork.captureSource(canonical, source);
    }

    for (const origin of fork.#generatedAliasOrigins.values())
      fork.assertGeneratedAliasOriginIntact(origin);

    if (resumeChecking) fork.bindResumeChecking(resumeChecking.expectation, resumeChecking.role);

    fork.#generatedForkParent = this.#snapshotIdentity;
    return fork;
  }

  /** @internal Exact expectation retained by this generated-source fork. */
  get resumeCheckingExpectation(): ResumeCheckingExpectation | undefined {
    return this.#resumeChecking?.expectation;
  }

  /** @internal Checking-only declaration inputs; executable resolution remains unchanged. */
  get resumeCheckingDeclarations(): readonly {
    readonly filename: string;
    readonly source: string;
  }[] {
    if (!this.resumeCheckingIntact())
      throw new TypeError("Generated resume checking binding changed");
    return Object.freeze([...(this.#resumeChecking?.declarations.values() ?? [])]);
  }

  /** @internal Resolve a validated private alias to its checking-only declaration. */
  resumeCheckingTarget(specifier: string): string | undefined {
    const declaration = this.#resumeChecking?.declarations.get(specifier);

    if (!declaration) return undefined;
    if (!this.resumeCheckingIntact())
      throw new TypeError("Generated resume checking binding changed");

    return declaration.filename;
  }

  /** @internal The generated issuer must be one of the selected consumer's actual inputs. */
  resumeCheckingIssuer(specifier: string, filename: string): boolean {
    const binding = this.#resumeChecking;
    if (!binding?.declarations.has(specifier)) return false;
    const canonical = this.capturedPathIdentity(filename)?.canonicalPath;
    if (canonical === undefined) return false;
    return binding.expectation.generatedIssuers.some((issuer) => {
      const selected = this.capturedPathIdentity(issuer.filename)?.canonicalPath;
      return selected !== undefined && pathKey(selected) === pathKey(canonical);
    });
  }

  /** @internal Recheck the source, emitter, runtime selection, and generated issuer dependency. */
  resumeCheckingIntact(): boolean {
    return this.resumeCheckingFailure() === undefined;
  }

  private resumeCheckingFailure():
    | { readonly detail: string; readonly cause?: unknown }
    | undefined {
    const binding = this.#resumeChecking;
    if (!binding) return undefined;
    const expected = binding.expectation;
    const runtime = expected.runtimeAliasSelection;
    let observedRole: "browser" | "native" | undefined;
    const fail = (detail: string) => ({
      detail: observedRole === undefined ? detail : `role=${observedRole} ${detail}`,
    });

    if (expected.inputPreparation !== binding.inputPreparation)
      return fail("inputPreparation differs");
    if (expected.pair !== binding.pair) return fail("pair differs");
    if (expected.pair.server !== binding.server) return fail("server differs");
    if (expected.pair.resume !== binding.resume) return fail("resume differs");

    const expectedModuleCount = expected.modules.length;
    const capturedModuleCount = binding.modules.length;

    if (expectedModuleCount !== capturedModuleCount)
      return fail(
        `module count differs; expected=${expectedModuleCount} captured=${capturedModuleCount}`,
      );

    const expectedIssuerCount = expected.generatedIssuers.length;
    const capturedIssuerCount = binding.issuers.length;

    if (expectedIssuerCount !== capturedIssuerCount)
      return fail(
        `issuer count differs; expected=${expectedIssuerCount} captured=${capturedIssuerCount}`,
      );

    let difference: string | undefined;

    if (
      expected.modules.some((item, index) => {
        const saved = binding.modules[index];

        if (!saved) difference = `module[${index}] absent`;
        else if (item.specifier !== saved.specifier)
          difference = `module[${index}] specifier differs`;
        else if (item.filename !== saved.filename) difference = `module[${index}] filename differs`;
        else if (item.moduleId !== saved.moduleId) difference = `module[${index}] moduleId differs`;
        else if (item.result !== saved.result) difference = `module[${index}] result differs`;

        return difference !== undefined;
      })
    )
      return fail(difference!);

    if (
      expected.generatedIssuers.some((item, index) => {
        const saved = binding.issuers[index];

        if (!saved) difference = `issuer[${index}] absent`;
        else if (item.filename !== saved.filename) difference = `issuer[${index}] filename differs`;
        else if (item.source !== saved.source) difference = `issuer[${index}] source differs`;
        else if (item.kind !== saved.kind) difference = `issuer[${index}] kind differs`;

        return difference !== undefined;
      })
    )
      return fail(difference!);

    if (runtime.issuerFilename !== binding.runtime.issuerFilename)
      return fail("runtime issuer differs");
    if (runtime.aliasSpecifier !== binding.runtime.aliasSpecifier)
      return fail("runtime alias differs");
    if (runtime.browser.filename !== binding.runtime.browser.filename)
      return fail("browser runtime filename differs");
    if (runtime.browser.digest !== binding.runtime.browser.digest)
      return fail("browser runtime digest differs");
    if (runtime.native.filename !== binding.runtime.native.filename)
      return fail("native runtime filename differs");
    if (runtime.native.digest !== binding.runtime.native.digest)
      return fail("native runtime digest differs");

    observedRole = binding.role;
    const selected = runtime[observedRole];
    const alias = runtime.aliasSpecifier;
    const origin = this.#generatedAliasOrigins.get(alias);

    if (!origin) return fail(`runtime origin absent; alias=${JSON.stringify(alias)}`);

    const originIssuer = origin.issuerFilename;
    const originIssuerKey = pathKey(originIssuer);
    const expectedIssuer = runtime.issuerFilename;

    if (originIssuerKey !== pathKey(resolve(this.#root, expectedIssuer)))
      return fail(
        `runtime issuer mismatch; expected=${JSON.stringify(expectedIssuer)} captured=${JSON.stringify(originIssuer)}`,
      );

    const originTarget = origin.resolvedFilename;
    const originTargetKey = pathKey(originTarget);
    const expectedTarget = selected.filename;

    if (originTargetKey !== pathKey(resolve(this.#root, expectedTarget)))
      return fail(
        `runtime target mismatch; expected=${JSON.stringify(expectedTarget)} captured=${JSON.stringify(originTarget)}`,
      );

    const originDigest = origin.resolvedDigest;
    const expectedRuntimeDigest = selected.digest;

    if (originDigest !== expectedRuntimeDigest)
      return fail(
        `runtime digest mismatch; expected=${JSON.stringify(expectedRuntimeDigest)} captured=${JSON.stringify(originDigest)}`,
      );

    try {
      this.assertGeneratedAliasOriginIntact(origin);
    } catch (cause) {
      return { ...fail(`runtime origin invalid; alias=${JSON.stringify(alias)}`), cause };
    }

    for (const issuer of expected.generatedIssuers) {
      const issuerFilename = issuer.filename;
      const canonical = this.capturedPathIdentity(issuerFilename)?.canonicalPath;
      const source = canonical === undefined ? undefined : this.#sources.get(pathKey(canonical));

      if (!source)
        return fail(
          `issuer source absent; filename=${JSON.stringify(issuerFilename)} canonical=${JSON.stringify(canonical)}`,
        );
      if (source.source !== issuer.source)
        return fail(`issuer source differs; canonical=${JSON.stringify(canonical)}`);

      const capturedDigest = source.digest;
      const expectedDigest = digest(issuer.source);

      if (capturedDigest !== expectedDigest)
        return fail(
          `issuer digest differs; filename=${JSON.stringify(issuerFilename)} canonical=${JSON.stringify(canonical)} expected=${JSON.stringify(expectedDigest)} captured=${JSON.stringify(capturedDigest)}`,
        );
    }

    const checked = checkedResumeCheckingDeclarations(
      expected.pair.server,
      expected.pair.resume,
      expected.modules,
      runtime.aliasSpecifier,
    );
    if (!checked) return fail("discovery pair is not current");

    const pairModules = new Map(checked.pair.modules.map((item) => [item.filename, item]));

    for (const [index, module] of expected.modules.entries()) {
      const specifier = module.specifier;
      const declaration = binding.declarations.get(specifier);
      const filename = module.filename;
      const canonical = this.capturedPathIdentity(filename)?.canonicalPath;
      const source = canonical === undefined ? undefined : this.#sources.get(pathKey(canonical));
      const pairModule = pairModules.get(module.filename);

      if (!declaration)
        return fail(
          `declaration absent; specifier=${JSON.stringify(specifier)} filename=${JSON.stringify(filename)}`,
        );
      if (this.#generatedImports.get(module.specifier) === undefined)
        return fail(
          `generated target absent; specifier=${JSON.stringify(specifier)} filename=${JSON.stringify(filename)}`,
        );

      const generatedTarget = this.#generatedImports.get(module.specifier)!;
      const generatedTargetKey = pathKey(resolve(this.#root, generatedTarget));
      const expectedGeneratedTarget = module.filename;

      if (generatedTargetKey !== pathKey(resolve(this.#root, expectedGeneratedTarget)))
        return fail(
          `generated target differs; specifier=${JSON.stringify(specifier)} expected=${JSON.stringify(expectedGeneratedTarget)} captured=${JSON.stringify(generatedTarget)}`,
        );
      if (!source)
        return fail(
          `module source absent; filename=${JSON.stringify(filename)} canonical=${JSON.stringify(canonical)}`,
        );
      if (!pairModule) return fail(`pair module absent; filename=${JSON.stringify(filename)}`);

      const capturedDigest = source.digest;
      const pairDigest = pairModule.sourceDigest;

      if (capturedDigest !== pairDigest)
        return fail(
          `module digest differs from pair; filename=${JSON.stringify(filename)} canonical=${JSON.stringify(canonical)} captured=${JSON.stringify(capturedDigest)} pair=${JSON.stringify(pairDigest)}`,
        );

      const currentDigest = source.digest;
      const actualDigest = digest(source.source);

      if (currentDigest !== actualDigest)
        return fail(
          `module source digest differs; filename=${JSON.stringify(filename)} captured=${JSON.stringify(currentDigest)} actual=${JSON.stringify(actualDigest)}`,
        );
      if (expected.pair.resume.modules.get(module.filename) !== module.result)
        return fail(`resume result differs; filename=${JSON.stringify(filename)}`);

      if (checked.declarations[index] !== declaration.source)
        return fail(
          `declaration differs; specifier=${JSON.stringify(specifier)} filename=${JSON.stringify(filename)}`,
        );
    }

    const declarationCount = binding.declarations.size;
    const selectedModuleCount = expected.modules.length;

    if (declarationCount !== selectedModuleCount)
      return fail(
        `declaration count differs; expected=${selectedModuleCount} captured=${declarationCount}`,
      );
    return undefined;
  }

  private bindResumeChecking(
    expectation: ResumeCheckingExpectation,
    role: "browser" | "native",
  ): void {
    if (
      this.#resumeChecking &&
      (this.#resumeChecking.expectation !== expectation || this.#resumeChecking.role !== role)
    )
      throw new TypeError("Generated resume checking binding conflicts with its parent");
    const declarations = new Map<string, { readonly filename: string; readonly source: string }>();
    const checked = checkedResumeCheckingDeclarations(
      expectation.pair.server,
      expectation.pair.resume,
      expectation.modules,
      expectation.runtimeAliasSelection.aliasSpecifier,
    );

    for (const [index, module] of expectation.modules.entries()) {
      const source = checked?.declarations[index];
      if (!source || declarations.has(module.specifier))
        throw new TypeError("Invalid generated resume checking emission");
      declarations.set(
        module.specifier,
        Object.freeze({
          filename: join(this.#root, ".hesperia", "resume-checking", `${index}.d.ts`),
          source,
        }),
      );
    }
    this.#resumeChecking = {
      expectation,
      role,
      declarations,
      inputPreparation: expectation.inputPreparation,
      pair: expectation.pair,
      server: expectation.pair.server,
      resume: expectation.pair.resume,
      modules: expectation.modules.map((item) => ({ ...item })),
      issuers: expectation.generatedIssuers.map((item) => ({ ...item })),
      runtime: {
        ...expectation.runtimeAliasSelection,
        browser: { ...expectation.runtimeAliasSelection.browser },
        native: { ...expectation.runtimeAliasSelection.native },
      },
    };
    const failure = this.resumeCheckingFailure();

    if (failure)
      throw new TypeError(
        `Invalid generated resume checking binding: ${failure.detail}`,
        "cause" in failure ? { cause: failure.cause } : undefined,
      );
  }

  /**
   * @internal Retain the cached lookups of one synchronous Runtime capability walk.
   * @param resolver Browser resolver selected for the build.
   * @param walk Original analysis, called once with its resolve collaborator.
   * @returns Original result and, when all requests can be checked without resolving, a receipt.
   */
  static retainRuntimeCapabilityReads<T>(
    resolver: ModuleResolver,
    walk: (view: Pick<ModuleResolver, "resolve">) => T,
  ): { value: T; retained?: RetainedRuntimeCapabilityReads } {
    const genuine = () =>
      #root in resolver &&
      Object.getPrototypeOf(resolver) === ModuleResolver.prototype &&
      resolver.#conditions.has("browser") &&
      !resolver.#conditions.has("bun") &&
      runtimeResolverMethods.every(
        ([name, value]) =>
          value !== undefined &&
          !Object.hasOwn(resolver, name) &&
          Object.getOwnPropertyDescriptor(ModuleResolver.prototype, name)?.value === value,
      );

    if (!genuine()) return { value: walk(resolver) };

    const cached = (from: string, specifier: string) => {
      const lexical = resolve(resolver.#root, from);
      const generated = specifier.startsWith("#")
        ? undefined
        : resolver.#generatedImports.get(specifier);
      const importer = generated ? lexical : resolver.#pathIdentities.get(pathKey(lexical));

      if (importer === undefined) return undefined;

      const key = pathKey(importer) + "\0" + specifier;
      const result = resolver.#requests.get(key);
      const edge = resolver.#edges.get(key);

      if (!result || !edge || !Object.isFrozen(edge)) return undefined;

      if (
        generated &&
        (result.kind !== "resolved" ||
          pathKey(result.filename) !== pathKey(resolve(resolver.#root, generated)))
      )
        return undefined;

      const source =
        result.kind === "resolved" ? resolver.#sources.get(pathKey(result.filename)) : undefined;

      if (
        result.kind === "resolved" &&
        (!source ||
          source.filename !== result.filename ||
          source.source !== result.source ||
          source.digest !== result.digest)
      )
        return undefined;

      return { key, importer, generated, result, edge, source };
    };
    const reads = new Map<
      string,
      Map<
        string,
        NonNullable<ReturnType<typeof cached>> & {
          value: ModuleResolution;
        }
      >
    >();
    let count = 0;
    const remember = (from: string, specifier: string, result: ModuleResolution): boolean => {
      let requests = reads.get(from);

      if (!requests) {
        requests = new Map();
        reads.set(from, requests);
      }

      const prior = requests.get(specifier);

      if (prior) return prior.result === result && sameRuntimeResolution(prior.value, result);

      const observed = cached(from, specifier);

      if (++count > 4096 || !observed || observed.result !== result) return false;

      const copy =
        result.kind === "resolved"
          ? { ...result, provenance: copyModuleResolutionProvenanceV2(result.provenance) }
          : { ...result };

      requests.set(specifier, { ...observed, value: copy });

      return true;
    };
    let complete = true;
    const value = walk({
      resolve(from, specifier) {
        const result = resolver.resolve(from, specifier);

        if (complete) {
          try {
            complete = remember(from, specifier, result);
          } catch {
            complete = false;
          }
        }

        return result;
      },
    });

    if (!complete) return { value };

    return {
      value,
      retained: {
        capturedEntry(filename) {
          if (!genuine()) return undefined;

          const importer = resolver.#pathIdentities.get(pathKey(resolve(filename)));

          return importer === undefined ? undefined : resolver.#sources.get(pathKey(importer));
        },
        current() {
          if (!genuine()) return false;

          try {
            for (const [from, requests] of reads) {
              for (const [specifier, prior] of requests) {
                const found = cached(from, specifier);

                if (
                  !found ||
                  found.key !== prior.key ||
                  found.importer !== prior.importer ||
                  found.generated !== prior.generated ||
                  found.result !== prior.result ||
                  found.edge !== prior.edge ||
                  found.source !== prior.source ||
                  !sameRuntimeResolution(prior.value, found.result)
                )
                  return false;
              }
            }
          } catch {
            return false;
          }

          return true;
        },
      },
    };
  }

  /** Capture a compiler-selected module entry without inventing a project package override. */
  captureCompilerEntry(filename: string): CapturedModuleSource {
    const canonical = this.pathIdentity(filename);
    const key = pathKey(canonical);
    const existing = this.#sources.get(key);

    if (existing) return existing;

    if (!isSupportedModule(canonical))
      throw new Error(`Compiler entry is not a supported module: ${canonical}`);

    if (this.#missingSources.has(key))
      throw new Error(`Compiler entry could not be captured: ${canonical}`);

    let source: string;

    try {
      source = readFileSync(canonical, "utf8");
    } catch (error) {
      this.#missingSources.add(key);

      throw new Error(`Compiler entry could not be captured: ${canonical}`, { cause: error });
    }

    return this.captureSource(canonical, source);
  }

  /** Capture immutable in-memory compiler output under a generated module identity. */
  captureGeneratedSource(filename: string, source: string): CapturedModuleSource {
    const canonical = this.pathIdentity(resolve(this.#root, filename));

    if (!isSupportedModule(canonical))
      throw new Error(`Generated module is not a supported module: ${canonical}`);

    const existing = this.#sources.get(pathKey(canonical));

    if (
      (!existing || existing.source !== source) &&
      [...this.#edges.values()].some((edge) =>
        packageImportScopeOwnsPath(edge.packageImportScope, canonical),
      )
    )
      throw new Error(
        `Generated source conflicts with a captured package-import path: ${canonical}`,
      );

    if (existing && existing.source !== source)
      throw new Error(`Generated module identity changed after capture: ${canonical}`);

    return existing ?? this.captureSource(canonical, source);
  }

  /**
   * Resolve a generated import to one compiler-selected entry and record that exact edge.
   * Generated runtime imports do not have a project package spelling to resolve, so this seam
   * binds the same captured bytes used by the Bun plugin without exposing an author override.
   * Reusing a request with a different selected filename fails closed.
   */
  resolveCompilerEntry(from: string, specifier: string, filename: string): ModuleResolution {
    if (specifier.startsWith("#"))
      return this.refusePrivateGeneratedEntry(
        from,
        specifier,
        "compiler-entry-collision",
        "PACKAGE_IMPORT_UNSUPPORTED",
        `Compiler entry ${specifier} conflicts with package-import resolution.`,
      );

    const importer = this.pathIdentity(resolve(this.#root, from));
    const canonical = this.pathIdentity(filename);
    const cacheKey = `${pathKey(importer)}\0${specifier}`;
    const existing = this.#requests.get(cacheKey);

    if (existing) {
      if (existing.kind === "resolved" && pathKey(existing.filename) === pathKey(canonical))
        return existing;

      const conflict = failure(
        "MODULE_NOT_FOUND",
        importer,
        specifier,
        `Compiler-selected entry ${specifier} conflicts with the previously captured resolution.`,
      );
      return conflict;
    }

    let captured: CapturedModuleSource;

    try {
      captured = this.captureCompilerEntry(canonical);
    } catch (error) {
      const missing = failure(
        "MODULE_NOT_FOUND",
        importer,
        specifier,
        error instanceof Error
          ? error.message
          : `Compiler entry could not be captured: ${canonical}`,
      );

      this.#requests.set(cacheKey, missing);

      this.#edges.set(cacheKey, edge(importer, specifier, missing));

      return missing;
    }

    const selected: ResolvedModule = {
      kind: "resolved",
      filename: captured.filename,
      source: captured.source,
      digest: captured.digest,
      provenance: {
        conditions: this.activeConditions,
        conditionPath: ["compiler-entry", specifier],
      },
    };

    this.#requests.set(cacheKey, selected);

    this.#edges.set(cacheKey, edge(importer, specifier, selected));

    return selected;
  }

  /** Resolve one previously captured virtual module without consulting the filesystem. */
  resolveGeneratedEntry(from: string, specifier: string, filename: string): ModuleResolution {
    if (specifier.startsWith("#"))
      return this.refusePrivateGeneratedEntry(
        from,
        specifier,
        "generated-entry-collision",
        "PACKAGE_IMPORT_UNSUPPORTED",
        `Generated entry ${specifier} conflicts with package-import resolution.`,
      );

    const importer = resolve(this.#root, from);
    const canonical = resolve(this.#root, filename);
    const cacheKey = `${pathKey(importer)}\0${specifier}`;
    const existing = this.#requests.get(cacheKey);

    if (existing) {
      if (existing.kind === "resolved" && pathKey(existing.filename) === pathKey(canonical))
        return existing;

      return failure(
        "MODULE_NOT_FOUND",
        importer,
        specifier,
        `Generated entry ${specifier} conflicts with the previously captured resolution.`,
      );
    }

    const captured = this.#sources.get(pathKey(canonical));

    if (!captured) {
      const missing = failure(
        "MODULE_NOT_FOUND",
        importer,
        specifier,
        `Generated entry was not captured: ${canonical}`,
      );

      this.#requests.set(cacheKey, missing);

      this.#edges.set(cacheKey, edge(importer, specifier, missing));

      return missing;
    }

    const selected: ResolvedModule = {
      kind: "resolved",
      filename: captured.filename,
      source: captured.source,
      digest: captured.digest,
      provenance: {
        conditions: this.activeConditions,
        conditionPath: ["generated-entry", specifier],
      },
    };

    this.#requests.set(cacheKey, selected);

    this.#edges.set(cacheKey, edge(importer, specifier, selected));

    return selected;
  }

  /** Resolve and cache one import request from an authored or captured module. */
  resolve(from: string, specifier: string): ModuleResolution {
    if (specifier.startsWith("#")) {
      const requestedImporter = resolve(this.#root, from);
      const importer = this.pathIdentity(requestedImporter);
      const cacheKey = `${pathKey(importer)}\0${specifier}`;
      const existing = this.#requests.get(cacheKey);

      if (existing) return existing;

      if (this.#generatedImports.has(specifier))
        return this.refusePrivateGeneratedEntry(
          requestedImporter,
          specifier,
          "generated-entry-collision",
          "PACKAGE_IMPORT_UNSUPPORTED",
          `Generated import ${specifier} cannot replace a package-private import.`,
        );

      const override = Object.prototype.hasOwnProperty.call(this.#overrides, specifier)
        ? this.#overrides[specifier]
        : undefined;

      if (override !== undefined) {
        const selected = this.resolveOverride(importer, specifier, override);
        const scope = this.packageImportNotWalked(requestedImporter, importer, "explicit-override");

        this.#requests.set(cacheKey, selected);
        this.#edges.set(cacheKey, edge(importer, specifier, selected, scope));

        return selected;
      }

      if (!isValidPackageImportSpecifier(specifier))
        return this.refusePrivateImport(
          requestedImporter,
          importer,
          specifier,
          "invalid-specifier",
          "PACKAGE_IMPORT_UNSUPPORTED",
          `Package import ${specifier} is not a supported private key.`,
        );

      const issuer = this.#sources.get(pathKey(importer));

      if (!issuer || digest(issuer.source) !== issuer.digest)
        return this.refusePrivateImport(
          requestedImporter,
          importer,
          specifier,
          "uncaptured-issuer",
          "MODULE_NOT_FOUND",
          `Package import ${specifier} has no captured issuer source.`,
        );

      const resolved = this.resolvePackageImport(requestedImporter, importer, specifier);

      this.#requests.set(cacheKey, resolved.result);
      this.#edges.set(cacheKey, edge(importer, specifier, resolved.result, resolved.scope));

      return resolved.result;
    }

    const generated = this.#generatedImports.get(specifier);

    if (generated) return this.resolveGeneratedEntry(from, specifier, generated);

    const importer = this.pathIdentity(resolve(this.#root, from));
    const cacheKey = `${pathKey(importer)}\0${specifier}`;
    const existing = this.#requests.get(cacheKey);

    if (existing) return existing;

    let result = this.resolveUncached(importer, specifier);

    if (
      specifier.startsWith("hesperia:plugin/") &&
      result.kind === "failure" &&
      (result.code === "PACKAGE_NOT_FOUND" || result.code === "MODULE_NOT_FOUND")
    )
      result = {
        ...result,
        message: `${result.message} Plugin-provided module ${specifier} is unavailable. Configure the plugin that provides it in hesperia.config.ts. If it is already configured, verify the module ID and returned browser module.`,
      };

    this.#requests.set(cacheKey, result);

    this.#edges.set(cacheKey, edge(importer, specifier, result));

    return result;
  }

  private resolveUncached(from: string, specifier: string, applyOverride = true): ModuleResolution {
    if (specifier === "hesperia/env")
      return failure(
        "HOST_IMPORT",
        from,
        specifier,
        `Host capability import ${specifier} is not browser-eligible.`,
      );

    const override =
      applyOverride && Object.prototype.hasOwnProperty.call(this.#overrides, specifier)
        ? this.#overrides[specifier]
        : undefined;

    if (override !== undefined) return this.resolveOverride(from, specifier, override);

    if (isHostImport(specifier))
      return failure(
        "HOST_IMPORT",
        from,
        specifier,
        `Host capability import ${specifier} is not browser-eligible.`,
      );

    if (specifier.startsWith("#"))
      return failure(
        "PACKAGE_IMPORT_UNSUPPORTED",
        from,
        specifier,
        `Package import ${specifier} requires a declared package-import resolver.`,
      );

    if (specifier.startsWith(".")) return this.resolveRelative(from, specifier);

    return this.resolvePackage(from, specifier);
  }

  private packageImportNotWalked(
    requestedImporter: string,
    importer: string,
    reason: Extract<PackageImportScopeV2, { readonly kind: "not-walked" }>["reason"],
  ): PackageImportScopeV2 {
    return Object.freeze({
      kind: "not-walked",
      issuer: Object.freeze({ requested: requestedImporter, canonical: importer }),
      reason,
    });
  }

  private refusePrivateImport(
    requestedImporter: string,
    importer: string,
    specifier: string,
    reason: Extract<PackageImportScopeV2, { readonly kind: "not-walked" }>["reason"],
    code: ModuleResolutionFailureCodeV2,
    message: string,
  ): ModuleResolutionFailure {
    const result = failure(code, importer, specifier, message);
    const cacheKey = `${pathKey(importer)}\0${specifier}`;

    this.#requests.set(cacheKey, result);
    this.#edges.set(
      cacheKey,
      edge(
        importer,
        specifier,
        result,
        this.packageImportNotWalked(requestedImporter, importer, reason),
      ),
    );

    return result;
  }

  private refusePrivateGeneratedEntry(
    from: string,
    specifier: string,
    reason: "generated-entry-collision" | "compiler-entry-collision",
    code: ModuleResolutionFailureCodeV2,
    message: string,
  ): ModuleResolutionFailure {
    const requestedImporter = resolve(this.#root, from);
    const importer = this.pathIdentity(requestedImporter);
    const cacheKey = `${pathKey(importer)}\0${specifier}`;
    const result = failure(code, importer, specifier, message);

    if (!this.#requests.has(cacheKey)) {
      this.#requests.set(cacheKey, result);
      this.#edges.set(
        cacheKey,
        edge(
          importer,
          specifier,
          result,
          this.packageImportNotWalked(requestedImporter, importer, reason),
        ),
      );
    }

    return result;
  }

  private resolvePackageImport(
    requestedImporter: string,
    importer: string,
    specifier: string,
  ): { readonly result: ModuleResolution; readonly scope: PackageImportScopeV2 } {
    const issuer = Object.freeze({ requested: requestedImporter, canonical: importer });
    const absent: ResolutionPathV2[] = [];
    let directory = dirname(importer);

    while (true) {
      if (basename(directory) === "node_modules") {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal: Object.freeze({
            kind: "node_modules" as const,
            path: this.resolutionPath(directory, this.pathIdentity(directory)),
          }),
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure(
            "PACKAGE_NOT_FOUND",
            importer,
            specifier,
            `Package import ${specifier} has no package scope before the node_modules boundary.`,
          ),
          scope,
        };
      }

      const requestedManifest = resolve(join(directory, "package.json"));
      const canonicalManifest = this.pathIdentity(requestedManifest);
      const lookup = this.readManifest(directory);

      if (lookup.kind === "missing") {
        absent.push(this.resolutionPath(requestedManifest, canonicalManifest));
        const parent = dirname(directory);

        if (parent === directory) {
          const scope = Object.freeze({
            kind: "walked" as const,
            issuer,
            absent: Object.freeze(absent),
            terminal: Object.freeze({
              kind: "filesystem-root" as const,
              path: this.resolutionPath(directory, this.pathIdentity(directory)),
            }),
            selection: Object.freeze({ kind: "none" as const }),
          });

          return {
            result: failure(
              "PACKAGE_NOT_FOUND",
              importer,
              specifier,
              `Package import ${specifier} has no owning package manifest.`,
            ),
            scope,
          };
        }

        directory = parent;

        continue;
      }

      if (lookup.kind === "unavailable") {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal: Object.freeze({
            kind: "unavailable-manifest" as const,
            path: this.resolutionPath(requestedManifest, canonicalManifest),
          }),
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure(
            "INVALID_PACKAGE",
            importer,
            specifier,
            `Owning package manifest ${requestedManifest} could not be read.`,
          ),
          scope,
        };
      }

      const capturedManifest = this.#manifests.get(pathKey(canonicalManifest));

      if (!capturedManifest) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal: Object.freeze({
            kind: "unavailable-manifest" as const,
            path: this.resolutionPath(requestedManifest, canonicalManifest),
          }),
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure(
            "INVALID_PACKAGE",
            importer,
            specifier,
            `Owning package manifest ${requestedManifest} has no captured bytes.`,
          ),
          scope,
        };
      }

      const terminal = Object.freeze({
        kind: "manifest" as const,
        path: this.resolutionPath(requestedManifest, canonicalManifest),
        digest: capturedManifest.digest,
      });

      if (lookup.kind === "invalid") {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure("INVALID_PACKAGE", importer, specifier, lookup.failure.message),
          scope,
        };
      }

      const manifest = lookup.value;
      const importsScopeRoot = dirname(requestedManifest);

      if (!manifest.importsPresent) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure(
            "IMPORTS_NO_MATCH",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} has no imports map for ${specifier}.`,
          ),
          scope,
        };
      }

      if (
        !manifest.imports ||
        typeof manifest.imports !== "object" ||
        Array.isArray(manifest.imports)
      ) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({ kind: "none" as const }),
        });

        return {
          result: failure(
            "PACKAGE_IMPORT_UNSUPPORTED",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} has an unsupported imports map.`,
          ),
          scope,
        };
      }

      const imports = manifest.imports as Record<string, unknown>;

      if (!Object.prototype.hasOwnProperty.call(imports, specifier)) {
        const hasUnsupportedPattern = Object.keys(imports).some((key) =>
          packageImportPatternCouldMatch(key, specifier),
        );
        const code = hasUnsupportedPattern ? "PACKAGE_IMPORT_UNSUPPORTED" : "IMPORTS_NO_MATCH";
        const message = hasUnsupportedPattern
          ? `Owning package ${manifest.packageName ?? manifest.packageRoot} uses unsupported imports patterns.`
          : `Owning package ${manifest.packageName ?? manifest.packageRoot} has no imports entry for ${specifier}.`;
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({ kind: "none" as const }),
        });

        return { result: failure(code, importer, specifier, message), scope };
      }

      const runtimeConditions = new Set(
        this.activeConditions.filter(
          (condition) =>
            condition !== "types" &&
            !condition.startsWith("types@") &&
            !condition.startsWith("types:"),
        ),
      );
      const selected = selectPackageImportTarget(imports[specifier], runtimeConditions, [
        specifier,
      ]);

      if (selected.kind === "no-match") {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "key" as const,
            key: specifier,
            conditionPath: Object.freeze([specifier]),
          }),
        });

        return {
          result: failure(
            "IMPORTS_NO_MATCH",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} has no active imports condition for ${specifier}.`,
          ),
          scope,
        };
      }

      if (selected.kind === "blocked") {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "key" as const,
            key: specifier,
            conditionPath: Object.freeze([...selected.conditionPath]),
          }),
        });

        return {
          result: failure(
            "IMPORTS_BLOCKED",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} blocks imports key ${specifier}.`,
          ),
          scope,
        };
      }

      if (
        selected.kind === "unsupported" ||
        selected.kind === "invalid-package" ||
        selected.kind === "invalid-target"
      ) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "key" as const,
            key: specifier,
            conditionPath: Object.freeze([...selected.conditionPath]),
          }),
        });

        return {
          result: failure(
            selected.kind === "unsupported"
              ? "PACKAGE_IMPORT_UNSUPPORTED"
              : selected.kind === "invalid-package"
                ? "INVALID_PACKAGE"
                : "INVALID_PACKAGE_TARGET",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} has an unsupported imports value for ${specifier}.`,
          ),
          scope,
        };
      }

      const validatedTargetPath =
        selected.target.startsWith("./") &&
        !selected.target.includes("*") &&
        !/[?#]/u.test(selected.target)
          ? validatePackageTarget(importsScopeRoot, selected.target)
          : undefined;
      const targetPathWithoutIdentity =
        validatedTargetPath !== undefined && isRuntimePackageImportTarget(validatedTargetPath)
          ? validatedTargetPath
          : undefined;

      if (!targetPathWithoutIdentity) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "target" as const,
            key: specifier,
            conditionPath: Object.freeze([...selected.conditionPath]),
            targetPath: null,
          }),
        });
        const unsupported = !selected.target.startsWith("./") || selected.target.includes("*");

        return {
          result: failure(
            unsupported ? "PACKAGE_IMPORT_UNSUPPORTED" : "INVALID_PACKAGE_TARGET",
            importer,
            specifier,
            `Owning package ${manifest.packageName ?? manifest.packageRoot} has an unsupported or invalid runtime target for ${specifier}.`,
          ),
          scope,
        };
      }

      const canonicalTarget = this.pathIdentity(targetPathWithoutIdentity);
      const targetPath = this.resolutionPath(targetPathWithoutIdentity, canonicalTarget);
      const canonicalPackageRoot = this.pathIdentity(importsScopeRoot);
      const displacement = relative(canonicalPackageRoot, canonicalTarget);

      if (!displacement || isAbsolute(displacement) || displacement.startsWith("..")) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "target" as const,
            key: specifier,
            conditionPath: Object.freeze([...selected.conditionPath]),
            targetPath,
          }),
        });

        return {
          result: failure(
            "INVALID_PACKAGE_TARGET",
            importer,
            specifier,
            `Selected imports target ${selected.target} escapes its owning package.`,
          ),
          scope,
        };
      }

      if (!isRuntimePackageImportTarget(canonicalTarget)) {
        const scope = Object.freeze({
          kind: "walked" as const,
          issuer,
          absent: Object.freeze(absent),
          terminal,
          selection: Object.freeze({
            kind: "target" as const,
            key: specifier,
            conditionPath: Object.freeze([...selected.conditionPath]),
            targetPath,
          }),
        });

        return {
          result: failure(
            "INVALID_PACKAGE_TARGET",
            importer,
            specifier,
            `Selected imports target ${selected.target} is not a runtime JavaScript module.`,
          ),
          scope,
        };
      }

      const captured = this.captureSourceFromDisk(targetPathWithoutIdentity);
      const scope = Object.freeze({
        kind: "walked" as const,
        issuer,
        absent: Object.freeze(absent),
        terminal,
        selection: Object.freeze({
          kind: "target" as const,
          key: specifier,
          conditionPath: Object.freeze([...selected.conditionPath]),
          targetPath,
        }),
      });

      if (!captured)
        return {
          result: failure(
            "MODULE_NOT_FOUND",
            importer,
            specifier,
            `Selected imports target ${selected.target} could not be captured.`,
          ),
          scope,
        };

      return {
        result: {
          kind: "resolved",
          filename: captured.filename,
          source: captured.source,
          digest: captured.digest,
          provenance: {
            conditions: this.activeConditions,
            conditionPath: selected.conditionPath,
            ...(manifest.packageName === undefined ? {} : { packageName: manifest.packageName }),
            packageImport: specifier,
            packageManifest: manifest.filename,
          },
        },
        scope,
      };
    }
  }

  private resolutionPath(requested: string, canonical: string): ResolutionPathV2 {
    return Object.freeze({ requested, canonical });
  }

  private resolveOverride(from: string, specifier: string, target: string): ModuleResolution {
    const selected = this.resolveProjectTarget(target);

    if (selected.kind === "failure")
      return failure(
        selected.code,
        from,
        specifier,
        `Browser resolution override for ${specifier} could not resolve ${target}: ${selected.message}`,
      );

    const resolved: ResolvedModule = {
      kind: "resolved",
      filename: selected.filename,
      source: selected.source,
      digest: selected.digest,
      provenance: {
        ...selected.provenance,
        conditionPath: ["override", specifier, target, ...selected.provenance.conditionPath],
      },
    };
    return resolved;
  }

  private resolveRelative(from: string, specifier: string): ModuleResolution {
    const pkg = this.#bunCommonJs.get(from);
    if (pkg) {
      const file = pkg.files.get(from)!;
      const selected = pkg.files.get(file.targets.get(specifier) ?? "");
      const captured = selected && this.captureSourceFromDisk(selected.filename);
      if (
        !selected ||
        !captured ||
        captured.filename !== selected.filename ||
        captured.source !== selected.source ||
        this.#sources.get(pathKey(from))?.source !== file.source
      )
        return failure(
          "INVALID_PACKAGE_TARGET",
          from,
          specifier,
          "The relative CommonJS request differs from its Bun package input.",
        );
      this.#bunCommonJs.set(selected.filename, pkg);
      const count = file.requests.filter((request) => request === specifier).length;
      return {
        kind: "resolved",
        filename: captured.filename,
        source: captured.source,
        digest: captured.digest,
        provenance: {
          conditions: this.activeConditions,
          conditionPath: ["bun-require", String(count)],
        },
      };
    }

    const base = resolve(dirname(from), specifier);
    const candidates = extname(base)
      ? [base]
      : [
          base,
          ...MODULE_EXTENSIONS.map((suffix) => `${base}${suffix}`),
          ...MODULE_EXTENSIONS.map((suffix) => `${join(base, "index")}${suffix}`),
        ];

    for (const candidate of candidates) {
      const source = this.captureSourceFromDisk(candidate);

      if (source) {
        const root = this.#bunPackageRoots.get(from);
        if (root && source.filename === candidate) {
          const path = relative(root, source.filename);
          if (
            path &&
            !isAbsolute(path) &&
            !path.split(/[\\/]/u).some((segment) => segment === ".." || segment === "node_modules")
          )
            this.#bunPackageRoots.set(source.filename, root);
        }
        return {
          kind: "resolved",
          filename: source.filename,
          source: source.source,
          digest: source.digest,
          provenance: {
            conditions: this.activeConditions,
            conditionPath: [],
          },
        };
      }
    }

    return failure(
      "MODULE_NOT_FOUND",
      from,
      specifier,
      `Cannot resolve relative module ${specifier} from ${from}.`,
    );
  }

  private resolvePackage(from: string, specifier: string): ModuleResolution {
    const parsed = parsePackageSpecifier(specifier);

    if (!parsed)
      return failure(
        "PACKAGE_NOT_FOUND",
        from,
        specifier,
        `Invalid package specifier ${specifier}.`,
      );

    const scope = this.findPackageScope(from);

    if (scope.kind === "invalid") return scope.failure;

    if (
      scope.kind === "manifest" &&
      scope.value.packageName === parsed.packageName &&
      scope.value.exports !== undefined
    )
      return this.resolvePackageRoot(scope.value, parsed.subpath, from, specifier);

    let directory = dirname(from);

    while (true) {
      const packageRoot = join(directory, "node_modules", parsed.packageName);
      const manifest = this.readManifest(packageRoot);

      if (manifest.kind === "invalid") return manifest.failure;

      if (manifest.kind === "manifest")
        return this.resolvePackageRoot(manifest.value, parsed.subpath, from, specifier);

      const parent = dirname(directory);

      if (parent === directory) break;

      directory = parent;
    }

    return failure(
      "PACKAGE_NOT_FOUND",
      from,
      specifier,
      `Cannot resolve package ${parsed.packageName} from ${from}.`,
    );
  }

  private resolvePackageRoot(
    manifest: PackageManifest,
    subpath: string,
    from: string,
    specifier: string,
  ): ModuleResolution {
    if (
      !manifest.exportsPresent &&
      subpath === "." &&
      manifest.packageName === specifier &&
      !specifier.endsWith("/") &&
      this.#conditions.has("bun") &&
      !this.#conditions.has("browser") &&
      !this.#generatedImports.has(specifier) &&
      !Object.hasOwn(this.#overrides, specifier)
    ) {
      const key = bunRequestKey(from, specifier);
      const entry = this.#bunEntries.get(key);

      if (
        entry &&
        entry.from === from &&
        entry.issuerSource === this.#sources.get(pathKey(from))?.source &&
        entry.manifest === manifest.filename &&
        entry.manifestSource === manifest.source
      ) {
        const selected = this.captureSourceFromDisk(entry.filename);

        if (selected && selected.filename === entry.filename && selected.source === entry.source) {
          if (
            manifest.filename
              .replaceAll("\\", "/")
              .endsWith("/node_modules/" + specifier + "/package.json")
          )
            this.#bunPackageRoots.set(selected.filename, manifest.packageRoot);
          return {
            kind: "resolved",
            filename: selected.filename,
            source: selected.source,
            digest: selected.digest,
            provenance: {
              conditions: this.activeConditions,
              conditionPath: entry.conditionPath,
              packageName: specifier,
              packageSubpath: ".",
              packageManifest: manifest.filename,
            },
          };
        }
      }

      if (this.#pendingBunManifests && this.#sources.has(pathKey(from)) && existsSync(from)) {
        const allowed = declaredBunFiles(manifest);

        if (allowed.length) this.#pendingBunManifests.set(key, { manifest, allowed });
      }
    }

    const moduleEntry =
      !manifest.exportsPresent &&
      subpath === "." &&
      !specifier.endsWith("/") &&
      this.#conditions.has("browser") &&
      typeof manifest.module === "string"
        ? manifest.module
        : undefined;

    if (manifest.exports === undefined && moduleEntry === undefined)
      return failure(
        "EXPORTS_NO_MATCH",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} has no exports entry for ${subpath}.`,
      );

    const selected =
      moduleEntry === undefined
        ? selectExport(manifest.exports, subpath, this.#conditions)
        : selectBrowserModuleEntry(moduleEntry);

    if (selected.kind === "blocked")
      return failure(
        "EXPORTS_BLOCKED",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} blocks export ${subpath}.`,
      );

    if (selected.kind === "no-match")
      return failure(
        "EXPORTS_NO_MATCH",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} has no matching export for ${subpath}.`,
      );

    if (selected.kind === "invalid-package")
      return failure(
        "INVALID_PACKAGE",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} has invalid exports configuration.`,
      );

    if (selected.kind === "invalid")
      return failure(
        "INVALID_PACKAGE_TARGET",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} has an invalid export target for ${subpath}.`,
      );

    let target = validatePackageTarget(manifest.packageRoot, selected.target);

    if (!target)
      return failure(
        "INVALID_PACKAGE_TARGET",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} has an escaping export target for ${subpath}.`,
      );

    if (moduleEntry !== undefined) {
      let file = this.#browserModuleFiles.get(manifest);

      if (!file) {
        file = browserModuleFile(manifest.packageRoot, target);

        this.#browserModuleFiles.set(manifest, file);
      }

      if ("code" in file) return failure(file.code, from, specifier, file.message);

      target = file.filename;
    }

    const source = this.captureSourceFromDisk(target);

    if (!source)
      return failure(
        "MODULE_NOT_FOUND",
        from,
        specifier,
        `Package ${manifest.packageName ?? manifest.packageRoot} export ${subpath} resolves to a missing module.`,
      );

    if (
      this.#conditions.has("bun") &&
      !this.#conditions.has("browser") &&
      manifest.exportsPresent &&
      manifest.packageName === specifier &&
      subpath === "." &&
      source.filename === target &&
      manifest.filename
        .replaceAll("\\", "/")
        .endsWith("/node_modules/" + specifier + "/package.json")
    )
      this.#bunPackageRoots.set(source.filename, manifest.packageRoot);
    const pkg = this.#bunPackages.get(source.filename);
    if (
      pkg &&
      pkg.entry === target &&
      pkg.manifest === manifest.filename &&
      pkg.manifestSource === manifest.source &&
      subpath === "." &&
      specifier === manifest.packageName &&
      selected.conditionPath.join("/") === "./node" &&
      pkg.files.get(source.filename)?.source === source.source
    )
      this.#bunCommonJs.set(source.filename, pkg);

    return {
      kind: "resolved",
      filename: source.filename,
      source: source.source,
      digest: source.digest,
      provenance: {
        conditions: this.activeConditions,
        conditionPath: selected.conditionPath,
        packageName: manifest.packageName,
        packageSubpath: subpath,
        packageManifest: manifest.filename,
      },
    };
  }

  private findPackageScope(filename: string): ManifestLookup {
    let directory = dirname(filename);

    while (true) {
      if (basename(directory) === "node_modules") return { kind: "missing" };

      const manifest = this.readManifest(directory);

      if (manifest.kind !== "missing" && manifest.kind !== "unavailable") return manifest;

      const parent = dirname(directory);

      if (parent === directory) return { kind: "missing" };

      directory = parent;
    }
  }

  private readManifest(packageRoot: string): ManifestLookup {
    const manifestPath = this.pathIdentity(join(packageRoot, "package.json"));
    const manifestKey = pathKey(manifestPath);
    const existing = this.#manifestLookups.get(manifestKey);

    if (existing) return existing;

    const capture = this.captureManifestFromDisk(manifestPath);

    if (capture.kind === "missing") {
      const missing = { kind: "missing" } as const;

      this.#manifestLookups.set(manifestKey, missing);

      return missing;
    }

    if (capture.kind === "unavailable") {
      const unavailable = { kind: "unavailable" } as const;

      this.#manifestLookups.set(manifestKey, unavailable);

      return unavailable;
    }

    const captured = capture.manifest;

    let value: unknown;

    try {
      value = JSON.parse(captured.source);
    } catch {
      const invalid = {
        kind: "invalid",
        failure: failure(
          "INVALID_PACKAGE",
          this.#root,
          captured.filename,
          `Package manifest ${captured.filename} is not valid JSON.`,
        ),
      } as const;

      this.#manifestLookups.set(manifestKey, invalid);

      return invalid;
    }

    if (!value || typeof value !== "object" || Array.isArray(value)) {
      const invalid = {
        kind: "invalid",
        failure: failure(
          "INVALID_PACKAGE",
          this.#root,
          captured.filename,
          `Package manifest ${captured.filename} must contain a JSON object.`,
        ),
      } as const;

      this.#manifestLookups.set(manifestKey, invalid);

      return invalid;
    }

    const fields = value as {
      name?: unknown;
      exports?: unknown;
      imports?: unknown;
      module?: unknown;
    };
    const manifest: PackageManifest = {
      filename: captured.filename,
      packageRoot: dirname(captured.filename),
      source: captured.source,
      ...(typeof fields.name === "string" ? { packageName: fields.name } : {}),
      exportsPresent: captured.exportsPresent,
      importsPresent: captured.importsPresent,
      ...(Object.prototype.hasOwnProperty.call(fields, "module") ? { module: fields.module } : {}),
      ...(Object.prototype.hasOwnProperty.call(fields, "exports")
        ? { exports: fields.exports }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(fields, "imports")
        ? { imports: fields.imports }
        : {}),
    };
    const result = { kind: "manifest", value: manifest } as const;

    this.#manifestLookups.set(manifestKey, result);

    return result;
  }

  private captureSourceFromDisk(filename: string): CapturedModuleSource | undefined {
    const canonical = this.pathIdentity(filename);

    if (!isSupportedModule(canonical)) return undefined;

    const key = pathKey(canonical);
    const existing = this.#sources.get(key);

    if (existing) return existing;

    if (this.#missingSources.has(key)) return undefined;

    if (!existsSync(canonical)) {
      this.#missingSources.add(key);

      return undefined;
    }

    let source: string;

    try {
      source = readFileSync(canonical, "utf8");
    } catch {
      this.#missingSources.add(key);

      return undefined;
    }

    return this.captureSource(canonical, source);
  }

  private captureManifestFromDisk(filename: string): ManifestCapture {
    const existing = this.#manifests.get(pathKey(filename));

    if (existing) return { kind: "captured", manifest: existing };

    let source: string;

    try {
      source = readFileSync(filename, "utf8");
    } catch (error) {
      return isMissingPathError(error) ? { kind: "missing" } : { kind: "unavailable" };
    }

    let value: unknown;

    try {
      value = JSON.parse(source) as unknown;
    } catch {
      value = undefined;
    }

    const fields =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as {
            readonly name?: unknown;
            readonly exports?: unknown;
            readonly imports?: unknown;
          })
        : undefined;

    const captured: CapturedPackageManifestV2 = Object.freeze({
      filename: resolve(filename),
      source,
      digest: digest(source),
      ...(typeof fields?.name === "string" ? { packageName: fields.name } : {}),
      exportsPresent:
        fields !== undefined && Object.prototype.hasOwnProperty.call(fields, "exports"),
      importsPresent:
        fields !== undefined && Object.prototype.hasOwnProperty.call(fields, "imports"),
    });

    this.#manifests.set(pathKey(filename), captured);

    return { kind: "captured", manifest: captured };
  }

  private captureSource(filename: string, source: string): CapturedModuleSource {
    filename = this.pathIdentity(filename);
    const existing = this.#sources.get(pathKey(filename));

    if (existing) return existing;

    const captured: CapturedModuleSource = Object.freeze({
      filename: resolve(filename),
      source,
      digest: digest(source),
    });

    this.#sources.set(pathKey(filename), captured);

    return captured;
  }

  private createGeneratedAliasOrigin(
    issuerFilename: string,
    requestSpecifier: string,
    aliasSpecifier: string,
  ): CapturedGeneratedAliasOrigin {
    const issuerIdentity = this.capturedPathIdentity(issuerFilename);

    if (!issuerIdentity)
      throw new Error(`Generated alias issuer was not already captured: ${issuerFilename}.`);

    const issuer = this.#sources.get(pathKey(issuerIdentity.canonicalPath));

    if (!issuer || digest(issuer.source) !== issuer.digest)
      throw new Error(`Generated alias issuer has no intact captured source: ${issuerFilename}.`);

    const selected = this.resolve(issuerFilename, requestSpecifier);

    if (selected.kind === "failure")
      throw new Error(`Generated alias package request failed: ${selected.message}`);

    const requestOrigin = this.readCapturedPackageRequest(issuer.filename, requestSpecifier);

    return Object.freeze({
      aliasSpecifier,
      issuerFilename: issuer.filename,
      issuerSourceDigest: issuer.digest,
      requestSpecifier,
      resolvedFilename: requestOrigin.resolvedFilename,
      resolvedDigest: requestOrigin.resolvedDigest,
      effectiveConditions: Object.freeze([...requestOrigin.effectiveConditions]),
      conditionPath: Object.freeze([...requestOrigin.conditionPath]),
      ...(requestOrigin.packageName === undefined
        ? {}
        : { packageName: requestOrigin.packageName }),
      packageSubpath: requestOrigin.packageSubpath,
      packageManifest: requestOrigin.packageManifest,
      packageManifestDigest: requestOrigin.packageManifestDigest,
    });
  }

  private createFrameworkGeneratedAliasOrigin(
    issuerFilename: string,
    requestSpecifier: string,
    aliasSpecifier: string,
    expected: {
      readonly packageName: string;
      readonly packageSubpath: string;
      readonly filename: string;
      readonly digest: string;
    },
  ): Extract<CapturedGeneratedAliasOrigin, { readonly selectionKind: "framework-package" }> {
    const issuerIdentity = this.capturedPathIdentity(issuerFilename);

    if (!issuerIdentity)
      throw new Error(`Generated alias issuer was not already captured: ${issuerFilename}.`);

    const issuer = this.#sources.get(pathKey(issuerIdentity.canonicalPath));

    if (!issuer || digest(issuer.source) !== issuer.digest)
      throw new Error(`Generated alias issuer has no intact captured source: ${issuerFilename}.`);

    const normalRequest = this.resolve(issuer.filename, requestSpecifier);
    const normalRequestEdge = this.capturedRequestEdge(issuer.filename, requestSpecifier);

    if (
      !normalRequestEdge ||
      !moduleResolutionMatchesEdge(normalRequest, normalRequestEdge) ||
      normalRequestEdge.from !== issuer.filename ||
      normalRequestEdge.specifier !== requestSpecifier
    )
      throw new Error(
        `Generated alias normal request edge is missing or inconsistent: ${requestSpecifier}.`,
      );

    const selected = this.resolveUncached(issuer.filename, requestSpecifier, false);
    const packageSelection = this.readCapturedPackageSelection(
      issuer.filename,
      requestSpecifier,
      selected,
    );

    if (
      packageSelection.packageName !== expected.packageName ||
      packageSelection.packageSubpath !== expected.packageSubpath ||
      pathKey(packageSelection.resolvedFilename) !== pathKey(expected.filename) ||
      packageSelection.resolvedDigest !== expected.digest
    )
      throw new Error(
        `Generated framework alias ${aliasSpecifier} does not select its expected package source.`,
      );

    const origin = Object.freeze({
      aliasSpecifier,
      selectionKind: "framework-package" as const,
      normalRequestEdge: copyModuleResolutionEdgeV2(normalRequestEdge),
      ...packageSelection,
    });
    styleFrameworkSelections.set(origin, { normal: normalRequest, selected });
    issuedWorkerdFrameworkSelections.set(origin, { normal: normalRequest, selected });
    return origin;
  }

  private readCapturedPackageRequest(
    issuerFilename: string,
    requestSpecifier: string,
  ): CapturedGeneratedAliasPackageSelection {
    const issuerIdentity = this.capturedPathIdentity(issuerFilename);

    if (!issuerIdentity)
      throw new Error(`Generated alias issuer is no longer captured: ${issuerFilename}.`);

    const issuer = this.#sources.get(pathKey(issuerIdentity.canonicalPath));

    if (!issuer || digest(issuer.source) !== issuer.digest)
      throw new Error(`Generated alias issuer has no intact captured source: ${issuerFilename}.`);

    const cacheKey = `${pathKey(issuer.filename)}\0${requestSpecifier}`;
    const selected = this.#requests.get(cacheKey);
    const edge = this.#edges.get(cacheKey);

    if (!selected || !edge || !moduleResolutionMatchesEdge(selected, edge))
      throw new Error(
        `Generated alias package request has no intact captured edge: ${requestSpecifier}.`,
      );

    return this.readCapturedPackageSelection(issuer.filename, requestSpecifier, selected, edge);
  }

  private readCapturedFrameworkPackageSelection(
    origin: Extract<CapturedGeneratedAliasOrigin, { readonly selectionKind: "framework-package" }>,
    capturedOnly: boolean,
  ): CapturedGeneratedAliasPackageSelection {
    const issued = capturedOnly ? issuedWorkerdFrameworkSelections.get(origin) : undefined;
    const normalRequest = capturedOnly
      ? this.#requests.get(pathKey(origin.issuerFilename) + "\0" + origin.requestSpecifier)
      : this.resolve(origin.issuerFilename, origin.requestSpecifier);
    if (!normalRequest || (capturedOnly && (!issued || normalRequest !== issued.normal)))
      throw new Error(
        "The original framework selections are unavailable for " + origin.aliasSpecifier,
      );
    const currentEdge = this.capturedRequestEdge(origin.issuerFilename, origin.requestSpecifier);

    if (
      !currentEdge ||
      !moduleResolutionMatchesEdge(normalRequest, currentEdge) ||
      !sameModuleResolutionEdgeV2(currentEdge, origin.normalRequestEdge)
    )
      throw new Error(
        `Generated framework alias normal request edge changed: ${origin.requestSpecifier}.`,
      );

    if (currentEdge.outcome === "resolved") {
      const selectedSource = this.#sources.get(pathKey(currentEdge.resolvedFilename));

      if (
        normalRequest.kind !== "resolved" ||
        !selectedSource ||
        selectedSource.filename !== currentEdge.resolvedFilename ||
        selectedSource.source !== normalRequest.source ||
        selectedSource.digest !== currentEdge.resolvedDigest ||
        digest(selectedSource.source) !== selectedSource.digest
      )
        throw new Error(
          `Generated framework alias normal request source changed: ${origin.requestSpecifier}.`,
        );

      const manifestPath = currentEdge.provenance.packageManifest;
      const manifest = manifestPath ? this.#manifests.get(pathKey(manifestPath)) : undefined;

      if (
        manifestPath !== undefined &&
        (!manifest ||
          manifest.filename !== manifestPath ||
          digest(manifest.source) !== manifest.digest ||
          manifest.packageName !== currentEdge.provenance.packageName)
      )
        throw new Error(
          `Generated framework alias normal request manifest changed: ${origin.requestSpecifier}.`,
        );
    }

    const selected = capturedOnly
      ? issued!.selected
      : this.resolveUncached(origin.issuerFilename, origin.requestSpecifier, false);

    return this.readCapturedPackageSelection(
      origin.issuerFilename,
      origin.requestSpecifier,
      selected,
    );
  }

  private readCapturedPackageSelection(
    issuerFilename: string,
    requestSpecifier: string,
    selected: ModuleResolution,
    edge?: ModuleResolutionEdge,
  ): CapturedGeneratedAliasPackageSelection {
    const issuerIdentity = this.capturedPathIdentity(issuerFilename);

    if (!issuerIdentity)
      throw new Error(`Generated alias issuer is no longer captured: ${issuerFilename}.`);

    const issuer = this.#sources.get(pathKey(issuerIdentity.canonicalPath));

    if (!issuer || digest(issuer.source) !== issuer.digest)
      throw new Error(`Generated alias issuer has no intact captured source: ${issuerFilename}.`);

    if (selected.kind === "failure")
      throw new Error(`Generated alias package request failed: ${selected.message}`);

    const provenance = selected.provenance;

    if (
      !provenance?.packageManifest ||
      provenance.packageSubpath === undefined ||
      !sameStringArray(provenance.conditions, this.activeConditions) ||
      (edge !== undefined &&
        (edge.from !== issuer.filename ||
          edge.specifier !== requestSpecifier ||
          edge.outcome !== "resolved" ||
          !sameStringArray(edge.conditionPath, provenance.conditionPath)))
    )
      throw new Error(
        `Generated alias request is not an intact package selection: ${requestSpecifier}.`,
      );

    const selectedSource = this.#sources.get(pathKey(selected.filename));

    if (
      !selectedSource ||
      selected.source !== selectedSource.source ||
      selectedSource.filename !== selected.filename ||
      selectedSource.digest !== selected.digest ||
      digest(selectedSource.source) !== selectedSource.digest
    )
      throw new Error(`Generated alias package source is not intact: ${requestSpecifier}.`);

    const manifest = this.#manifests.get(pathKey(provenance.packageManifest));

    if (
      !manifest ||
      manifest.filename !== provenance.packageManifest ||
      digest(manifest.source) !== manifest.digest
    )
      throw new Error(`Generated alias package manifest is not intact: ${requestSpecifier}.`);

    let manifestValue: unknown;

    try {
      manifestValue = JSON.parse(manifest.source);
    } catch {
      throw new Error(`Generated alias package manifest is invalid JSON: ${manifest.filename}.`);
    }

    if (!manifestValue || typeof manifestValue !== "object" || Array.isArray(manifestValue))
      throw new Error(
        `Generated alias package manifest is not a JSON object: ${manifest.filename}.`,
      );

    const fields = manifestValue as { readonly name?: unknown };
    const packageName = typeof fields.name === "string" ? fields.name : undefined;
    const exportsPresent = Object.prototype.hasOwnProperty.call(manifestValue, "exports");

    if (
      !exportsPresent ||
      manifest.exportsPresent !== exportsPresent ||
      manifest.packageName !== packageName ||
      provenance.packageName !== packageName
    )
      throw new Error(
        `Generated alias package manifest metadata does not match its captured bytes: ${manifest.filename}.`,
      );

    return Object.freeze({
      issuerFilename: issuer.filename,
      issuerSourceDigest: issuer.digest,
      requestSpecifier,
      resolvedFilename: selectedSource.filename,
      resolvedDigest: selectedSource.digest,
      effectiveConditions: Object.freeze([...provenance.conditions]),
      conditionPath: Object.freeze([...provenance.conditionPath]),
      ...(packageName === undefined ? {} : { packageName }),
      packageSubpath: provenance.packageSubpath,
      packageManifest: manifest.filename,
      packageManifestDigest: manifest.digest,
    });
  }

  private assertGeneratedAliasOriginIntact(
    origin: CapturedGeneratedAliasOrigin,
    capturedOnly = false,
  ): void {
    const aliasFilename = this.#generatedImports.get(origin.aliasSpecifier);
    const aliasIdentity =
      aliasFilename === undefined ? undefined : this.capturedPathIdentity(aliasFilename);

    if (!aliasIdentity || pathKey(aliasIdentity.canonicalPath) !== pathKey(origin.resolvedFilename))
      throw new Error(`Generated alias mapping changed for ${origin.aliasSpecifier}.`);

    const capturedOrigin =
      origin.selectionKind === "framework-package"
        ? this.readCapturedFrameworkPackageSelection(origin, capturedOnly)
        : this.readCapturedPackageRequest(origin.issuerFilename, origin.requestSpecifier);

    if (!sameGeneratedAliasPackageSelection(origin, capturedOrigin))
      throw new Error(`Generated alias package origin changed for ${origin.aliasSpecifier}.`);

    const issuer = this.#sources.get(pathKey(origin.issuerFilename));

    if (
      !issuer ||
      issuer.filename !== origin.issuerFilename ||
      issuer.digest !== origin.issuerSourceDigest ||
      digest(issuer.source) !== origin.issuerSourceDigest
    )
      throw new Error(`Generated alias issuer changed for ${origin.aliasSpecifier}.`);

    this.assertGeneratedAliasEdgesIntact(origin);
  }

  private assertGeneratedAliasEdgesIntact(origin: CapturedGeneratedAliasOrigin): void {
    const originSource = this.#sources.get(pathKey(origin.resolvedFilename));

    if (
      !originSource ||
      originSource.filename !== origin.resolvedFilename ||
      originSource.digest !== origin.resolvedDigest ||
      digest(originSource.source) !== origin.resolvedDigest
    )
      throw new Error(`Generated alias source changed for ${origin.aliasSpecifier}.`);

    for (const [cacheKey, edge] of this.#edges) {
      if (edge.specifier !== origin.aliasSpecifier) continue;

      const selected = this.#requests.get(cacheKey);

      if (
        !selected ||
        !resolvedResolutionMatchesEdge(selected, edge) ||
        selected.source !== originSource.source ||
        edge.resolvedFilename !== origin.resolvedFilename ||
        edge.resolvedDigest !== origin.resolvedDigest
      )
        throw new Error(
          `Generated alias has a conflicting cached request: ${origin.aliasSpecifier}.`,
        );
    }
  }

  private pathIdentity(filename: string): string {
    const absolute = resolve(filename);
    const key = pathKey(absolute);
    const existing = this.#pathIdentities.get(key);

    if (existing !== undefined) return existing;

    const canonical = canonicalModuleFilename(absolute);

    const owner = this.#declarationOwners.get(pathKey(canonical));

    if (owner !== undefined && owner !== key)
      throw new TypeError("A captured path aliases a generated declaration");

    this.#pathIdentities.set(key, canonical);

    return canonical;
  }
}

const runtimeResolverMethods = [
  "resolve",
  "resolveGeneratedEntry",
  "pathIdentity",
  "captureCompilerEntry",
].map(
  (name) => [name, Object.getOwnPropertyDescriptor(ModuleResolver.prototype, name)?.value] as const,
);

function sameRuntimeResolution(left: ModuleResolution, right: ModuleResolution): boolean {
  if (left.kind === "failure")
    return (
      right.kind === "failure" &&
      left.code === right.code &&
      left.from === right.from &&
      left.specifier === right.specifier &&
      left.message === right.message
    );

  return (
    right.kind === "resolved" &&
    left.filename === right.filename &&
    left.source === right.source &&
    left.digest === right.digest &&
    sameModuleResolutionProvenanceV2(left.provenance, right.provenance)
  );
}

/** @internal Use the genuine class implementation for private resolver cache access. */
export const retainStyleForkFacts = ModuleResolver.retainStyleForkFacts;

function copyMap<K, V>(source: ReadonlyMap<K, V>, target: Map<K, V>): void {
  for (const [key, value] of source) target.set(key, value);
}

function copySet<T>(source: ReadonlySet<T>, target: Set<T>): void {
  for (const value of source) target.add(value);
}

// The build must agree with the explicitly declared ES entry. A package
// with a module field cannot substitute an alternative main in a saved graph.
function declaredBunFiles(manifest: PackageManifest): readonly string[] {
  const fields = JSON.parse(manifest.source) as {
    module?: unknown;
    main?: unknown;
    type?: unknown;
  };
  const hasModule = Object.hasOwn(fields, "module");
  const entry = hasModule ? fields.module : fields.main;

  if (
    typeof entry !== "string" ||
    entry.includes("%") ||
    entry.includes("//") ||
    (!hasModule && fields.type !== "module" && !entry.endsWith(".mjs"))
  )
    return [];

  const selection = selectBrowserModuleEntry(entry);
  if (selection.kind !== "target") return [];

  const candidate = validatePackageTarget(manifest.packageRoot, selection.target);
  if (!candidate) return [];

  const checked = browserModuleFile(manifest.packageRoot, candidate);
  return "filename" in checked && checked.filename === candidate ? [candidate] : [];
}

function browserModuleFile(packageRoot: string, declared: string): BrowserModuleFile {
  let filename: string;
  let isFile: boolean;

  try {
    filename = realpathSync(declared);
    isFile = statSync(filename).isFile();
  } catch {
    return {
      code: "MODULE_NOT_FOUND",
      message: "The declared browser module could not be resolved.",
    };
  }

  if (!isFile || !isBrowserModuleFile(declared) || !isBrowserModuleFile(filename))
    return {
      code: "INVALID_PACKAGE_TARGET",
      message: "The declared browser module must be an ES module file.",
    };

  // A linked directory can take a syntactically valid entry outside the package.
  const displacement = relative(packageRoot, filename);

  if (!displacement || isAbsolute(displacement) || displacement.startsWith(".."))
    return {
      code: "INVALID_PACKAGE_TARGET",
      message: "The declared browser module lies outside its package.",
    };

  return { filename };
}

function isBrowserModuleFile(filename: string): boolean {
  return isSupportedModule(filename) && !/\.(?:cjs|d\.m?ts)$/u.test(filename);
}

function selectBrowserModuleEntry(entry: string): TargetResult {
  if (!entry || entry.startsWith("/") || /[?#*:]/u.test(entry)) return { kind: "invalid" };

  const target = entry.startsWith("./") ? entry : `./${entry}`;

  return { kind: "target", target, conditionPath: [] };
}

export function matchesCapturedPackageExport(
  manifest: CapturedPackageManifest,
  edge: ModuleResolutionEdge,
  declaration?: string,
): boolean {
  if (
    edge.outcome !== "resolved" ||
    edge.provenance.packageManifest !== manifest.filename ||
    !manifest.exportsPresent ||
    !manifest.packageName
  )
    return false;

  const requested = parsePackageSpecifier(edge.specifier);

  if (
    requested?.packageName !== manifest.packageName ||
    requested.subpath !== edge.provenance.packageSubpath
  )
    return false;

  const root = dirname(manifest.filename);
  const conditions = new Set(edge.provenance.conditions);
  if (conditions.has("types")) return false;

  let fields: unknown;

  try {
    fields = JSON.parse(manifest.source) as unknown;
  } catch {
    return false;
  }

  if (!fields || typeof fields !== "object" || !("exports" in fields)) return false;

  const runtime = selectExport(fields.exports, requested.subpath, conditions);

  if (
    runtime.kind !== "target" ||
    !sameStringArray(runtime.conditionPath, edge.provenance.conditionPath) ||
    validatePackageTarget(root, runtime.target) !== edge.resolvedFilename
  )
    return false;

  if (declaration === undefined) return true;

  conditions.add("types");

  const types = selectExport(fields.exports, requested.subpath, conditions);

  if (types.kind !== "target" || !types.conditionPath.includes("types")) return false;

  const filename = validatePackageTarget(root, types.target);

  return filename !== undefined && pathKey(filename) === pathKey(declaration);
}

function selectExport(
  exports: unknown,
  subpath: string,
  conditions: ReadonlySet<string>,
): TargetResult {
  if (typeof exports === "string" || exports === null || Array.isArray(exports))
    return subpath === "." ? selectTarget(exports, conditions, []) : { kind: "no-match" };

  if (!exports || typeof exports !== "object") return { kind: "invalid-package" };

  const entries = Object.entries(exports);
  const subpaths = entries.filter(([key]) => key.startsWith("."));

  if (subpaths.length) {
    if (subpaths.length !== entries.length) return { kind: "invalid-package" };

    const exact = subpaths.find(([key]) => key === subpath);

    if (exact) return selectTarget(exact[1], conditions, [exact[0]]);

    const patterns = subpaths
      .filter(([key]) => key.includes("*"))
      .map(([key, value], index) => ({
        key,
        value,
        index,
        prefix: key.slice(0, key.indexOf("*")),
        suffix: key.slice(key.indexOf("*") + 1),
      }))
      .filter((item) => subpath.startsWith(item.prefix) && subpath.endsWith(item.suffix))
      .sort(
        (left, right) =>
          right.prefix.length - left.prefix.length ||
          right.key.length - left.key.length ||
          left.index - right.index,
      );
    const pattern = patterns[0];

    if (!pattern) return { kind: "no-match" };

    const match = subpath.slice(pattern.prefix.length, subpath.length - pattern.suffix.length);
    return selectTarget(pattern.value, conditions, [pattern.key], match);
  }

  return subpath === "." ? selectTarget(exports, conditions, []) : { kind: "no-match" };
}

function selectTarget(
  value: unknown,
  conditions: ReadonlySet<string>,
  conditionPath: readonly string[],
  patternMatch?: string,
): TargetResult {
  if (value === null) return { kind: "blocked" };

  if (typeof value === "string") {
    const target = patternMatch === undefined ? value : value.replaceAll("*", patternMatch);

    if (!isSyntacticallyValidTarget(target)) return { kind: "invalid" };

    return {
      kind: "target",
      target,
      conditionPath,
    };
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = selectTarget(item, conditions, conditionPath, patternMatch);

      if (selected.kind === "target") return selected;

      if (selected.kind === "blocked") continue;

      if (selected.kind === "invalid-package") return selected;

      if (selected.kind === "no-match" || selected.kind === "invalid") continue;
    }

    return { kind: "no-match" };
  }

  if (!value || typeof value !== "object") return { kind: "invalid" };

  if (Object.keys(value).some(isArrayIndexKey)) return { kind: "invalid-package" };

  for (const [condition, target] of Object.entries(value)) {
    if (!conditions.has(condition)) continue;

    const selected = selectTarget(target, conditions, [...conditionPath, condition], patternMatch);

    if (selected.kind === "target") return selected;

    if (selected.kind === "blocked") return selected;

    if (selected.kind === "invalid-package") return selected;

    if (selected.kind === "invalid") return selected;
  }

  return { kind: "no-match" };
}

const enrollOriginalWorkerdSources = ModuleResolver.prototype.forkEnrolledWorkerdSources;
/** @internal Capture through the original class implementation, bound before Tooling receives a resolver. */
export const captureWorkerdPreFork = ModuleResolver.captureWorkerdPreFork;

function selectPackageImportTarget(
  value: unknown,
  conditions: ReadonlySet<string>,
  conditionPath: readonly string[],
): PackageImportTargetResult {
  if (value === null) return { kind: "blocked", conditionPath };

  if (typeof value === "string") return { kind: "target", target: value, conditionPath };

  if (Array.isArray(value)) return { kind: "unsupported", conditionPath };

  if (!value || typeof value !== "object") return { kind: "invalid-target", conditionPath };

  if (Object.keys(value).some(isArrayIndexKey)) return { kind: "invalid-package", conditionPath };

  for (const [condition, target] of Object.entries(value)) {
    if (condition !== "default" && !conditions.has(condition)) continue;

    const selected = selectPackageImportTarget(target, conditions, [...conditionPath, condition]);

    if (selected.kind !== "no-match") return selected;
  }

  return { kind: "no-match" };
}

function isValidPackageImportSpecifier(specifier: string): boolean {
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

function isRuntimePackageImportTarget(filename: string): boolean {
  return [".js", ".mjs", ".cjs"].includes(extname(filename).toLowerCase());
}

function isSyntacticallyValidTarget(target: string): boolean {
  if (!target.startsWith("./") || target.includes("\\")) return false;

  if (/%2f|%5c/iu.test(target)) return false;

  let decoded: string;

  try {
    decoded = decodeURIComponent(target);
  } catch {
    return false;
  }

  if (decoded.includes("\\")) return false;

  return !decoded
    .slice(2)
    .split("/")
    .some((segment) => segment === "." || segment === ".." || segment === "node_modules");
}

function validatePackageTarget(packageRoot: string, target: string): string | undefined {
  if (!isSyntacticallyValidTarget(target)) return undefined;

  let resolved: string;

  try {
    resolved = fileURLToPath(
      new URL(
        target,
        pathToFileURL(`${resolve(packageRoot)}${process.platform === "win32" ? "\\" : "/"}`),
      ),
    );
  } catch {
    return undefined;
  }

  const displacement = relative(resolve(packageRoot), resolved);

  if (!displacement || isAbsolute(displacement) || displacement.startsWith("..")) return undefined;

  return resolved;
}

function isArrayIndexKey(key: string): boolean {
  if (!/^\d+$/u.test(key)) return false;

  const value = Number(key);
  return value < 4_294_967_295 && String(value) === key;
}

function parsePackageSpecifier(
  specifier: string,
): { readonly packageName: string; readonly subpath: string } | undefined {
  const parts = specifier.split("/");
  const packageName = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];

  if (!packageName || (specifier.startsWith("@") && parts.length < 2)) return undefined;

  return {
    packageName,
    subpath: specifier.slice(packageName.length).replace(/^\//u, "")
      ? `./${specifier.slice(packageName.length).replace(/^\//u, "")}`
      : ".",
  };
}

/** @internal Classify host-only spellings without granting native external admission. */
export function isHostImport(specifier: string): boolean {
  return (
    specifier.startsWith("node:") ||
    specifier.startsWith("bun:") ||
    specifier === "cloudflare:workers" ||
    HOST_BUILTINS.has(specifier)
  );
}

function isSupportedModule(filename: string): boolean {
  return MODULE_EXTENSIONS.some((suffix) => filename.endsWith(suffix));
}

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;

  const code = (error as { readonly code?: unknown }).code;

  return code === "ENOENT" || code === "ENOTDIR";
}

function failure(
  code: ModuleResolutionFailureCode,
  from: string,
  specifier: string,
  message: string,
): ModuleResolutionFailure {
  return Object.freeze({ kind: "failure", code, from, specifier, message });
}

function edge(
  from: string,
  specifier: string,
  result: ModuleResolution,
  packageImportScope?: PackageImportScopeV2,
): ModuleResolutionEdgeV2 {
  const scope =
    packageImportScope === undefined
      ? {}
      : { packageImportScope: copyPackageImportScopeV2(packageImportScope) };

  if (result.kind === "failure")
    return Object.freeze({
      from,
      specifier,
      outcome: "failed",
      failureCode: result.code,
      ...scope,
    });

  const provenance = copyModuleResolutionProvenanceV2(result.provenance);

  return Object.freeze({
    from,
    specifier,
    outcome: "resolved",
    resolvedFilename: result.filename,
    resolvedDigest: result.digest,
    conditionPath: provenance.conditionPath,
    provenance,
    ...scope,
  });
}

function resolvedResolutionMatchesEdge(
  result: ModuleResolution,
  edge: ModuleResolutionEdge,
): result is ResolvedModule {
  if (
    result.kind !== "resolved" ||
    edge.outcome !== "resolved" ||
    !edge.provenance ||
    typeof result.source !== "string" ||
    result.filename !== edge.resolvedFilename ||
    result.digest !== edge.resolvedDigest ||
    digest(result.source) !== edge.resolvedDigest
  )
    return false;

  const provenance = result.provenance;

  if (!provenance || typeof provenance !== "object") return false;

  return (
    sameStringArray(provenance.conditions, edge.provenance.conditions) &&
    sameStringArray(provenance.conditionPath, edge.provenance.conditionPath) &&
    sameStringArray(edge.conditionPath, edge.provenance.conditionPath) &&
    provenance.packageName === edge.provenance.packageName &&
    provenance.packageSubpath === edge.provenance.packageSubpath &&
    provenance.packageImport === edge.provenance.packageImport &&
    provenance.packageManifest === edge.provenance.packageManifest &&
    packageImportResolutionMatchesEdge(edge)
  );
}

function moduleResolutionMatchesEdge(
  result: ModuleResolution,
  edge: ModuleResolutionEdge,
): boolean {
  if (result.kind === "resolved") return resolvedResolutionMatchesEdge(result, edge);

  return (
    edge.outcome === "failed" &&
    edge.from === result.from &&
    edge.specifier === result.specifier &&
    edge.failureCode === result.code
  );
}

function packageImportResolutionMatchesEdge(edge: ModuleResolutionEdgeV2): boolean {
  if (edge.packageImportScope === undefined) return edge.provenance?.packageImport === undefined;

  const scope = edge.packageImportScope;

  if (scope.kind === "not-walked")
    return scope.reason === "explicit-override" && edge.provenance?.packageImport === undefined;

  if (edge.outcome === "failed") return true;

  const selection = scope.selection;
  const provenance = edge.provenance;

  return (
    scope.terminal.kind === "manifest" &&
    selection.kind === "target" &&
    provenance?.packageImport === selection.key &&
    provenance.packageSubpath === undefined &&
    scope.issuer.canonical === edge.from &&
    provenance.packageManifest === scope.terminal.path.canonical &&
    sameStringArray(provenance.conditionPath, selection.conditionPath) &&
    edge.conditionPath !== undefined &&
    sameStringArray(edge.conditionPath, selection.conditionPath) &&
    selection.targetPath !== null &&
    selection.targetPath.canonical === edge.resolvedFilename
  );
}

function sameGeneratedAliasPackageSelection(
  left: CapturedGeneratedAliasPackageSelection,
  right: CapturedGeneratedAliasPackageSelection,
): boolean {
  return (
    left.issuerFilename === right.issuerFilename &&
    left.issuerSourceDigest === right.issuerSourceDigest &&
    left.requestSpecifier === right.requestSpecifier &&
    left.resolvedFilename === right.resolvedFilename &&
    left.resolvedDigest === right.resolvedDigest &&
    sameStringArray(left.effectiveConditions, right.effectiveConditions) &&
    sameStringArray(left.conditionPath, right.conditionPath) &&
    left.packageName === right.packageName &&
    left.packageSubpath === right.packageSubpath &&
    left.packageManifest === right.packageManifest &&
    left.packageManifestDigest === right.packageManifestDigest
  );
}

function sameGeneratedAliasOrigin(
  left: CapturedGeneratedAliasOrigin,
  right: CapturedGeneratedAliasOrigin,
): boolean {
  if (
    left.aliasSpecifier !== right.aliasSpecifier ||
    !sameGeneratedAliasPackageSelection(left, right)
  )
    return false;

  if (left.selectionKind === "framework-package")
    return (
      right.selectionKind === "framework-package" &&
      sameModuleResolutionEdgeV2(left.normalRequestEdge, right.normalRequestEdge)
    );

  return right.selectionKind !== "framework-package";
}

function packageImportScopeOwnsPath(
  scope: PackageImportScopeV2 | undefined,
  filename: string,
): boolean {
  if (scope?.kind !== "walked") return false;

  const key = pathKey(filename);
  const paths = [scope.issuer.canonical, ...scope.absent.map((path) => path.canonical)];

  paths.push(scope.terminal.path.canonical);

  if (scope.selection.kind === "target" && scope.selection.targetPath !== null)
    paths.push(scope.selection.targetPath.canonical);

  return paths.some((path) => pathKey(path) === key);
}

/** @internal Deeply copy and freeze the per-edge package-import observation. */
export function copyPackageImportScopeV2(scope: PackageImportScopeV2): PackageImportScopeV2 {
  const issuer = copyResolutionPathV2(scope.issuer);

  if (scope.kind === "not-walked")
    return Object.freeze({ kind: "not-walked", issuer, reason: scope.reason });

  const terminal =
    scope.terminal.kind === "manifest"
      ? Object.freeze({
          kind: "manifest" as const,
          path: copyResolutionPathV2(scope.terminal.path),
          digest: scope.terminal.digest,
        })
      : scope.terminal.kind === "unavailable-manifest"
        ? Object.freeze({
            kind: "unavailable-manifest" as const,
            path: copyResolutionPathV2(scope.terminal.path),
          })
        : Object.freeze({
            kind: scope.terminal.kind,
            path: copyResolutionPathV2(scope.terminal.path),
          });
  const selection =
    scope.selection.kind === "none"
      ? Object.freeze({ kind: "none" as const })
      : scope.selection.kind === "key"
        ? Object.freeze({
            kind: "key" as const,
            key: scope.selection.key,
            conditionPath: Object.freeze([...scope.selection.conditionPath]),
          })
        : Object.freeze({
            kind: "target" as const,
            key: scope.selection.key,
            conditionPath: Object.freeze([...scope.selection.conditionPath]),
            targetPath:
              scope.selection.targetPath === null
                ? null
                : copyResolutionPathV2(scope.selection.targetPath),
          });

  return Object.freeze({
    kind: "walked",
    issuer,
    absent: Object.freeze(scope.absent.map(copyResolutionPathV2)),
    terminal,
    selection,
  });
}

/** @internal Compare every path, selection and scope fact in two V2 observations. */
export function samePackageImportScopeV2(
  left: PackageImportScopeV2 | undefined,
  right: PackageImportScopeV2 | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;

  if (!sameResolutionPathV2(left.issuer, right.issuer) || left.kind !== right.kind) return false;

  if (left.kind === "not-walked")
    return right.kind === "not-walked" && left.reason === right.reason;

  if (right.kind !== "walked" || left.absent.length !== right.absent.length) return false;

  if (!left.absent.every((path, index) => sameResolutionPathV2(path, right.absent[index]!)))
    return false;

  if (left.terminal.kind !== right.terminal.kind) return false;

  if (
    !sameResolutionPathV2(left.terminal.path, right.terminal.path) ||
    (left.terminal.kind === "manifest" &&
      (right.terminal.kind !== "manifest" || left.terminal.digest !== right.terminal.digest))
  )
    return false;

  const leftSelection = left.selection;
  const rightSelection = right.selection;

  if (leftSelection.kind !== rightSelection.kind) return false;

  if (leftSelection.kind === "none") return true;

  if (
    rightSelection.kind === "none" ||
    leftSelection.key !== rightSelection.key ||
    !sameStringArray(leftSelection.conditionPath, rightSelection.conditionPath)
  )
    return false;

  if (leftSelection.kind === "key") return rightSelection.kind === "key";

  return (
    rightSelection.kind === "target" &&
    (leftSelection.targetPath === null || rightSelection.targetPath === null
      ? leftSelection.targetPath === rightSelection.targetPath
      : sameResolutionPathV2(leftSelection.targetPath, rightSelection.targetPath))
  );
}

/** @internal Deeply copy and freeze an ordinary resolver edge and its nested V2 data. */
export function copyModuleResolutionEdgeV2(edge: ModuleResolutionEdgeV2): ModuleResolutionEdgeV2 {
  const packageImportScope =
    edge.packageImportScope === undefined
      ? {}
      : { packageImportScope: copyPackageImportScopeV2(edge.packageImportScope) };

  if (edge.outcome === "failed") return Object.freeze({ ...edge, ...packageImportScope });

  return Object.freeze({
    ...edge,
    conditionPath: Object.freeze([...edge.conditionPath]),
    provenance: copyModuleResolutionProvenanceV2(edge.provenance),
    ...packageImportScope,
  });
}

/** @internal Compare one complete V2 edge, including refusal and scope data. */
export function sameModuleResolutionEdgeV2(
  left: ModuleResolutionEdgeV2,
  right: ModuleResolutionEdgeV2,
): boolean {
  return (
    left.from === right.from &&
    left.specifier === right.specifier &&
    left.outcome === right.outcome &&
    left.resolvedFilename === right.resolvedFilename &&
    left.resolvedDigest === right.resolvedDigest &&
    left.failureCode === right.failureCode &&
    sameOptionalStrings(left.conditionPath, right.conditionPath) &&
    sameModuleResolutionProvenanceV2(left.provenance, right.provenance) &&
    samePackageImportScopeV2(left.packageImportScope, right.packageImportScope)
  );
}

/** @internal Deeply copy and freeze the successful package provenance fields. */
export function copyModuleResolutionProvenanceV2(
  provenance: ModuleResolutionProvenanceV2,
): ModuleResolutionProvenanceV2 {
  return Object.freeze({
    ...provenance,
    conditions: Object.freeze([...provenance.conditions]),
    conditionPath: Object.freeze([...provenance.conditionPath]),
  });
}

/** @internal Compare all V2 condition and package-selection fields. */
export function sameModuleResolutionProvenanceV2(
  left: ModuleResolutionProvenanceV2 | undefined,
  right: ModuleResolutionProvenanceV2 | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;

  return (
    sameStringArray(left.conditions, right.conditions) &&
    sameStringArray(left.conditionPath, right.conditionPath) &&
    left.packageName === right.packageName &&
    left.packageSubpath === right.packageSubpath &&
    left.packageImport === right.packageImport &&
    left.packageManifest === right.packageManifest
  );
}

function copyResolutionPathV2(path: ResolutionPathV2): ResolutionPathV2 {
  return Object.freeze({ requested: path.requested, canonical: path.canonical });
}

function sameResolutionPathV2(left: ResolutionPathV2, right: ResolutionPathV2): boolean {
  return left.requested === right.requested && left.canonical === right.canonical;
}

function sameStringArray(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameOptionalStrings(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;

  return sameStringArray(left, right);
}

function digest(source: string): string {
  return `sha256-${createHash("sha256").update(source).digest("hex")}`;
}
