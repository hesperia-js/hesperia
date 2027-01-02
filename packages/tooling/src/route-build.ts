import { dirname, isAbsolute, relative, resolve as resolvePath } from "node:path";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import {
  analyzeBrowserCapabilities,
  type CapabilityDiagnostic,
  ModuleResolver,
  analyzeRouteModule,
  readIssuedRouteGuardAnalyses,
  type RouteAnalysisResult,
  emitRouteGuardArtifact,
  type RouteDiagnostic,
  type RouteSourceModule,
} from "@hesperia/compiler/tooling";
import type { RouteManifest } from "hesperia/routing";
import { escapeRegExp, sourceKey } from "./utils.ts";

interface PublishedSourceMap {
  readonly version: 3;
  readonly sources: readonly string[];
  readonly names: readonly string[];
  readonly mappings: string;
  readonly sourcesContent?: readonly (string | null)[];
}

/** Immutable source snapshot and scanner-selected route files for one browser build. */
export interface RouteBuildInput {
  /** Authored project modules from one immutable read snapshot. */
  readonly modules: readonly RouteSourceModule[];
  /** Absolute or snapshot-relative +route.ts paths selected by the route scanner. */
  readonly routeFiles: readonly string[];
}

/** Options for internal route guard bundling. */
export interface RouteBuildOptions {
  /** Project root used by Bun when resolving external package imports. */
  readonly root: string;
  /** Runtime import preserved in generated guard modules. */
  readonly runtimeModule?: string;
  /** Shared browser resolver for package conditions and immutable captured source bytes. */
  readonly resolution?: ModuleResolver;
  /** Compiler-issued analyses retained by the project's checking owner. */
  readonly checkedRoutes?: ReadonlyMap<string, RouteAnalysisResult>;

  /** Single-use Runtime capability proof from this production browser build. @internal */
  readonly runtimeCapabilityReceipt?: RuntimeCapabilityReceipt;
  /** Exact startup-selected Runtime resolution supplied by the owning project build. */
  readonly runtimeEntry?: Extract<
    ReturnType<ModuleResolver["resolve"]>,
    { readonly kind: "resolved" }
  >;
}

/** One route-output import row emitted by Bun's metafile serializer. */
export interface PublishedRouteGuardImport {
  /** Canonical output URL containing this import. */
  readonly from: string;
  /** Cross-chunk target path in this row, kept raw so later joins can reject unresolved aliases. */
  readonly path: string;
  /** Import kind in this row; unrecognized serialized kinds are retained. */
  readonly kind: string;
  /** Raw external flag when reported; Bun 1.4.4's serializer omits this field. */
  readonly external?: boolean;
}

/** One final non-map route-guard output and the import rows serialized for it. */
export interface PublishedRouteGuardOutput {
  /** Canonical asset URL assigned to this exact Bun output. */
  readonly outputUrl: string;
  /** Raw path reported by the Bun output artifact. */
  readonly artifactPath: string;
  /** Raw key of the uniquely matched Bun metafile row. */
  readonly metadataPath: string;
  /** Bun output kind, retained without narrowing future output kinds. */
  readonly kind: string;
  /** Media type reported by the immutable Bun output artifact. */
  readonly mediaType: string;
  /** SHA-256 digest of the bytes retained for this published output. */
  readonly sha256: string;
  /** Exact bytes retained for this output; the entry includes its source-map comment. */
  readonly bytes: Uint8Array;
  /** Only cross-chunk import rows serialized for this output; empty does not prove no dependencies. */
  readonly imports: readonly PublishedRouteGuardImport[];
  /** Original metafile entry-point value when this output is the unique entry. */
  readonly entryPoint?: string;
}

/** Exact virtual-entry resolution used to produce a route guard's unique output entry. */
export interface PublishedRouteGuardEntryAssociation {
  /** The exact virtual entrypoint submitted to Bun for this route guard. */
  readonly requestedEntryPoint: string;
  /** The unique emitted-module ID selected from the analyzed route artifact. */
  readonly resolvedModuleId: string;
  /** Namespace assigned by the exact virtual-entry resolver. */
  readonly namespace: "hesperia-route";
}

/** One published browser guard bundle and its authored source map. */
export interface PublishedRouteGuard {
  /** Conventional source route represented by this browser guard. */
  readonly routeFilename: string;
  /** URL path assigned to the final bundled guard module. */
  readonly outputUrl: string;
  /** Bundled browser JavaScript. */
  readonly code: string;
  /** Final bundle-to-authored source map without sourcesContent. */
  readonly map: PublishedSourceMap;
  /** Local requested-to-resolved entry binding corresponding to the unique metadata row. */
  readonly entryAssociation: PublishedRouteGuardEntryAssociation;
  /** Non-map artifacts paired one-to-one with metafile rows; this does not prove graph completeness. */
  readonly outputs: readonly PublishedRouteGuardOutput[];
}

/** Original build objects and complete map bytes for one genuine published guard. */
export interface PublishedRouteGuardBuildOrigin {
  readonly artifact: NonNullable<ReturnType<typeof analyzeRouteModule>["artifact"]>;
  readonly emission: ReturnType<typeof emitRouteGuardArtifact>;
  readonly buildResult: Bun.BuildOutput;
  readonly entryArtifact: Bun.BuildArtifact;
  readonly rawMapArtifact: Bun.BuildArtifact;
  readonly rawMapBytes: Uint8Array;
  readonly rawMapText: string;
  readonly composedMap: PublishedSourceMap;
  /** Original resolver and selected package export used by this build. */
  readonly resolver: ModuleResolver;
  readonly runtimeEntry: Extract<
    ReturnType<ModuleResolver["resolve"]>,
    { readonly kind: "resolved" }
  >;
  readonly runtimeSpecifier: string;
  readonly moduleIds: readonly (readonly [string, string])[];
  /** Observations recorded by the actual bundle callbacks before their return. */
  readonly callbacks: readonly (
    | {
        readonly kind: "resolve";
        readonly from: string;
        readonly request: string;
        readonly namespace: string;
        readonly to: string;
        readonly targetNamespace: string;
      }
    | {
        readonly kind: "load";
        readonly filename: string;
        readonly namespace: string;
        readonly source: string;
        readonly sha256: string;
      }
  )[];
}

const publishedRouteGuardOrigins = new WeakMap<
  PublishedRouteGuard,
  {
    readonly origin: PublishedRouteGuardBuildOrigin;
    readonly isCurrent: () => boolean;
  }
>();

/** Read only the unchanged producer/build association of the actual guard object. */
export function readPublishedRouteGuardBuildOrigin(
  guard: PublishedRouteGuard,
): PublishedRouteGuardBuildOrigin | undefined {
  const retained = publishedRouteGuardOrigins.get(guard);

  return retained?.isCurrent() ? retained.origin : undefined;
}

/** Authored render constraints retained separately from executable browser guards. */
export interface RouteRenderPolicyRecord {
  /** Scanner-selected route declaration that supplied these facts. */
  readonly routeFilename: string;
  /** Partial authored facts, including their exact filename and source span. */
  readonly policy: NonNullable<ReturnType<typeof analyzeRouteModule>["renderPolicy"]>;
}

/** Request-only declarations retained even when no browser guard is emitted. */
export interface RouteRequestMembersRecord {
  /** Scanner-selected route declaration that supplied these facts. */
  readonly routeFilename: string;
  /** Complete checked declaration-presence facts for static admission. */
  readonly requestMembers: NonNullable<ReturnType<typeof analyzeRouteModule>["requestMembers"]>;
}

/** Scanner-selected entries declaration presence retained apart from request-loader declarations. */
export interface RouteEntriesRecord {
  /** Scanner-selected route declaration that supplied these facts. */
  readonly routeFilename: string;
  /** Raw own-member presence projection; it does not prove callability or runtime admission. */
  readonly entries: NonNullable<ReturnType<typeof analyzeRouteModule>["entries"]>;
}

/** Route guard build output; diagnostics preserve the route/helper owning each span. */
export interface RouteBuildResult {
  /** Final browser guard bundles, empty when any route build error is reported. */
  readonly guards: readonly PublishedRouteGuard[];
  /** Authored route render constraints retained with source provenance. */
  readonly renderPolicies: readonly RouteRenderPolicyRecord[];
  /** Request-only route declarations retained for the selected source snapshot. */
  readonly requestMembers: readonly RouteRequestMembersRecord[];
  /** Entries-presence records from analyzed routes; absent/unproved routes remain unqualified. */
  readonly routeEntries: readonly RouteEntriesRecord[];
  /** Diagnostics retaining the authored route or helper that owns each source range. */
  readonly diagnostics: readonly RouteDiagnostic[];
}

type RouteGuardMetafileOutput = NonNullable<Bun.BuildOutput["metafile"]>["outputs"][string];

class RouteCapabilityError extends Error {
  readonly diagnostics: readonly RouteDiagnostic[];

  constructor(diagnostics: readonly RouteDiagnostic[]) {
    super("The emitted route guard failed browser capability analysis.");

    this.name = "RouteCapabilityError";
    this.diagnostics = diagnostics;
  }
}

declare const runtimeCapabilityReceiptBrand: unique symbol;

interface RuntimeCapabilityReceipt {
  readonly [runtimeCapabilityReceiptBrand]: true;
}

const runtimeCapabilityReceipts = new WeakMap<
  RuntimeCapabilityReceipt,
  {
    root: string;
    modules: readonly RouteSourceModule[];
    entry: SelectedRuntimeEntry;
    filename: string;
    source: string;
    digest: string;
    resolution: ModuleResolver;
    retained: NonNullable<
      ReturnType<typeof ModuleResolver.retainRuntimeCapabilityReads>["retained"]
    >;
  }
>();

/** @internal Check the production browser Runtime and retain an empty result for the owning build. */
export function checkRouteRuntimeCapabilities(
  root: string,
  modules: readonly RouteSourceModule[],
  resolution: ModuleResolver,
  entry: SelectedRuntimeEntry,
): { diagnostics: readonly CapabilityDiagnostic[]; receipt?: RuntimeCapabilityReceipt } {
  const snapshot = modules.map(({ filename, source }) => ({ filename, source }));
  const { value: diagnostics, retained } = ModuleResolver.retainRuntimeCapabilityReads(
    resolution,
    (view) => analyzeBrowserCapabilities([...snapshot, entry], root, view, [entry.filename]),
  );

  if (diagnostics.length || !retained) return { diagnostics };

  const receipt = Object.freeze({}) as RuntimeCapabilityReceipt;

  runtimeCapabilityReceipts.set(receipt, {
    root,
    modules: snapshot,
    entry,
    filename: entry.filename,
    source: entry.source,
    digest: entry.digest,
    resolution,
    retained,
  });

  return { diagnostics, receipt };
}

/**
 * Bundle scanner-selected route guards from one immutable source snapshot. Each route is built in
 * its own Bun virtual graph, so shared helper files can retain different selected declarations.
 * Route-specific analysis and bundling failures are returned in `diagnostics`.
 *
 * @param input Immutable source modules and scanner-selected route declaration files.
 * @param options Project root and optional captured compiler runtime/resolution.
 * @returns The published guards, captured route metadata and diagnostics for this build attempt.
 * @throws {Error} If initialization fails before route-specific diagnostics can be returned.
 */
export async function buildRouteGuards(
  input: RouteBuildInput,
  options: RouteBuildOptions,
): Promise<RouteBuildResult> {
  const resolution =
    options.resolution ??
    new ModuleResolver(
      options.root,
      new Map(input.modules.map((module) => [module.filename, module.source])),
      "production",
    );
  const runtimeEntry = selectRuntimeEntry(input, options, resolution);
  const receipt = options.runtimeCapabilityReceipt;
  const priorRuntime = receipt && runtimeCapabilityReceipts.get(receipt);

  if (receipt) runtimeCapabilityReceipts.delete(receipt);

  const retained =
    priorRuntime &&
    runtimeEntry &&
    priorRuntime.entry === runtimeEntry &&
    priorRuntime.filename === runtimeEntry.filename &&
    priorRuntime.source === runtimeEntry.source &&
    priorRuntime.digest === runtimeEntry.digest &&
    priorRuntime.root === options.root &&
    priorRuntime.resolution === resolution &&
    priorRuntime.modules.length === input.modules.length &&
    priorRuntime.modules.every(
      (module, index) =>
        module.filename === input.modules[index]!.filename &&
        module.source === input.modules[index]!.source,
    )
      ? priorRuntime.retained
      : undefined;
  let routingCaptureUnchanged = false;

  try {
    const filename = Bun.resolveSync("hesperia/routing", import.meta.dir);
    const prior = retained?.capturedEntry(filename);
    const captured = resolution.captureCompilerEntry(filename);

    routingCaptureUnchanged = prior !== undefined && prior === captured;
  } catch {
    // The route bundle reports a compiler routing entry failure against its route filename.
  }

  const runtimeDiagnostics: RouteDiagnostic[] = runtimeEntry
    ? [
        ...(routingCaptureUnchanged && retained?.current()
          ? []
          : analyzeBrowserCapabilities([...input.modules, runtimeEntry], options.root, resolution, [
              runtimeEntry.filename,
            ])),
      ]
    : [
        {
          code: "HES-ROUTE-BUILD",
          severity: "error",
          message:
            "Could not bundle route guard: the selected compiler Runtime is absent or does not match the captured source.",
          filename: input.routeFiles[0] ?? options.root,
        },
      ];
  const buildOptions = { ...options, resolution, runtimeEntry };
  const sourceByKey = new Map(input.modules.map((item) => [sourceKey(item.filename), item]));
  const diagnostics: RouteDiagnostic[] = [...runtimeDiagnostics];
  const guards: PublishedRouteGuard[] = [];
  const renderPolicies: RouteRenderPolicyRecord[] = [];
  const requestMembers: RouteRequestMembersRecord[] = [];
  const routeEntries: RouteEntriesRecord[] = [];

  if (runtimeDiagnostics.some((item) => item.severity === "error"))
    return { guards: [], renderPolicies: [], requestMembers: [], routeEntries: [], diagnostics };

  const checkedRoutes = options.checkedRoutes;
  const admitted = checkedRoutes
    ? readIssuedRouteGuardAnalyses(checkedRoutes.values(), input.modules, resolution)
    : undefined;

  for (const filename of input.routeFiles) {
    const key = sourceKey(filename);
    const source = sourceByKey.get(key);

    if (!source) {
      diagnostics.push({
        code: "HES-ROUTE-SOURCE",
        severity: "error",
        message: "Route source is not present in the immutable module snapshot.",
        span: { start: 0, end: 0 },
        filename,
      });

      continue;
    }

    const issued = admitted?.get(key);

    if (!issued && checkedRoutes?.get(key)?.artifact) {
      diagnostics.push(unprovedGuardPublication(source.filename));
      continue;
    }

    const analysis =
      issued ??
      analyzeRouteModule(source.source, {
        filename: source.filename,
        modules: input.modules,
        resolution,
      });

    if (checkedRoutes && analysis.artifact && !issued) {
      diagnostics.push(unprovedGuardPublication(source.filename));
      continue;
    }

    diagnostics.push(...analysis.diagnostics);

    if (analysis.diagnostics.some((item) => item.severity === "error")) continue;

    if (analysis.renderPolicy)
      renderPolicies.push({ routeFilename: source.filename, policy: analysis.renderPolicy });

    if (analysis.requestMembers)
      requestMembers.push({
        routeFilename: source.filename,
        requestMembers: analysis.requestMembers,
      });

    if (analysis.entries)
      routeEntries.push({ routeFilename: source.filename, entries: analysis.entries });

    if (!analysis.artifact) continue;

    try {
      guards.push(await bundleGuard(analysis.artifact, source.filename, buildOptions));
    } catch (error) {
      if (error instanceof RouteCapabilityError) {
        diagnostics.push(...error.diagnostics);

        continue;
      }

      diagnostics.push({
        code: "HES-ROUTE-BUILD",
        severity: "error",
        message: `Could not bundle route guard: ${errorMessage(error)}`,
        filename: source.filename,
      });
    }
  }

  if (admitted?.size) {
    const stillAdmitted = readIssuedRouteGuardAnalyses(
      admitted.values(),
      input.modules,
      resolution,
    );

    for (const [filename, analysis] of admitted)
      if (!stillAdmitted.has(filename))
        diagnostics.push(unprovedGuardPublication(analysis.filename));
  }

  const failed = diagnostics.some((item) => item.severity === "error");

  return {
    guards: failed ? [] : guards,
    renderPolicies: failed ? [] : renderPolicies,
    requestMembers: failed ? [] : requestMembers,
    routeEntries: failed ? [] : routeEntries,
    diagnostics,
  };
}

function unprovedGuardPublication(filename: string): RouteDiagnostic {
  return {
    code: "HES-ROUTE-RESOLVE",
    severity: "error",
    message:
      "The browser guard has no checked closure for the exact publication sources, resolver, and SDK.",
    span: { start: 0, end: 0 },
    filename,
  };
}

/**
 * Flatten scanner-selected route files without evaluating route modules.
 *
 * @param manifest Captured route scanner tree.
 * @returns Route declaration filenames in breadth-first scanner order.
 */
export function routeFilesFromManifest(manifest: RouteManifest): readonly string[] {
  const files: string[] = [];
  const pending = [manifest.root];

  while (pending.length) {
    const node = pending.shift()!;

    if (node.files.route) files.push(node.files.route);

    pending.push(...node.children);
  }

  return files;
}

type SelectedRuntimeEntry = Extract<
  ReturnType<ModuleResolver["resolve"]>,
  { readonly kind: "resolved" }
>;

function selectRuntimeEntry(
  input: RouteBuildInput,
  options: RouteBuildOptions,
  resolution: ModuleResolver,
): SelectedRuntimeEntry | undefined {
  const matchesCapturedSource = (candidate: SelectedRuntimeEntry): boolean => {
    const captured = resolution.capturedSources.find(
      (item) => sourceKey(item.filename) === sourceKey(candidate.filename),
    );

    return captured?.source === candidate.source && captured.digest === candidate.digest;
  };

  if (options.runtimeEntry)
    return matchesCapturedSource(options.runtimeEntry) ? options.runtimeEntry : undefined;

  const runtimeModule = options.runtimeModule ?? "hesperia/internal/compiler-runtime";
  const issuer =
    input.modules[0]?.filename ??
    input.routeFiles[0] ??
    resolvePath(options.root, ".hesperia/route-guard-entry.ts");

  try {
    let selected = isAbsolute(runtimeModule)
      ? resolution.resolveCompilerEntry(issuer, runtimeModule, runtimeModule)
      : resolution.resolve(issuer, runtimeModule);

    if (selected.kind === "failure" && !options.resolution && !isAbsolute(runtimeModule)) {
      const helperRuntimeFilename = Bun.resolveSync(runtimeModule, import.meta.dir);

      selected = resolution.resolveCompilerEntry(
        issuer,
        helperRuntimeFilename,
        helperRuntimeFilename,
      );
    }

    return selected.kind === "resolved" && matchesCapturedSource(selected) ? selected : undefined;
  } catch {
    return undefined;
  }
}

async function bundleGuard(
  artifact: NonNullable<ReturnType<typeof analyzeRouteModule>["artifact"]>,
  routeFilename: string,
  options: RouteBuildOptions,
): Promise<PublishedRouteGuard> {
  const runtimeModule = options.runtimeModule ?? "hesperia/internal/compiler-runtime";
  const routeIdentity = relative(resolvePath(options.root), resolvePath(routeFilename)).replaceAll(
    "\\",
    "/",
  );
  const token = digest(routeIdentity);
  const generatedRuntimeModule = `hesperia:compiler-runtime:${token}`;
  const emitted = emitRouteGuardArtifact(artifact, { runtimeModule, generatedRuntimeModule });
  const runtimeEntry = options.runtimeEntry;

  if (!options.resolution || !runtimeEntry) throw new Error("Compiler runtime was not captured.");

  const emittedModule = (filename: string) =>
    emitted.modules.find((module) => sourceKey(module.filename) === sourceKey(filename));

  const projectionResolution = {
    resolve(from: string, specifier: string) {
      if (specifier === generatedRuntimeModule && emittedModule(from) !== undefined)
        return options.resolution!.resolveCompilerEntry(from, specifier, runtimeEntry!.filename);

      return options.resolution!.resolve(from, specifier);
    },
  };
  const projectionDiagnostics = analyzeBrowserCapabilities(
    emitted.modules.map((module) => ({ filename: module.filename, source: module.code })),
    options.root,
    projectionResolution,
    [emitted.entryFilename],
  );
  const capabilityErrors = projectionDiagnostics.filter((item) => item.severity === "error");

  if (capabilityErrors.length > 0)
    throw new RouteCapabilityError(
      capabilityErrors.map((item) => mapCapabilityDiagnostic(item, emitted.modules, options)),
    );

  const moduleKeys = new Set(emitted.modules.map((item) => sourceKey(item.filename)));

  if (moduleKeys.size !== emitted.modules.length)
    throw new Error("Route guard emitted modules have ambiguous source identities.");

  const moduleIds = new Map(
    emitted.modules.map((item, index) => [
      item.filename,
      `hesperia-route-module:${token}:${index}`,
    ]),
  );
  const moduleById = new Map(emitted.modules.map((item) => [moduleIds.get(item.filename)!, item]));

  const compilerOrigin = (importer: string): boolean => {
    const module =
      moduleById.get(importer) ??
      emitted.modules.find((item) => sourceKey(item.filename) === sourceKey(importer));

    return module !== undefined;
  };

  const entryPoint = `hesperia-route-entry:${token}`;
  const entryModules = emitted.modules.filter(
    (item) => sourceKey(item.filename) === sourceKey(emitted.entryFilename),
  );

  if (entryModules.length !== 1)
    throw new Error(`Route guard entry ${emitted.entryFilename} is not uniquely emitted.`);

  const entryId = moduleIds.get(entryModules[0]!.filename);

  if (!entryId) throw new Error(`Route guard entry ${emitted.entryFilename} was not emitted.`);

  let entryAssociation: PublishedRouteGuardEntryAssociation | undefined;
  const callbacks: PublishedRouteGuardBuildOrigin["callbacks"][number][] = [];
  const observeResolution = (
    args: { readonly importer: string; readonly path: string; readonly namespace: string },
    selected: { readonly path: string; readonly namespace: "hesperia-route" | "hesperia-resolved" },
  ) => {
    callbacks.push(
      Object.freeze({
        kind: "resolve",
        from: args.importer,
        request: args.path,
        namespace: args.namespace,
        to: selected.path,
        targetNamespace: selected.namespace,
      }),
    );

    return selected;
  };
  const observeLoad = (filename: string, namespace: string, source: string) => {
    callbacks.push(
      Object.freeze({
        kind: "load",
        filename,
        namespace,
        source,
        sha256: digestBytes(new TextEncoder().encode(source)),
      }),
    );

    return { contents: source, loader: "js" as const };
  };

  const result = await Bun.build({
    entrypoints: [entryPoint],
    root: resolvePath(options.root),
    target: "browser",
    format: "esm",
    conditions: options.resolution ? [...options.resolution.activeConditions] : undefined,
    splitting: false,
    sourcemap: "external",
    metafile: true,
    naming: {
      entry: "assets/routes/guard-[hash].[ext]",
      chunk: "assets/routes/guard-chunk-[hash].[ext]",
      asset: "assets/routes/guard-asset-[name]-[hash].[ext]",
    },
    plugins: [
      {
        name: "hesperia-route-guard",

        setup(builder) {
          builder.onResolve(
            { filter: new RegExp(`^${escapeRegExp(generatedRuntimeModule)}$`, "u") },
            (args) => {
              if (!compilerOrigin(args.importer)) return undefined;

              if (!runtimeEntry) throw new Error("Compiler runtime was not captured.");

              return observeResolution(args, {
                path: runtimeEntry.filename,
                namespace: "hesperia-resolved",
              });
            },
          );

          builder.onResolve(
            { filter: new RegExp(`^${escapeRegExp(entryPoint)}$`, "u") },
            (args) => {
              if (args.path !== entryPoint)
                throw new Error("Route guard entry resolver received an unrelated virtual path.");

              const observed = Object.freeze({
                requestedEntryPoint: args.path,
                resolvedModuleId: entryId,
                namespace: "hesperia-route" as const,
              });

              if (
                entryAssociation &&
                (entryAssociation.requestedEntryPoint !== observed.requestedEntryPoint ||
                  entryAssociation.resolvedModuleId !== observed.resolvedModuleId ||
                  entryAssociation.namespace !== observed.namespace)
              )
                throw new Error("Route guard entry resolution produced conflicting bindings.");

              entryAssociation ??= observed;

              return observeResolution(args, {
                path: entryAssociation.resolvedModuleId,
                namespace: entryAssociation.namespace,
              });
            },
          );

          // Bun reports imports from plugin-loaded modules with the file namespace during
          // resolution, even though the containing module was loaded in our namespace.
          builder.onResolve({ filter: /^\.{1,2}\// }, (args) => {
            const importer = moduleById.get(args.importer);
            const resolved = importer?.imports.find(
              (item) => item.source === args.path,
            )?.resolvedFilename;
            const path = resolved ? moduleIds.get(resolved) : undefined;

            return path
              ? observeResolution(args, { path, namespace: "hesperia-route" })
              : undefined;
          });

          builder.onResolve({ filter: /.*/u }, (args) => {
            const resolver = options.resolution;

            if (!resolver || !args.importer) return undefined;

            const importerModule = moduleById.get(args.importer);
            const importer = importerModule?.filename ?? args.importer;

            if (
              args.path === generatedRuntimeModule &&
              runtimeEntry &&
              compilerOrigin(args.importer)
            )
              return observeResolution(args, {
                path: runtimeEntry.filename,
                namespace: "hesperia-resolved",
              });

            const projected = importerModule?.imports.find((item) => item.source === args.path);
            const projectedId = projected?.resolvedFilename
              ? moduleIds.get(projected.resolvedFilename)
              : undefined;

            if (projectedId)
              return observeResolution(args, { path: projectedId, namespace: "hesperia-route" });

            const resolved = resolver.resolve(importer, args.path);

            if (resolved.kind === "failure") throw new Error(resolved.message);

            const artifactId = moduleIds.get(resolved.filename);

            if (artifactId)
              return observeResolution(args, { path: artifactId, namespace: "hesperia-route" });

            return observeResolution(args, {
              path: resolved.filename,
              namespace: "hesperia-resolved",
            });
          });

          builder.onLoad({ filter: /.*/u, namespace: "hesperia-resolved" }, ({ path }) => {
            const captured = options.resolution?.capturedSources.find(
              (item) => sourceKey(item.filename) === sourceKey(path),
            );

            if (!captured) throw new Error(`Resolver did not capture module source: ${path}`);

            const extension = path.slice(path.lastIndexOf(".")).toLowerCase();

            if (extension === ".ts" || extension === ".tsx" || extension === ".mts")
              throw new Error(`Captured route dependency has no emitted browser artifact: ${path}`);

            return observeLoad(path, "hesperia-resolved", captured.source);
          });

          builder.onLoad(
            { filter: /^hesperia-route-module:/, namespace: "hesperia-route" },
            (args) => {
              const module = moduleById.get(args.path);

              return module ? observeLoad(args.path, "hesperia-route", module.code) : undefined;
            },
          );
        },
      },
    ],
  });

  if (!result.success) throw new Error(result.logs.map((item) => item.message).join("\n"));

  if (!entryAssociation)
    throw new Error("Route guard build did not resolve its requested virtual entrypoint.");

  const outputRecords = routeGuardOutputRecords(result, entryAssociation);
  const entryRecords = outputRecords.filter((item) => item.artifact.kind === "entry-point");

  if (entryRecords.length !== 1)
    throw new Error("Route guard bundle did not produce one uniquely associated entry output.");

  const outputRecord = entryRecords[0]!;
  const output = outputRecord.artifact;
  const sourceMapRecords = result.outputs.filter(
    (item) => item.kind === "sourcemap" && outputUrl(item.path) === `${outputRecord.outputUrl}.map`,
  );

  if (sourceMapRecords.length !== 1)
    throw new Error(
      "Route guard bundle did not produce one source map for its unique entry output.",
    );

  const sourceMapOutput = sourceMapRecords[0]!;

  const rawMapBytes = new Uint8Array(await sourceMapOutput.arrayBuffer());
  const rawMapText = new TextDecoder("utf-8", { fatal: true }).decode(rawMapBytes);
  const bundleMap = JSON.parse(rawMapText) as SourceMapInput;
  const moduleMaps = new Map(
    emitted.modules.map((item) => [moduleIds.get(item.filename)!, item.map]),
  );
  const map = stripSourcesContent(
    remapping(
      bundleMap,
      (source) => {
        const moduleId = source.startsWith("hesperia-route:")
          ? source.slice("hesperia-route:".length)
          : source;

        return (moduleMaps.get(moduleId) as SourceMapInput | undefined) ?? null;
      },
      {
        excludeContent: true,
      },
    ),
  );
  const outputPathname = outputUrl(output.path);
  const code = `${await output.text()}\n//# sourceMappingURL=${outputPathname.slice(outputPathname.lastIndexOf("/") + 1)}.map\n`;
  const outputs = await Promise.all(
    outputRecords.map(async (record) => {
      const bytes =
        record === outputRecord
          ? new TextEncoder().encode(code)
          : new Uint8Array(await record.artifact.arrayBuffer());
      const imports = Object.freeze(
        record.metadata.imports.map((item) => {
          const externalDescriptor = Object.getOwnPropertyDescriptor(item, "external");
          let external: boolean | undefined;

          if (externalDescriptor) {
            if (
              !Object.prototype.hasOwnProperty.call(externalDescriptor, "value") ||
              typeof externalDescriptor.value !== "boolean"
            )
              throw new Error(
                `Route guard output has an invalid external import flag: ${record.outputUrl}`,
              );

            external = externalDescriptor.value;
          }

          if (
            typeof item.path !== "string" ||
            typeof item.kind !== "string" ||
            !item.path ||
            !item.kind
          )
            throw new Error(
              `Route guard output has an invalid import observation: ${record.outputUrl}`,
            );

          return Object.freeze({
            from: record.outputUrl,
            path: item.path,
            kind: item.kind,
            ...(external === undefined ? {} : { external }),
          });
        }),
      );

      return Object.freeze({
        outputUrl: record.outputUrl,
        artifactPath: record.artifact.path,
        metadataPath: record.metadataPath,
        kind: record.artifact.kind,
        mediaType: record.artifact.type,
        sha256: digestBytes(bytes),
        bytes,
        imports,
        ...(record.metadata.entryPoint === undefined
          ? {}
          : { entryPoint: record.metadata.entryPoint }),
      });
    }),
  );

  const guard: PublishedRouteGuard = {
    routeFilename,
    outputUrl: outputPathname,
    code,
    map,
    entryAssociation,
    outputs: Object.freeze(outputs),
  };
  const origin: PublishedRouteGuardBuildOrigin = Object.freeze({
    artifact,
    emission: emitted,
    buildResult: result,
    entryArtifact: output,
    rawMapArtifact: sourceMapOutput,
    rawMapBytes,
    rawMapText,
    composedMap: map,
    resolver: options.resolution!,
    runtimeEntry: runtimeEntry!,
    runtimeSpecifier: generatedRuntimeModule,
    moduleIds: Object.freeze([...moduleIds].map((row) => Object.freeze(row))),
    callbacks: Object.freeze(callbacks),
  });
  const mapSnapshot = JSON.stringify(map);
  const emissionSnapshot = JSON.stringify(emitted);
  const artifactSnapshot = JSON.stringify(artifact);
  const rawMapSnapshot = rawMapBytes.slice();
  const outputSnapshots = outputs.map((item) => ({
    item,
    bytes: item.bytes.slice(),
  }));
  const buildOutputs = [...result.outputs];
  const metadataSnapshot = JSON.stringify(result.metafile);
  const producerSnapshot = JSON.stringify({
    runtimeEntry: origin.runtimeEntry,
    runtimeSpecifier: origin.runtimeSpecifier,
    moduleIds: origin.moduleIds,
    callbacks: origin.callbacks,
  });

  publishedRouteGuardOrigins.set(guard, {
    origin,
    isCurrent: () => {
      try {
        return (
          guard.routeFilename === routeFilename &&
          guard.outputUrl === outputPathname &&
          guard.code === code &&
          guard.map === map &&
          guard.entryAssociation === entryAssociation &&
          guard.outputs === outputs &&
          guard.outputs.length === outputSnapshots.length &&
          JSON.stringify(map) === mapSnapshot &&
          JSON.stringify(emitted) === emissionSnapshot &&
          JSON.stringify(artifact) === artifactSnapshot &&
          JSON.stringify(result.metafile) === metadataSnapshot &&
          JSON.stringify({
            runtimeEntry: origin.runtimeEntry,
            runtimeSpecifier: origin.runtimeSpecifier,
            moduleIds: origin.moduleIds,
            callbacks: origin.callbacks,
          }) === producerSnapshot &&
          result.outputs.length === buildOutputs.length &&
          result.outputs.every((item, index) => item === buildOutputs[index]) &&
          rawMapBytes.length === rawMapSnapshot.length &&
          rawMapBytes.every((byte, index) => byte === rawMapSnapshot[index]) &&
          outputSnapshots.every(
            ({ item, bytes }, index) =>
              guard.outputs[index] === item &&
              item.bytes.length === bytes.length &&
              item.bytes.every((byte, offset) => byte === bytes[offset]),
          )
        );
      } catch {
        return false;
      }
    },
  });

  return guard;
}

function routeGuardOutputRecords(
  result: Bun.BuildOutput,
  entryAssociation: PublishedRouteGuardEntryAssociation,
): readonly {
  readonly artifact: Bun.BuildArtifact;
  readonly outputUrl: string;
  readonly metadataPath: string;
  readonly metadata: RouteGuardMetafileOutput;
}[] {
  const metadata = result.metafile?.outputs;

  if (!metadata) throw new Error("Route guard bundle did not produce final output metadata.");

  if (
    entryAssociation.namespace !== "hesperia-route" ||
    entryAssociation.requestedEntryPoint.length === 0 ||
    entryAssociation.resolvedModuleId.length === 0
  )
    throw new Error("Route guard has no exact virtual-entry resolution binding.");

  const artifactsByUrl = new Map<string, Bun.BuildArtifact>();
  const sourceMapUrls = new Set(
    result.outputs
      .filter((artifact) => artifact.kind === "sourcemap")
      .map((artifact) => outputUrl(artifact.path)),
  );

  for (const artifact of result.outputs.filter((item) => item.kind !== "sourcemap")) {
    const key = outputUrl(artifact.path);

    if (artifactsByUrl.has(key))
      throw new Error(`Route guard bundle produced ambiguous output paths for ${key}.`);

    artifactsByUrl.set(key, artifact);
  }

  const metadataByUrl = new Map<
    string,
    { readonly path: string; readonly metadata: RouteGuardMetafileOutput }
  >();

  for (const [path, item] of Object.entries(metadata)) {
    const key = outputUrl(path);

    if (sourceMapUrls.has(key)) continue;

    if (metadataByUrl.has(key))
      throw new Error(`Route guard metafile produced ambiguous output paths for ${key}.`);

    metadataByUrl.set(key, { path, metadata: item });
  }

  if (artifactsByUrl.size === 0 || artifactsByUrl.size !== metadataByUrl.size)
    throw new Error("Route guard artifacts do not match the complete metafile output population.");

  const records = [...artifactsByUrl].map(([key, artifact]) => {
    const row = metadataByUrl.get(key);

    if (!row) throw new Error(`Route guard output has no matching metafile row: ${key}.`);

    return {
      artifact,
      outputUrl: key,
      metadataPath: row.path,
      metadata: row.metadata,
    };
  });
  const unmatchedMetadata = [...metadataByUrl.keys()].some((key) => !artifactsByUrl.has(key));
  const metadataEntries = records.filter((item) => item.metadata.entryPoint !== undefined);
  const artifactEntries = records.filter((item) => item.artifact.kind === "entry-point");
  const metadataEntryPoint = metadataEntries[0]?.metadata.entryPoint;
  const expectedEntryPoint = `${entryAssociation.namespace}:${entryAssociation.resolvedModuleId}`;

  if (
    unmatchedMetadata ||
    metadataEntries.length !== 1 ||
    artifactEntries.length !== 1 ||
    metadataEntries[0]!.outputUrl !== artifactEntries[0]!.outputUrl ||
    metadataEntryPoint !== expectedEntryPoint
  )
    throw new Error("Route guard bundle has no unique entry-to-metafile association.");

  for (const record of records) {
    if (!Array.isArray(record.metadata.imports))
      throw new Error(`Route guard output has no final import observations: ${record.outputUrl}.`);
  }

  return Object.freeze(records);
}

function mapCapabilityDiagnostic(
  diagnostic: CapabilityDiagnostic,
  emitted: readonly { filename: string; code: string; map?: unknown }[],
  options: RouteBuildOptions,
): RouteDiagnostic {
  const module = emitted.find(
    (item) => sourceKey(item.filename) === sourceKey(diagnostic.filename),
  );
  const span = diagnostic.span;

  if (!module?.map || !span) return diagnostic;

  const trace = new TraceMap(module.map as SourceMapInput);
  const start = originalPositionFor(trace, offsetPosition(module.code, span.start));
  const end = originalPositionFor(trace, offsetPosition(module.code, span.end));

  if (!start.source || start.line == null || start.column == null) return diagnostic;

  const sourceFilename = resolvePath(dirname(module.filename), start.source);
  const source = options.resolution?.capturedSources.find(
    (item) => sourceKey(item.filename) === sourceKey(sourceFilename),
  )?.source;
  const mappedStart = source ? positionOffset(source, start.line, start.column) : span.start;
  const mappedEnd =
    source && end.source === start.source && end.line != null && end.column != null
      ? positionOffset(source, end.line, end.column)
      : mappedStart;

  return {
    ...diagnostic,
    filename: sourceFilename,
    span: { start: mappedStart, end: Math.max(mappedStart, mappedEnd) },
  };
}

function offsetPosition(source: string, offset: number): { line: number; column: number } {
  const prefix = source.slice(0, Math.max(0, Math.min(offset, source.length)));
  const lines = prefix.split(/\r?\n/u);

  return { line: lines.length, column: lines.at(-1)?.length ?? 0 };
}

function positionOffset(source: string, line: number, column: number): number {
  let offset = 0;
  let currentLine = 1;

  while (currentLine < line) {
    const newline = source.indexOf("\n", offset);

    if (newline < 0) return source.length;

    offset = newline + 1;
    currentLine += 1;
  }

  const lineEnd = source.indexOf("\n", offset);
  const limit = lineEnd < 0 ? source.length : lineEnd;

  return Math.min(limit, offset + Math.max(0, column));
}

function stripSourcesContent(value: unknown): PublishedSourceMap {
  if (!value || typeof value !== "object")
    throw new Error("Route guard bundle produced an invalid source map.");

  const map = { ...(value as PublishedSourceMap), sourcesContent: undefined };

  delete (map as { sourcesContent?: readonly (string | null)[] }).sourcesContent;
  return map;
}

function outputUrl(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const segments = normalized.split("/");
  const assetMarkers = segments.flatMap((segment, index) =>
    segment === "assets" && segments[index + 1] === "routes" ? [index] : [],
  );

  if (assetMarkers.length !== 1)
    throw new Error(`Route guard output path has no unique assets/routes directory: ${path}.`);

  const assetSegments = segments.slice(assetMarkers[0]!);

  if (
    assetSegments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.includes("?") ||
        segment.includes("#") ||
        // This path check intentionally rejects C0 controls and DEL.
        // oxlint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f]/u.test(segment),
    )
  )
    throw new Error(`Route guard output path is not a canonical asset path: ${path}.`);

  return `/${assetSegments.join("/")}`;
}

function digest(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex").slice(0, 16);
}

function digestBytes(value: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
