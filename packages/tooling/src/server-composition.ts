import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  checkedRenderPair,
  type CheckedRenderPair,
  type NativeModuleResolutionSnapshot,
  type PreparedNativeImportEdge,
  type ProjectCompilation,
  type VirtualModule,
} from "@hesperia/compiler/tooling";
import type { RouteManifest, RouteNode } from "hesperia/routing";
import type { ConcreteRoutePlan } from "@hesperia/hosting";
import type {
  FilesystemStaticBootstrapPlanV1,
  FilesystemStaticBuildPopulationV1,
  FilesystemStaticCompositionPlanV1,
  StaticSelectionPagePlanV1,
} from "@hesperia/hosting/internal";
import type { bootstrapFilesystemResume, CompiledProjectPolicy } from "hesperia/runtime";
import type { RouteHeaderArtifact, RouteHeaderArtifactInput } from "./route-request-artifact.ts";
import type { RouteLoadArtifact } from "./route-load-artifact.ts";
import {
  createFilesystemStaticRowPlanSource,
  type FilesystemStaticRowPlanProgramV1,
} from "./static-row-source.ts";
import { captureStaticIdentityGraphV1, type StaticIdentityGraphV1 } from "./static-instances.ts";
import { sourceKey } from "./utils.ts";

type FilesystemResumePlan = Parameters<typeof bootstrapFilesystemResume>[1]["plan"];

interface CompositionRoleSource {
  readonly routeNodeId: string;
  readonly filename: string;
}

/** Final entry plus its literal relative bridge, both captured in the native module closure. */
export interface FilesystemServerEntrySources extends VirtualModule {
  /** Exact relative private capture path used by the native loader. */
  readonly artifactPath: string;
  readonly nativeOwnerBridge: VirtualModule;
  /** Exact relative private capture path imported by the entry wrapper. */
  readonly nativeOwnerBridgeArtifactPath: string;
}

export const filesystemServerEntryArtifactPath = "entry.mjs";
export const filesystemNativeOwnerBridgeArtifactPath = "__hesperia_native_owner_v1.mjs";
export const filesystemNativeBootstrapPrefix = "__hesperia_native_bootstrap_v1";
export const filesystemServerPlansArtifactPath = "server-plans.mjs";

/** Fixed private path used by the generated static bootstrap-plan module. */
export const filesystemStaticPlansArtifactPath = "static-plans.mjs";

/** Fixed private path for the requestless static native entry. */
export const filesystemStaticServerEntryArtifactPath = "static-entry.mjs";

/** Fixed private path for the row-independent static entries native entry. */
export const filesystemStaticEntriesEntryArtifactPath = "static-entries-entry.mjs";
export const filesystemStaticProviderFactoryArtifactPath = "static-provider-input-factory.mjs";
export const filesystemStaticProviderPlansArtifactPath = "static-provider-plans.mjs";
export const filesystemStaticProviderNativeBridgeArtifactPath =
  "static-provider-native-owner-v1.mjs";

/** Route-unique pre-row entry source plus the shared Native bridge source. */
export interface FilesystemStaticEntriesEntrySources extends VirtualModule {
  /** Exact relative private capture path used by the entries loader. */
  readonly artifactPath: string;
  /** Actual bridge source retained in the same native module closure. */
  readonly nativeOwnerBridge: VirtualModule;
  /** Exact relative private capture path imported by the entries wrapper. */
  readonly nativeOwnerBridgeArtifactPath: string;
}

/** Final static entry plus its literal relative native-owner bridge. */
export interface FilesystemStaticServerEntrySources extends VirtualModule {
  /** Exact relative private capture path used by the static loader. */
  readonly artifactPath: string;
  /** Actual bridge source retained in the same native module closure. */
  readonly nativeOwnerBridge: VirtualModule;
  /** Exact relative private capture path imported by the entry wrapper. */
  readonly nativeOwnerBridgeArtifactPath: string;
}

/** Primary module and capture-relative artifact path for one static plan population. */
export interface FilesystemStaticPlansSource extends VirtualModule {
  /** Exact path placed in the private native artifact map. */
  readonly artifactPath: string;
}

/** Exact STATIC-role plan module used by the configured per-owner factory. */
export interface FilesystemStaticProviderPlansSource extends VirtualModule {
  readonly artifactPath: typeof filesystemStaticProviderPlansArtifactPath;
}

/** Final static row-plan module and the exact graph tuples serialized from its input values. */
export interface FilesystemStaticRowPlansSource
  extends FilesystemStaticPlansSource, FilesystemStaticRowPlanProgramV1 {}

/** Finite plan module plus its immutable, zero-to-many route roster. */
export interface FilesystemStaticBuildPlansSource extends FilesystemStaticRowPlansSource {
  readonly population: FilesystemStaticBuildPopulationV1;
  readonly populationGraph: StaticIdentityGraphV1;
}

export interface FilesystemServerPlansSource extends VirtualModule {
  readonly artifactPath: string;
}

export interface FilesystemResumeEntrySource extends VirtualModule {
  readonly assetPath: string;
}

/** One actual module from the paired resume compiler results. */
export interface FilesystemStaticQualificationModule {
  /** Actual module identity retained by its checked resume descriptors. */
  readonly moduleId: string;
  /** Export name of the actual paired module's descriptor array. */
  readonly descriptors: string;
  /** Optional export name of the actual paired module's component definitions. */
  readonly definitions?: string;
}

/** Input for one private qualification root over actual paired resume modules. */
export interface FilesystemStaticQualificationInput {
  /** Captured project root used for the generated qualification source. */
  readonly root: string;
  /** Stable lowercase hexadecimal identity for this route's qualification root. */
  readonly token: string;
  /** Actual descriptor and optional definition exports from the paired compiler result. */
  readonly descriptorModules: readonly FilesystemStaticQualificationModule[];
}

/** Private static qualification root for the paired server and resume closures. */
export interface FilesystemStaticQualificationSource extends VirtualModule {
  /** Private capture-relative qualification key; it is not a public asset URL. */
  readonly assetPath: string;
}

/** @internal Component-bearing origins and actual eager role roots from the original paired plans. */
export interface FilesystemServerDescriptorModule {
  /** Canonical source filename from the paired compilation. */
  readonly filename: string;
  /** Original render-plan module identity. */
  readonly moduleId: string;
  /** Original SERVER descriptor array export. */
  readonly descriptors: string;
  /** Full original component population, including private components. */
  readonly componentIds: readonly string[];
  /** Only actual filesystem role roots are imported by the composition. */
  readonly namespaceRoot: boolean;
}

/**
 * Name the live descriptor binding without reading its value.
 * @param moduleId Original absolute render-plan module identity.
 * @returns Deterministic correlation name checked against original export bindings by native emission.
 * @throws TypeError when the module identity is not a nonempty string.
 */
export function filesystemServerDescriptorAlias(moduleId: string): string {
  if (typeof moduleId !== "string" || !moduleId)
    throw new TypeError("A descriptor alias requires its original module identity");

  return "__hesperiaServerDescriptors_" + createHash("sha256").update(moduleId).digest("hex");
}

/** @internal Exact source import facts used to select lazy modules without importing them early. */
export interface CapturedNativeImportV1 {
  /** Canonical importer path from the same native resolver snapshot. */
  readonly importer: string;
  /** Digest of the exact source bytes that declared this edge. */
  readonly sourceDigest: string;
  /** Literal request retained by the native source walk. */
  readonly specifier: string;
  /** Source syntax kind; dynamic remains lazy during generated composition. */
  readonly kind: "static" | "re-export" | "dynamic";
  /** Exact imported-name to importer-export-name mappings for named re-exports. */
  readonly reExports?: readonly { readonly imported: string; readonly exported: string }[];
  /** Whether a star re-export exposes same-named nondefault module exports. */
  readonly exportAll?: boolean;
}

/** Primary checking source and the actual authored roles it composes. */
export interface FilesystemCompositionSource extends VirtualModule {
  /** Exact selected scanner identity. */
  readonly routeId: string;
  /** Finite selected role kind for this checked route identity. */
  readonly view: "page" | "not-found";
  /** Authored application declaration selected for the document. */
  readonly application: string;
  /** Actual root-to-leaf layout declarations, without invented component identities. */
  readonly layouts: readonly CompositionRoleSource[];
  /** Actual terminal view source; this is +not-found when view is not-found. */
  readonly page: CompositionRoleSource;
  /** Actual root-to-leaf error declarations, including nodes without layouts. */
  readonly errors: readonly CompositionRoleSource[];
  /** Nearest actual loading declaration on the matched route chain, if present. */
  readonly loading?: CompositionRoleSource;
  /** @internal Paired component populations; final source digests belong to native emission capture. */
  readonly serverDescriptorModules?: readonly FilesystemServerDescriptorModule[];
}

/** Actual route composition module selected by the static plan. */
export type FilesystemStaticCompositionSource = FilesystemCompositionSource;

/** Primary generated input factory for checked static page compositions. */
export type FilesystemStaticInputSource = VirtualModule & {
  readonly routeHeaderCapture?: FilesystemStaticRouteHeaderCaptureV1;
  readonly staticLoadCapture?: FilesystemStaticLoadCaptureV1;
};

/** Finite static input factory for every selected page in one build population. */
export type FilesystemStaticBuildInputSource = VirtualModule & {
  readonly routeHeaderCapture?: FilesystemStaticRouteHeaderCaptureV1;
  readonly staticLoadCapture?: FilesystemStaticLoadCaptureV1;
};

/** Same-pass compiler header projections and route layers retained for static readback proof. */
export interface FilesystemStaticRouteHeaderCaptureV1 {
  /** Capture format version. */
  readonly version: 1;
  /** Compiler-projected literal header modules imported by the static input factory. */
  readonly artifacts: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly moduleFilename: string;
    readonly projection: Extract<
      NonNullable<RouteHeaderArtifactInput["projection"]>,
      { readonly kind: "literal" }
    >;
  }[];
  /** Static page header layers in selected page-roster order. */
  readonly programs: readonly {
    readonly routeId: string;
    readonly layerRouteIds: readonly string[];
  }[];
}

/** One actual checked static loader result from the STATIC route mode. */
export interface FilesystemStaticLoadCheckV1 {
  readonly routeId: string;
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly mode: "static";
  readonly kind: "callable" | "absent";
}

/** Exact root-to-page requestless loader identities selected for one SSG page. */
export interface FilesystemStaticLoadProgramInputV1 {
  readonly routeId: string;
  readonly actionRouteIds: readonly string[];
  readonly literalTags: readonly string[];
  readonly literalTagLayers: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
    readonly projection:
      | { readonly version: 1; readonly kind: "none" }
      | { readonly version: 1; readonly kind: "literal"; readonly tags: readonly string[] };
  }[];
}

/** STATIC checked actions, programs and checker outcomes for static input generation. */
export interface FilesystemStaticLoadsInputV1 {
  readonly mode: "static";
  readonly artifacts: readonly FilesystemStaticLoadArtifactV1[];
  readonly programs: readonly FilesystemStaticLoadProgramInputV1[];
}

/** Same-pass STATIC checker and artifact witness retained for Native readback proof. */
export interface FilesystemStaticLoadCaptureV1 extends Omit<
  FilesystemStaticLoadsInputV1,
  "artifacts"
> {
  readonly version: 1;
  readonly artifacts: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
    readonly moduleFilename: string;
  }[];
}

/** One checked requestless route loader emitted under the STATIC role. */
export interface FilesystemStaticLoadArtifactV1 {
  readonly routeId: string;
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly module: VirtualModule;
}

/** Row-independent source facts consumed by the STATIC provider input generator. */
export interface FilesystemStaticProviderRouteSourceV1 {
  readonly selectionPlan: Omit<StaticSelectionPagePlanV1, "inputsDeclaration">;
  readonly compositionPlan: Omit<FilesystemStaticCompositionPlanV1, "logicalPathname">;
  readonly compositionFilename: string;
  readonly inputsDeclarationFilename?: string;
  readonly staticLoadRouteIds: readonly string[];
  readonly literalTags: readonly string[];
  readonly literalTagLayers: FilesystemStaticLoadProgramInputV1["literalTagLayers"];
}

/** Source selection emitted for the exact STATIC-role provider input factory. */
export interface FilesystemStaticProviderFactorySelectionV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly factory: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly artifactPath: string;
    readonly exportName: "__hesperia_create_static_provider_entry_input_v1";
  };
  readonly plans: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly exportName: "staticProviderPlans";
  };
}

/** Exact generated STATIC-role factory module and its source selections. */
export interface FilesystemStaticProviderFactorySource extends VirtualModule {
  readonly artifactPath: string;
  readonly plans: VirtualModule & { readonly artifactPath: string };
  readonly nativeGraphBridge: VirtualModule;
  readonly nativeGraphBridgeArtifactPath: typeof filesystemStaticProviderNativeBridgeArtifactPath;
  readonly nativeGraphBridgeSpecifier: string;
  readonly selection: FilesystemStaticProviderFactorySelectionV1;
}

interface FilesystemRequestSourceInputs {
  /** Select the fixed captured first-party producer; this field grants no execution authority. */
  readonly configuredRequestPreflight?: "vercel";
  readonly routeHeaderArtifacts: readonly RouteHeaderArtifact[];
  readonly routeHeaderPrograms: readonly {
    readonly view: "page" | "not-found";
    readonly routeId: string;
    readonly layerRouteIds: readonly string[];
  }[];
  readonly routeLoadArtifacts: readonly RouteLoadArtifact[];
  readonly staticPageSelections?: readonly {
    readonly routeId: string;
    readonly projection: Extract<ConcreteRoutePlan, { readonly producer: "ssg" }>;
  }[];
  readonly routeLoadPrograms?: readonly {
    readonly view: "page" | "not-found";
    readonly routeId: string;
    readonly actionRouteIds: readonly string[];
  }[];
  /** Exact scanner views selected for browser mounting without a document renderer. */
  readonly routeDataOnlyViews?: readonly {
    readonly view: "page" | "not-found";
    readonly routeId: string;
  }[];
  readonly maxBoundaryCount: number;
}

/** @internal Validate selectors from the captured paired SERVER compilation. */
function snapshotServerDescriptorModules(
  modules: readonly FilesystemServerDescriptorModule[] | undefined,
): readonly FilesystemServerDescriptorModule[] | undefined {
  if (modules === undefined) return undefined;
  const identities = new Set<string>();

  return Object.freeze(
    modules.map((module) => {
      if (
        !isAbsolute(module.filename) ||
        module.moduleId !== module.filename ||
        !/^[$A-Z_a-z][$\w]*$/u.test(module.descriptors) ||
        typeof module.namespaceRoot !== "boolean" ||
        !Array.isArray(module.componentIds) ||
        identities.has(sourceKey(module.filename))
      )
        throw new TypeError("A SERVER descriptor origin lost its original pair identity");

      identities.add(sourceKey(module.filename));
      const ids = new Set<string>();
      const componentIds = Object.freeze(
        module.componentIds.map((id) => {
          if (typeof id !== "string" || !id || ids.has(id))
            throw new TypeError("A SERVER descriptor origin repeats a component identity");

          ids.add(id);
          return id;
        }),
      );

      return Object.freeze({
        filename: module.filename,
        moduleId: module.moduleId,
        descriptors: module.descriptors,
        componentIds,
        namespaceRoot: module.namespaceRoot,
      });
    }),
  );
}

function serverDescriptorSourceProjection(
  modules: readonly FilesystemServerDescriptorModule[] | undefined,
  specifier: (target: string) => string,
): {
  readonly imports: string;
  readonly declarations: string;
  readonly sourceModulesDeclaration: string;
  readonly sourceModulesProperty: string;
} {
  if (!modules?.length)
    return {
      imports: "",
      declarations: "",
      sourceModulesDeclaration: "",
      sourceModulesProperty: "",
    };

  const roots = modules.filter((module) => module.namespaceRoot);
  const names = roots.map((_module, index) => "__hesperiaServerRoot" + index);
  const imports = roots.map(
    (module, index) =>
      "import * as " + names[index] + " from " + JSON.stringify(specifier(module.filename)) + ";",
  );
  const aliases = modules.map((module) => filesystemServerDescriptorAlias(module.moduleId));
  const declarations = [
    "const __hesperiaServerAliases = " + JSON.stringify(aliases) + ";",
    "const __hesperiaServerNamespaces = Object.freeze([" +
      names.join(", ") +
      "].map((namespace) => {",
    "  const source = namespace as Readonly<Record<string, unknown>>;",
    "  return Object.freeze(Object.fromEntries(__hesperiaServerAliases.flatMap((alias) =>",
    "    Object.prototype.hasOwnProperty.call(source, alias) ? [[alias, source[alias]] as const] : [],",
    "  )));",
    "}));",
  ].join("\n");
  const inputs = modules.map(
    (module) =>
      "Object.freeze({ moduleId: " +
      JSON.stringify(module.moduleId) +
      ", componentIds: Object.freeze(" +
      JSON.stringify(module.componentIds) +
      ")" +
      ", descriptorExport: " +
      JSON.stringify(filesystemServerDescriptorAlias(module.moduleId)) +
      ", namespaces: __hesperiaServerNamespaces })",
  );

  return {
    imports: imports.join("\n"),
    declarations,
    sourceModulesDeclaration:
      "const __hesperiaServerSources = Object.freeze([" + inputs.join(", ") + "]);",
    sourceModulesProperty: "sourceModules: __hesperiaServerSources,",
  };
}

/**
 * Generate one checked composition for an actual selected page or not-found view.
 * @param root Captured project root.
 * @param manifest Actual scanner manifest.
 * @param route Actual scanner route node that declares the selected view.
 * @param serverDescriptorModules Original paired descriptor origins; only actual role roots are imported.
 * @param view Selected page or not-found view; omitted legacy calls select page.
 * @returns Primary source that imports actual roles and retains their original root namespaces.
 * @throws TypeError for an unselected route view or an invalid captured role population.
 */
export function createFilesystemCompositionSource(
  root: string,
  manifest: RouteManifest,
  route: RouteNode,
  serverDescriptorModules?: readonly FilesystemServerDescriptorModule[],
  view: "page" | "not-found" = "page",
): FilesystemCompositionSource {
  if (view !== "page" && view !== "not-found")
    throw new TypeError("A server composition requires a finite view identity");

  const terminalFilename = route.files[view === "page" ? "page" : "notFound"];

  if (!terminalFilename || (view === "page" && !manifest.routes.includes(route)))
    throw new TypeError("A server composition requires an actual selected route view");

  const find = (
    node: RouteNode,
    ancestors: readonly RouteNode[],
  ): readonly RouteNode[] | undefined => {
    const chain = [...ancestors, node];

    if (node === route) return chain;

    for (const child of node.children) {
      const found = find(child, chain);

      if (found) return found;
    }

    return undefined;
  };
  const chain = find(manifest.root, []);

  if (!chain) throw new TypeError("The selected server view is outside its captured route tree");

  const application = join(root, "app.tsx");
  const layouts = chain.flatMap((node) =>
    node.files.layout ? [{ routeNodeId: node.id, filename: node.files.layout }] : [],
  );
  const page = { routeNodeId: route.id, filename: terminalFilename };
  const errors = chain.flatMap((node) =>
    node.files.error ? [{ routeNodeId: node.id, filename: node.files.error }] : [],
  );
  const loadingNode = chain
    .slice()
    .reverse()
    .find((node) => node.files.loading);
  const loading = loadingNode?.files.loading
    ? { routeNodeId: loadingNode.id, filename: loadingNode.files.loading }
    : undefined;
  const capturedServerDescriptorModules = snapshotServerDescriptorModules(serverDescriptorModules);
  const viewRouteKey = JSON.stringify([view, route.id]);
  const token = createHash("sha256").update(viewRouteKey).digest("hex").slice(0, 24);
  const filename = join(root, ".hesperia", "generated", "route-compositions", token + ".ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : `./${path}`;
  };
  const layoutImports = layouts.map(
    (layout, index) =>
      "import Layout" + index + " from " + JSON.stringify(specifier(layout.filename)) + ";",
  );
  const pageImport = "import Page from " + JSON.stringify(specifier(page.filename)) + ";";
  const loadingImport = loading
    ? "import Loading from " + JSON.stringify(specifier(loading.filename)) + ";"
    : undefined;
  const errorImports = errors.map(
    (error, index) =>
      "import Error" + index + " from " + JSON.stringify(specifier(error.filename)) + ";",
  );
  const descriptorProjection = serverDescriptorSourceProjection(
    capturedServerDescriptorModules,
    specifier,
  );
  const layoutBindings = layouts.flatMap((layout, index) => {
    const name = "layout" + index;

    return [
      "const " + name + " = plan.composition.layouts[" + index + "];",
      "if (!" +
        name +
        " || " +
        name +
        ".routeNodeId !== " +
        JSON.stringify(layout.routeNodeId) +
        ') throw new Error("The checked layout plan does not match its captured route");',
    ];
  });
  const layoutInputs = layouts.map(
    (_layout, index) =>
      "{ ...layout" + index + ", definition: Layout" + index + ", props: () => ({}) }",
  );
  const loadingBindings = loading
    ? [
        "const loading = plan.composition.loading;",
        "if (!loading || loading.routeNodeId !== " +
          JSON.stringify(loading.routeNodeId) +
          ' ) throw new Error("The checked loading plan does not match its captured route");',
      ]
    : [];
  const errorBindings = [
    "const planErrors = plan.composition.errors ?? [];",
    "if (planErrors.length !== " +
      errors.length +
      ') throw new TypeError("The checked error plan has an incomplete role population");',
    ...errors.map(
      (error, index) =>
        "if (!planErrors[" +
        index +
        "] || planErrors[" +
        index +
        "].routeNodeId !== " +
        JSON.stringify(error.routeNodeId) +
        ') throw new TypeError("The checked error role does not match its captured route");',
    ),
  ];
  const errorInputs = errors.map(
    (_error, index) => "{ ...planErrors[" + index + "], definition: Error" + index + " }",
  );
  const loadingInput = loading
    ? "loading: { moduleId: loading.moduleId, componentId: loading.componentId, definition: Loading },"
    : undefined;
  const roleBindings = [...layoutBindings, ...loadingBindings, ...errorBindings];
  const source = [
    "import App from " + JSON.stringify(specifier(application)) + ";",
    pageImport,
    ...layoutImports,
    ...(loadingImport ? [loadingImport] : []),
    ...errorImports,
    ...descriptorProjection.imports.split(String.fromCharCode(10)).filter(Boolean),
    'import { renderFilesystemComposition, renderServerComponent } from "hesperia/runtime";',
    'import type { bootstrapFilesystemResume, ServerRenderSession } from "hesperia/runtime";',
    "",
    'type Plan = Parameters<typeof bootstrapFilesystemResume>[1]["plan"];',
    'type RequestInputs = NonNullable<Parameters<typeof renderFilesystemComposition>[1]["request"]>;',
    'type ClosureBindings = Parameters<typeof renderFilesystemComposition>[1]["closureBindings"];',
    'type RouteLoadValues = Parameters<typeof renderFilesystemComposition>[1]["routeLoadValues"];',
    'type RouteFailure = Parameters<typeof renderFilesystemComposition>[1]["routeFailure"];',
    "",
    "export async function renderComposition(",
    "  session: ServerRenderSession,",
    "  plan: Plan,",
    "  request: RequestInputs,",
    "  signal: AbortSignal,",
    "  closureBindings: ClosureBindings,",
    "  routeLoadValues: RouteLoadValues,",
    "  routeFailure?: RouteFailure,",
    ") {",
    '  if ((plan.view ?? "page") !== ' +
      JSON.stringify(view) +
      " || plan.routePlan.routeId !== " +
      JSON.stringify(route.id) +
      " || plan.composition.page.routeNodeId !== " +
      JSON.stringify(route.id) +
      " || plan.composition.layouts.length !== " +
      layouts.length +
      ")",
    '    throw new Error("The generated composition does not match its captured route view");',
    ...roleBindings.map((line) => "  " + line),
    ...descriptorProjection.declarations
      .split(String.fromCharCode(10))
      .filter(Boolean)
      .map((line) => "  " + line),
    ...(descriptorProjection.sourceModulesDeclaration
      ? descriptorProjection.sourceModulesDeclaration
          .split(String.fromCharCode(10))
          .map((line) => "  " + line)
      : []),
    "  const composed = renderFilesystemComposition(session, {",
    "    buildIdentity: plan.buildIdentity,",
    "    renderIdentity: plan.renderIdentity,",
    "    request,",
    "    closureBindings,",
    "    routeLoadValues,",
    "    ...(routeFailure === undefined ? {} : { routeFailure }),",
    "    requestSignal: signal,",
    '    view: plan.view ?? "page",',
    ...(descriptorProjection.sourceModulesProperty
      ? ["    " + descriptorProjection.sourceModulesProperty]
      : []),
    "    application: { ...plan.composition.application, definition: App },",
    "    layouts: [" + layoutInputs.join(", ") + "],",
    "    page: { ...plan.composition.page, definition: Page, props: () => ({})," +
      (loadingInput ? " " + loadingInput : "") +
      " },",
    "    errors: [" + errorInputs.join(", ") + "],",
    "    ...(plan.composition.styleCompositionId === undefined ? {} : { styleCompositionId: plan.composition.styleCompositionId }),",
    "  });",
    '  if ("kind" in composed && composed.kind === "failure") return composed;',
    "  const output = await renderServerComponent(session, App, { children: composed.routeOutlet });",
    "  return { output, composition: composed.authority, prepareSourcePopulationCheck: composed.prepareSourcePopulationCheck, ...(composed.status === undefined ? {} : { status: composed.status }) };",
    "}",
    "",
  ].join("\n");

  return Object.freeze({
    filename,
    source,
    routeId: route.id,
    view,
    application,
    layouts: Object.freeze(layouts.map((layout) => Object.freeze(layout))),
    page: Object.freeze(page),
    errors: Object.freeze(errors.map((error) => Object.freeze(error))),
    ...(loading ? { loading: Object.freeze(loading) } : {}),
    ...(capturedServerDescriptorModules === undefined
      ? {}
      : { serverDescriptorModules: capturedServerDescriptorModules }),
  });
}
/**
 * Generate the actual static route composition for one scanner-selected page.
 *
 * The generated renderer keeps the six Hosting arguments intact and passes the canonical relative
 * route request, plain inputs, and runtime-minted execution context into the static frame.
 *
 * @param root - Captured application root.
 * @param manifest - The exact scanner manifest used for static route selection.
 * @param route - One actual page object in that manifest.
 * @param serverDescriptorModules - Original paired component origins; only actual role namespace roots are imported.
 * @returns A primary composition module importing its actual application and page roles.
 * @throws TypeError if the page is unselected or has an unsupported route error boundary.
 */
export function createFilesystemStaticCompositionSource(
  root: string,
  manifest: RouteManifest,
  route: RouteNode,
  serverDescriptorModules?: readonly FilesystemServerDescriptorModule[],
): FilesystemStaticCompositionSource {
  const composition = createFilesystemCompositionSource(
    root,
    manifest,
    route,
    serverDescriptorModules,
  );

  if (composition.errors.length > 0)
    throw new TypeError(
      "The server compositor cannot restore the error boundary at " +
        composition.errors[0]!.routeNodeId +
        " yet",
    );

  const token = createHash("sha256").update(route.id).digest("hex").slice(0, 24);
  const filename = join(root, ".hesperia", "generated", "static-route-compositions", token + ".ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const layoutImports = composition.layouts.map(
    (layout, index) =>
      "import Layout" + index + " from " + JSON.stringify(specifier(layout.filename)) + ";",
  );
  const loadingImport = composition.loading
    ? "import Loading from " + JSON.stringify(specifier(composition.loading.filename)) + ";"
    : undefined;
  const descriptorProjection = serverDescriptorSourceProjection(
    composition.serverDescriptorModules,
    specifier,
  );
  const layoutBindings = composition.layouts.map(
    (layout, index) =>
      "const layout" +
      index +
      " = plan.composition.layouts[" +
      index +
      "];\n" +
      "if (!layout" +
      index +
      " || layout" +
      index +
      ".routeNodeId !== " +
      JSON.stringify(layout.routeNodeId) +
      ') throw new Error("The checked static layout plan does not match its captured route");',
  );
  const layoutInputs = composition.layouts.map(
    (_layout, index) =>
      "({ ...layout" + index + ", definition: Layout" + index + ", props: () => ({}) })",
  );
  const loadingBinding = composition.loading
    ? [
        "const loading = plan.composition.loading;",
        "if (!loading || loading.routeNodeId !== " +
          JSON.stringify(composition.loading.routeNodeId) +
          ') throw new Error("The checked static loading plan does not match its captured route");',
      ].join("\n")
    : undefined;
  const loadingInput = composition.loading
    ? ", loading: { moduleId: loading.moduleId, componentId: loading.componentId, definition: Loading }"
    : "";
  const roleBindings = [...layoutBindings, ...(loadingBinding ? [loadingBinding] : [])];
  const source = [
    "import App from " + JSON.stringify(specifier(composition.application)) + ";",
    "import Page from " + JSON.stringify(specifier(composition.page.filename)) + ";",
    ...layoutImports,
    ...(loadingImport ? [loadingImport] : []),
    ...descriptorProjection.imports.split("\n").filter(Boolean),
    'import { renderFilesystemComposition, renderServerComponent } from "hesperia/runtime";',
    'import type { FilesystemStaticRequestComposition } from "@hesperia/hosting/internal";',
    "",
    'export const renderComposition: FilesystemStaticRequestComposition["renderComposition"] = async (',
    "  session,",
    "  plan,",
    "  inputs,",
    "  signal,",
    "  closureBindings,",
    "  routeLoadValues,",
    ") => {",
    "  if (plan.routeId !== " +
      JSON.stringify(route.id) +
      " || plan.composition.page.routeNodeId !== " +
      JSON.stringify(route.id) +
      " || plan.composition.layouts.length !== " +
      composition.layouts.length +
      ")",
    '    throw new Error("The generated static composition does not match its captured route plan");',
    ...roleBindings.map((line) => "  " + line),
    ...descriptorProjection.declarations
      .split("\n")
      .filter(Boolean)
      .map((line) => "  " + line),
    ...(descriptorProjection.sourceModulesDeclaration
      ? descriptorProjection.sourceModulesDeclaration.split("\n").map((line) => "  " + line)
      : []),
    "  const composed = renderFilesystemComposition(session, {",
    "    buildIdentity: plan.buildIdentity,",
    "    renderIdentity: plan.renderIdentity,",
    "    closureBindings,",
    "    routeLoadValues,",
    "    requestSignal: signal,",
    '    view: "page",',
    ...(descriptorProjection.sourceModulesProperty
      ? ["    " + descriptorProjection.sourceModulesProperty]
      : []),
    "    application: { ...plan.composition.application, definition: App },",
    "    layouts: [" + layoutInputs.join(", ") + "],",
    "    page: {",
    "      ...plan.composition.page,",
    "      definition: Page,",
    "      props: (_inputs, staticInputs) => {",
    "        if (staticInputs === undefined)",
    '          throw new TypeError("A static Page requires its captured plain inputs");',
    "        return { inputs: staticInputs };",
    "      }" + loadingInput,
    "    },",
    "    staticFrame: {",
    "      executionContext: plan.executionContext,",
    "      plan,",
    "      staticResumeBinding: plan.staticResumeBinding,",
    "      inputs,",
    "    },",
    "    ...(plan.composition.styleCompositionId === undefined ? {} : { styleCompositionId: plan.composition.styleCompositionId }),",
    "  });",
    '  if ("kind" in composed && composed.kind === "failure") throw composed.error;',
    "  const output = await renderServerComponent(session, App, { children: composed.routeOutlet });",
    "  return { output, composition: composed.authority, prepareSourcePopulationCheck: composed.prepareSourcePopulationCheck };",
    "};",
    "",
  ].join("\n");

  return Object.freeze({
    ...composition,
    filename,
    source,
  });
}

function filesystemViewRouteKey(view: "page" | "not-found" | undefined, routeId: string): string {
  return JSON.stringify([view ?? "page", routeId]);
}

export function createFilesystemRequestSource(
  root: string,
  manifest: RouteManifest,
  compositions: readonly FilesystemCompositionSource[],
  runtimeFilename: string,
  projectPolicy: CompiledProjectPolicy,
  supplierSpecifier: string | undefined,
  requestInputs: FilesystemRequestSourceInputs,
): VirtualModule {
  const filename = join(root, ".hesperia", "generated", "server-request.ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : `./${path}`;
  };
  const runtimeSpecifier = isAbsolute(runtimeFilename)
    ? specifier(runtimeFilename)
    : runtimeFilename;
  const routeNodesByIdForViews = new Map<
    string,
    { readonly route: RouteNode; readonly chain: readonly RouteNode[] }
  >();
  const collectRouteNodesForViews = (node: RouteNode, parents: readonly RouteNode[]): void => {
    if (routeNodesByIdForViews.has(node.id))
      throw new TypeError("The captured route tree repeats a route identity");

    const chain = [...parents, node];

    routeNodesByIdForViews.set(node.id, { route: node, chain });

    for (const child of node.children) collectRouteNodesForViews(child, chain);
  };

  collectRouteNodesForViews(manifest.root, []);

  const expectedViewRoutes = new Map<
    string,
    {
      readonly view: "page" | "not-found";
      readonly route: RouteNode;
      readonly chain: readonly RouteNode[];
    }
  >();
  const addExpectedView = (view: "page" | "not-found", route: RouteNode): void => {
    const selection = routeNodesByIdForViews.get(route.id);
    const key = filesystemViewRouteKey(view, route.id);

    if (!selection || expectedViewRoutes.has(key))
      throw new TypeError("The captured route views repeat or lose an actual route identity");

    expectedViewRoutes.set(key, { view, route, chain: selection.chain });
  };

  for (const route of manifest.routes) addExpectedView("page", route);

  for (const { route } of routeNodesByIdForViews.values())
    if (route.files.notFound) addExpectedView("not-found", route);

  const staticPageKeys = new Set<string>();

  for (const { routeId, projection } of requestInputs.staticPageSelections ?? []) {
    const key = filesystemViewRouteKey("page", routeId);
    const selection = expectedViewRoutes.get(key);
    const treeRoute = routeNodesByIdForViews.get(routeId)?.route;

    if (
      !selection?.route.files.page ||
      !treeRoute?.files.page ||
      sourceKey(selection.route.files.page) !== sourceKey(treeRoute.files.page) ||
      selection.route.pattern !== treeRoute.pattern ||
      staticPageKeys.has(key) ||
      projection.producer !== "ssg" ||
      projection.delivery !== "complete" ||
      !(
        (projection.activation === "none" && projection.hydrationMismatch === "client-remount") ||
        (projection.activation === "hydrate" && projection.hydrationMismatch === "fatal")
      )
    )
      throw new TypeError("A static page selection repeats or differs from its captured page");

    staticPageKeys.add(key);
  }

  const requestViewRoutes = new Map(
    [...expectedViewRoutes].filter(([key]) => !staticPageKeys.has(key)),
  );

  if (!Array.isArray(compositions))
    throw new TypeError("The request compositor requires an actual composition array");

  const routeDataOnlyViewKeys = new Set<string>();

  for (const { view, routeId } of requestInputs.routeDataOnlyViews ?? []) {
    const key = filesystemViewRouteKey(view, routeId);

    if (!requestViewRoutes.has(key) || routeDataOnlyViewKeys.has(key))
      throw new TypeError("The data-only route views repeat or invent a scanner view");

    routeDataOnlyViewKeys.add(key);
  }

  const compositionKeys = new Set<string>();
  const compositionFilenames = new Set<string>();
  const sameRoles = (
    actual: readonly CompositionRoleSource[],
    expected: readonly CompositionRoleSource[],
  ): boolean =>
    actual.length === expected.length &&
    actual.every(
      (role, index) =>
        role.routeNodeId === expected[index]?.routeNodeId &&
        sourceKey(role.filename) === sourceKey(expected[index]!.filename),
    );
  const sameRole = (
    actual: CompositionRoleSource | undefined,
    expected: CompositionRoleSource | undefined,
  ): boolean =>
    actual === undefined
      ? expected === undefined
      : expected !== undefined &&
        actual.routeNodeId === expected.routeNodeId &&
        sourceKey(actual.filename) === sourceKey(expected.filename);

  for (const composition of compositions) {
    if (composition.view !== "page" && composition.view !== "not-found")
      throw new TypeError("A request composition has an invalid view identity");

    const key = filesystemViewRouteKey(composition.view, composition.routeId);
    const selection = requestViewRoutes.get(key);
    const composedRouteKey = sourceKey(composition.filename);

    if (!selection || compositionKeys.has(key) || compositionFilenames.has(composedRouteKey))
      throw new TypeError("The captured request compositions repeat or invent a route view");

    const terminalFilename =
      composition.view === "page" ? selection.route.files.page : selection.route.files.notFound;
    const expectedLayouts = selection.chain.flatMap((node) =>
      node.files.layout ? [{ routeNodeId: node.id, filename: node.files.layout }] : [],
    );
    const expectedErrors = selection.chain.flatMap((node) =>
      node.files.error ? [{ routeNodeId: node.id, filename: node.files.error }] : [],
    );
    const loadingNode = [...selection.chain].reverse().find((node) => node.files.loading);
    const expectedLoading = loadingNode?.files.loading
      ? { routeNodeId: loadingNode.id, filename: loadingNode.files.loading }
      : undefined;

    if (
      !terminalFilename ||
      sourceKey(composition.application) !== sourceKey(join(root, "app.tsx")) ||
      composition.page.routeNodeId !== selection.route.id ||
      sourceKey(composition.page.filename) !== sourceKey(terminalFilename) ||
      !sameRoles(composition.layouts, expectedLayouts) ||
      !sameRoles(composition.errors, expectedErrors) ||
      !sameRole(composition.loading, expectedLoading)
    )
      throw new TypeError("A checked composition role differs from its actual scanner view");

    compositionKeys.add(key);
    compositionFilenames.add(composedRouteKey);
  }

  const loads = compositions.map(
    (composition) =>
      "case " +
      JSON.stringify(filesystemViewRouteKey(composition.view, composition.routeId)) +
      ": return import(" +
      JSON.stringify(specifier(composition.filename)) +
      ");",
  );
  const supplier =
    supplierSpecifier === undefined
      ? ""
      : `dataBindingForRequest: async (request: Request) => {
      const supplier = await import(${JSON.stringify(
        supplierSpecifier.startsWith(".")
          ? specifier(join(root, supplierSpecifier))
          : supplierSpecifier,
      )});
      if (typeof supplier.dataBindingForRequest !== "function")
        throw new TypeError("The configured private module must export dataBindingForRequest");
      return supplier.dataBindingForRequest(request);
    }`;
  const loadCompositionInput =
    compositions.length === 0
      ? ""
      : [
          'loadComposition: (routeId: string, view?: "page" | "not-found") => {',
          '  const key = JSON.stringify([view ?? "page", routeId]);',
          "  switch (key) {",
          "    " + loads.join(String.fromCharCode(10) + "        "),
          '    default: throw new TypeError("The selected route has no captured composition");',
          "  }",
          "}",
        ].join(String.fromCharCode(10));
  const requestBehaviorInput = [
    ...(loadCompositionInput ? [loadCompositionInput] : []),
    ...(supplier ? [supplier] : []),
  ].join(",\n    ");
  const headerEntryNames = new Map(
    requestInputs.routeHeaderArtifacts.map((artifact, index) => [
      artifact.routeId,
      `routeHeaderEntries${index}`,
    ]),
  );
  const headerImports = requestInputs.routeHeaderArtifacts.map(
    (artifact, index) =>
      `import { routeHeaderEntries as routeHeaderEntries${index} } from ${JSON.stringify(specifier(artifact.module.filename))};`,
  );

  if (
    [...compositionKeys].some((key) => routeDataOnlyViewKeys.has(key)) ||
    compositionKeys.size + routeDataOnlyViewKeys.size !== requestViewRoutes.size
  )
    throw new TypeError(
      "The request compositor requires every view to have a captured composition or a checked data-only plan",
    );

  if (routeDataOnlyViewKeys.size > 0 && requestInputs.routeLoadPrograms === undefined)
    throw new TypeError("Data-only views require the complete checked route-load population");

  const routeHeaderProgramIds = new Set<string>();
  const routeHeaderPrograms = requestInputs.routeHeaderPrograms.map(
    ({ view, routeId, layerRouteIds }) => {
      const key = filesystemViewRouteKey(view, routeId);
      const selection = requestViewRoutes.get(key);

      if (!selection || routeHeaderProgramIds.has(key))
        throw new TypeError(
          "The route-header programs must match the captured route-view population",
        );

      routeHeaderProgramIds.add(key);
      const expectedLayers = selection.chain
        .filter((node) => node.files.route && headerEntryNames.has(node.id))
        .map((node) => node.id);

      if (
        layerRouteIds.length !== expectedLayers.length ||
        layerRouteIds.some((layerRouteId, index) => layerRouteId !== expectedLayers[index])
      )
        throw new TypeError("A route-header program differs from its actual root-to-view ancestry");

      const layers = layerRouteIds.map((layerRouteId) => {
        const name = headerEntryNames.get(layerRouteId);

        if (!name)
          throw new TypeError("Route " + routeId + " has a header layer without a captured module");

        return name;
      });

      return [
        "  Object.freeze({",
        "    view: " + JSON.stringify(view) + ",",
        "    routeId: " + JSON.stringify(routeId) + ",",
        "    program: Object.freeze({",
        "      version: 1 as const,",
        "      layers: Object.freeze([" + layers.join(", ") + "]),",
        "    }),",
        "  }),",
      ].join(String.fromCharCode(10));
    },
  );

  if (routeHeaderProgramIds.size !== requestViewRoutes.size)
    throw new TypeError("The route-header programs must include every captured route view");

  const routeLoadEntryNames = new Map(
    requestInputs.routeLoadArtifacts.map((artifact, index) => [
      artifact.routeId,
      `routeLoad${index}`,
    ]),
  );
  const routeLoadModuleNames = new Set(
    requestInputs.routeLoadArtifacts.map((artifact) => sourceKey(artifact.module.filename)),
  );
  const routeNodesById = new Map(
    [...routeNodesByIdForViews].map(([routeId, selection]) => [routeId, selection.route]),
  );

  if (
    routeLoadEntryNames.size !== requestInputs.routeLoadArtifacts.length ||
    routeLoadModuleNames.size !== requestInputs.routeLoadArtifacts.length
  )
    throw new TypeError("The route-load artifacts must have unique route and module identities");

  for (const artifact of requestInputs.routeLoadArtifacts) {
    const node = routeNodesById.get(artifact.routeId);

    if (!node || node.files.route !== artifact.sourceFilename)
      throw new TypeError(
        `Route ${artifact.routeId} loader artifact does not match its manifest source`,
      );
  }

  const routeLoadProgramIds = new Set<string>();
  const routeLoadInputs = requestInputs.routeLoadPrograms?.map(
    ({ view, routeId, actionRouteIds }) => {
      const key = filesystemViewRouteKey(view, routeId);
      const selection = requestViewRoutes.get(key);

      if (!selection || routeLoadProgramIds.has(key))
        throw new TypeError(
          "The route-load programs must match the captured route-view population",
        );

      routeLoadProgramIds.add(key);
      const chain = selection.chain;
      const expectedActionRouteIds = chain
        .filter((node) => node.files.route && routeLoadEntryNames.has(node.id))
        .map((node) => node.id);

      if (
        actionRouteIds.length !== expectedActionRouteIds.length ||
        actionRouteIds.some(
          (actionRouteId, index) => actionRouteId !== expectedActionRouteIds[index],
        )
      )
        throw new TypeError("Route " + routeId + " has an incomplete root-to-view loader sequence");

      const routeFileIds = chain.filter((node) => node.files.route).map((node) => node.id);
      let previousIndex = -1;
      const actions = actionRouteIds.map((actionRouteId) => {
        const name = routeLoadEntryNames.get(actionRouteId);
        const index = routeFileIds.indexOf(actionRouteId);

        if (!name || index <= previousIndex)
          throw new TypeError("Route " + routeId + " has an invalid root-to-view loader sequence");

        previousIndex = index;

        return (
          "Object.freeze({ producingRouteId: " +
          JSON.stringify(actionRouteId) +
          ", load: " +
          name +
          " })"
        );
      });

      if (new Set(actionRouteIds).size !== actionRouteIds.length)
        throw new TypeError("Route " + routeId + " has a duplicate loader declaration");

      return [
        "  Object.freeze({",
        "    view: " + JSON.stringify(view) + ",",
        "    routeId: " + JSON.stringify(routeId) + ",",
        "    program: Object.freeze({",
        "      version: 1 as const,",
        "      actions: Object.freeze([" + actions.join(", ") + "]),",
        "    }),",
        "  }),",
      ].join(String.fromCharCode(10));
    },
  );

  if (routeLoadInputs && routeLoadProgramIds.size !== requestViewRoutes.size)
    throw new TypeError("The route-load programs must include every captured route view");

  const routeLoadImports =
    routeLoadInputs === undefined
      ? []
      : requestInputs.routeLoadArtifacts.map(
          (artifact, index) =>
            `import { routeLoad as routeLoad${index} } from ${JSON.stringify(specifier(artifact.module.filename))};`,
        );
  const routeLoadProgramsSource =
    routeLoadInputs === undefined
      ? undefined
      : `const routeLoadPrograms = Object.freeze([\n${routeLoadInputs.join("\n")}\n]);`;

  const preflightImport =
    requestInputs.configuredRequestPreflight === "vercel"
      ? 'import { startConfiguredRequestPreflight as configuredRequestPreflight } from "@hesperia/hosting-vercel/internal/runtime";'
      : "";
  const preflightInput =
    requestInputs.configuredRequestPreflight === "vercel"
      ? "    configuredRequestPreflight,\n"
      : "";

  if (!Number.isSafeInteger(requestInputs.maxBoundaryCount) || requestInputs.maxBoundaryCount <= 0)
    throw new TypeError(
      "The native progressive policy must provide a positive boundary-count limit",
    );

  const source = `import type { createFilesystemServerEntry } from ${JSON.stringify(runtimeSpecifier)};
${preflightImport}
${headerImports.join("\n")}
${routeLoadImports.join("\n")}
type Plans = Parameters<typeof createFilesystemServerEntry>[0]["plans"];
type Input = Omit<Parameters<typeof createFilesystemServerEntry>[0], "nativeRuntime" | "closureBindings" | "moduleCustody" | "runRequestSessionLifetime">;

const manifest = ${JSON.stringify(manifest)} as const;
const routeHeaderPrograms = Object.freeze([
${routeHeaderPrograms.join("\n")}
]);
${routeLoadProgramsSource ?? ""}
export function createEntryInput(
  buildIdentity: string,
  plans: Plans,
  routeData?: NonNullable<Input["routeData"]>,
): Input {
  return {
    buildIdentity,
    manifest,
    plans,
    ...(routeData === undefined ? {} : { routeData }),
    routeHeaderPrograms,
${routeLoadProgramsSource === undefined ? "" : "    routeLoadPrograms,\n"}
${preflightInput}    maxBoundaryCount: ${requestInputs.maxBoundaryCount},
    projectPolicy: ${JSON.stringify(projectPolicy)},
    ${requestBehaviorInput}
  };
}
`;

  return Object.freeze({ filename, source });
}

/** Generate the exact captured route plans and their source-selection evidence. */
export function createFilesystemServerPlansSource(
  root: string,
  plans: readonly unknown[],
): FilesystemServerPlansSource {
  const filename = join(
    root,
    ".hesperia",
    "generated",
    filesystemServerPlansArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const plansJson = JSON.stringify(plans);

  if (plansJson === undefined) throw new TypeError("The captured server plans must be JSON data");

  return Object.freeze({
    filename,
    artifactPath: filesystemServerPlansArtifactPath,
    source: `const plans = Object.freeze(${plansJson} as const);
export { plans };
`,
  });
}

/**
 * Generate the complete JSON-shaped static bootstrap plans as a distinct primary module.
 *
 * @param root - Captured application root.
 * @param plans - Complete typed plans for the selected static page instances.
 * @returns A private plans module whose values preserve every field in each typed plan.
 * @throws TypeError if the complete plans are not JSON data.
 */
export function createFilesystemStaticPlansSource(
  root: string,
  plans: readonly FilesystemStaticBootstrapPlanV1[],
): FilesystemStaticPlansSource {
  const plansJson = JSON.stringify(plans);

  if (plansJson === undefined)
    throw new TypeError("The captured static bootstrap plans must be JSON data");

  const filename = join(
    root,
    ".hesperia",
    "generated",
    filesystemStaticPlansArtifactPath.replace(/\.mjs$/u, ".mts"),
  );

  return Object.freeze({
    filename,
    artifactPath: filesystemStaticPlansArtifactPath,
    source: `const plans = Object.freeze(${plansJson});
export { plans };
`,
  });
}

/**
 * Generate the fixed final static plan source with actual row inputs reconstructed from the
 * canonical passive graph encoding.
 *
 * @param root Captured project root used for the generated source identity.
 * @param plans Actual complete static bootstrap plans for the selected row population.
 * @returns A static plan module whose inputs preserve the existing graph and identity semantics.
 * @throws TypeError when an input graph or literal plan frame cannot be captured.
 */
export function createFilesystemStaticRowPlansSource(
  root: string,
  plans: readonly FilesystemStaticBootstrapPlanV1[],
): FilesystemStaticRowPlansSource {
  const filename = join(
    root,
    ".hesperia",
    "generated",
    filesystemStaticPlansArtifactPath.replace(/\.mjs$/u, ".mts"),
  );

  const program = createFilesystemStaticRowPlanSource(plans);

  return Object.freeze({
    filename,
    artifactPath: filesystemStaticPlansArtifactPath,
    source: program.source,
    identityGraphs: program.identityGraphs,
  });
}

/**
 * Generate the static entry input factory with only actual scanner compositions.
 *
 * Renderer functions remain literal staged imports in this module. The bootstrap retains its
 * canonical route request and plain inputs; the fixed Hosting entry constructor validates their
 * route and closure identities before producing a document.
 *
 * @param root - Captured application root.
 * @param manifest - The exact scanner manifest for the selected static pages.
 * @param compositions - Actual generated compositions for those scanner pages.
 * @param projectPolicy - Captured policy passed to the static document renderer.
 * @param maxBoundaryCount - Positive limit for selected route boundaries.
 * @returns A primary module exporting a typed static entry input factory.
 * @throws TypeError for an empty, repeated, unselected, or source-crossed static composition, or an invalid boundary limit.
 */
/**
 * Generate the complete zero-to-many static population with its actual identity graph program.
 *
 * @param root Captured application root used for the generated source identity.
 * @param plans Exact canonical plans, including the empty population.
 * @param populationHeader Frozen build/render identities and the complete selected route roster.
 * @returns The fixed graph program, immutable population and matching graph tuples.
 * @throws TypeError when plans and route counts do not describe one complete population.
 */
export function createFilesystemStaticBuildPlansSource(
  root: string,
  plans: readonly FilesystemStaticBootstrapPlanV1[],
  populationHeader: Omit<FilesystemStaticBuildPopulationV1, "plans">,
): FilesystemStaticBuildPlansSource {
  if (
    populationHeader.version !== 1 ||
    !populationHeader.buildIdentity ||
    !populationHeader.renderIdentity ||
    !Array.isArray(populationHeader.routes)
  )
    throw new TypeError("The finite static population header is incomplete");

  const routeIds = new Set<string>();
  const routes = Object.freeze(
    populationHeader.routes.map((route) => {
      if (
        !route.routeId ||
        !Number.isSafeInteger(route.rowCount) ||
        route.rowCount < 0 ||
        routeIds.has(route.routeId)
      )
        throw new TypeError("The finite static route roster is repeated or invalid");

      routeIds.add(route.routeId);
      return Object.freeze({ routeId: route.routeId, rowCount: route.rowCount });
    }),
  );
  const counts = new Map<string, number>();

  for (const plan of plans) {
    if (
      plan.version !== 1 ||
      plan.buildIdentity !== populationHeader.buildIdentity ||
      plan.renderIdentity !== populationHeader.renderIdentity ||
      !routeIds.has(plan.routePlan.routeId)
    )
      throw new TypeError("A static plan does not belong to the finite population header");

    counts.set(plan.routePlan.routeId, (counts.get(plan.routePlan.routeId) ?? 0) + 1);
  }

  for (const route of routes)
    if ((counts.get(route.routeId) ?? 0) !== route.rowCount)
      throw new TypeError(
        "The finite static route count differs from its canonical plan population",
      );

  const planList = Object.freeze([...plans]);
  const population: FilesystemStaticBuildPopulationV1 = Object.freeze({
    version: 1,
    buildIdentity: populationHeader.buildIdentity,
    renderIdentity: populationHeader.renderIdentity,
    routes,
    plans: planList,
  });
  const filename = join(
    root,
    ".hesperia",
    "generated",
    filesystemStaticPlansArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const program = createFilesystemStaticRowPlanSource(planList);
  const populationGraph = captureStaticIdentityGraphV1(population);
  const populationGraphJson = JSON.stringify(populationGraph);

  if (populationGraphJson === undefined)
    throw new TypeError("The finite static population graph must be JSON data");

  const plansMarker = "const plans: readonly FilesystemStaticBootstrapPlanV1[] = Object.freeze(";
  const plansOffset = program.source.indexOf(plansMarker);

  if (plansOffset < 0 || program.source.indexOf(plansMarker, plansOffset + 1) !== -1)
    throw new TypeError("The captured static graph program has no unique plans initializer");

  const source = program.source
    .slice(0, plansOffset)
    .replace(
      'import type { FilesystemStaticBootstrapPlanV1 } from "@hesperia/hosting/internal";',
      'import type { FilesystemStaticBootstrapPlanV1, FilesystemStaticBuildPopulationV1 } from "@hesperia/hosting/internal";',
    );
  const completeSource =
    source +
    [
      "const population: FilesystemStaticBuildPopulationV1 =",
      "  materializeStaticIdentityGraphV1(" +
        populationGraphJson +
        ") as unknown as FilesystemStaticBuildPopulationV1;",
      "const plans = population.plans;",
      "export { plans, population };",
      "",
    ].join("\n");

  return Object.freeze({
    filename,
    artifactPath: filesystemStaticPlansArtifactPath,
    source: completeSource,
    identityGraphs: program.identityGraphs,
    population,
    populationGraph,
  });
}

export interface FilesystemStaticRouteHeaderProgramInputV1 {
  readonly view: "page" | "not-found";
  readonly routeId: string;
  readonly layerRouteIds: readonly string[];
}

export interface FilesystemStaticRouteHeadersInputV1 {
  readonly artifacts: readonly RouteHeaderArtifact[];
  readonly inputs: readonly RouteHeaderArtifactInput[];
  readonly programs: readonly FilesystemStaticRouteHeaderProgramInputV1[];
}

interface StaticRouteHeaderSourceV1 {
  readonly imports: readonly string[];
  readonly programs: readonly string[];
  readonly capture: FilesystemStaticRouteHeaderCaptureV1;
}

function createStaticRouteHeaderSource(
  filename: string,
  manifest: RouteManifest,
  routeIds: readonly string[],
  artifacts: readonly RouteHeaderArtifact[],
  inputs: readonly RouteHeaderArtifactInput[],
  programs: readonly FilesystemStaticRouteHeaderProgramInputV1[],
): StaticRouteHeaderSourceV1 {
  const routes = new Map<string, RouteNode>();
  const visit = (node: RouteNode): void => {
    if (routes.has(node.id))
      throw new TypeError("The static route-header manifest repeats a route identity");

    routes.set(node.id, node);
    for (const child of node.children) visit(child);
  };

  visit(manifest.root);

  const artifactsByRoute = new Map<string, RouteHeaderArtifact>();
  const modules = new Set<string>();

  for (const artifact of artifacts) {
    const route = routes.get(artifact.routeId);

    if (
      !route ||
      !route.files.route ||
      route.files.route !== artifact.sourceFilename ||
      !artifact.module.filename ||
      !artifact.module.source ||
      artifactsByRoute.has(artifact.routeId) ||
      modules.has(sourceKey(artifact.module.filename))
    )
      throw new TypeError("A static header artifact differs from its captured route source");

    artifactsByRoute.set(artifact.routeId, artifact);
    modules.add(sourceKey(artifact.module.filename));
  }

  const inputsByRoute = new Map<string, RouteHeaderArtifactInput>();

  for (const input of inputs) {
    if (inputsByRoute.has(input.routeId))
      throw new TypeError("Static route-header projections repeat a route identity");

    inputsByRoute.set(input.routeId, input);
  }

  const programsByRoute = new Map<string, FilesystemStaticRouteHeaderProgramInputV1>();

  for (const program of programs) {
    if (program.view !== "page" || programsByRoute.has(program.routeId))
      throw new TypeError("Static route-header programs must uniquely select page views");

    programsByRoute.set(program.routeId, program);
  }

  const orderedPrograms = routeIds.map((routeId) => {
    const program = programsByRoute.get(routeId);

    if (!program) throw new TypeError("A static page has no captured route-header program");

    return program;
  });

  if (orderedPrograms.length !== programsByRoute.size)
    throw new TypeError("The static route-header program population differs from its page roster");

  const usedHeaderRoutes = new Set<string>();

  for (const program of orderedPrograms) {
    const route = routes.get(program.routeId);

    if (!route) throw new TypeError("A static route-header program names no manifest page");

    const ancestry = routeHeaderRouteAncestry(manifest.root, program.routeId);
    const expectedLayers = ancestry.filter((routeId) => artifactsByRoute.has(routeId));

    if (
      program.layerRouteIds.length !== expectedLayers.length ||
      program.layerRouteIds.some((routeId, index) => routeId !== expectedLayers[index])
    )
      throw new TypeError(
        "A static route-header program differs from its actual root-to-page ancestry",
      );

    for (const routeId of program.layerRouteIds) usedHeaderRoutes.add(routeId);
  }

  const headerEntryNames = new Map<string, string>();
  const imports: string[] = [];
  const captureArtifacts: FilesystemStaticRouteHeaderCaptureV1["artifacts"][number][] = [];
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };

  for (const routeId of usedHeaderRoutes) {
    const artifact = artifactsByRoute.get(routeId);
    const input = inputsByRoute.get(routeId);
    const projection = input?.projection;

    if (
      !artifact ||
      input?.sourceFilename !== artifact.sourceFilename ||
      !projection ||
      projection.version !== 1 ||
      projection.kind !== "literal" ||
      projection.declaration.filename !== artifact.sourceFilename
    )
      throw new TypeError("A static header layer has no matching literal compiler projection");

    const name = "routeHeaderEntries" + imports.length;

    headerEntryNames.set(routeId, name);
    const capturedProjection = Object.freeze({
      version: 1 as const,
      kind: "literal" as const,
      declaration: Object.freeze({
        filename: projection.declaration.filename,
        source: projection.declaration.source,
        span: Object.freeze({
          start: projection.declaration.span.start,
          end: projection.declaration.span.end,
        }),
      }),
      entries: Object.freeze(
        projection.entries.map(([headerName, value]) =>
          Object.freeze([headerName, value] as const),
        ),
      ),
    });

    imports.push(
      "import { routeHeaderEntries as " +
        name +
        " } from " +
        JSON.stringify(specifier(artifact.module.filename)) +
        ";",
    );
    captureArtifacts.push(
      Object.freeze({
        routeId,
        sourceFilename: artifact.sourceFilename,
        moduleFilename: artifact.module.filename,
        projection: capturedProjection,
      }),
    );
  }

  if (
    artifactsByRoute.size !== captureArtifacts.length ||
    [...artifactsByRoute.keys()].some((routeId) => !usedHeaderRoutes.has(routeId))
  )
    throw new TypeError(
      "The static header artifact population differs from its root-to-page layers",
    );

  const sourcePrograms = orderedPrograms.map((program) => {
    const layerEntries = program.layerRouteIds.map((routeId) => {
      const name = headerEntryNames.get(routeId);

      if (!name)
        throw new TypeError("A static route-header layer has no compiler-projected artifact");

      return name;
    });

    return [
      "  Object.freeze({",
      "    routeId: " + JSON.stringify(program.routeId) + ",",
      "    layerRouteIds: Object.freeze(" + JSON.stringify(program.layerRouteIds) + "),",
      "    program: Object.freeze({",
      "      version: 1 as const,",
      "      layers: Object.freeze([" + layerEntries.join(", ") + "]),",
      "    }),",
      "  }),",
    ].join("\n");
  });

  return Object.freeze({
    imports: Object.freeze(imports),
    programs: Object.freeze(sourcePrograms),
    capture: Object.freeze({
      version: 1,
      artifacts: Object.freeze(captureArtifacts),
      programs: Object.freeze(
        orderedPrograms.map((program) =>
          Object.freeze({
            routeId: program.routeId,
            layerRouteIds: Object.freeze([...program.layerRouteIds]),
          }),
        ),
      ),
    }),
  });
}

function routeHeaderRouteAncestry(root: RouteNode, routeId: string): readonly string[] {
  const visit = (node: RouteNode, ancestors: readonly string[]): readonly string[] | undefined => {
    const current = Object.freeze([...ancestors, node.id]);

    if (node.id === routeId) return current;

    for (const child of node.children) {
      const selected = visit(child, current);

      if (selected) return selected;
    }

    return undefined;
  };

  const ancestry = visit(root, []);

  if (!ancestry) throw new TypeError("A static page is absent from its captured route tree");

  return ancestry;
}

function checkLiteralTagLayers(
  layers: FilesystemStaticLoadProgramInputV1["literalTagLayers"],
  tags: readonly string[],
  ancestry: readonly RouteNode[],
): void {
  const expected = ancestry.filter((node) => node.files.route !== undefined);

  if (!Array.isArray(layers) || layers.length !== expected.length)
    throw new TypeError("A static tag program differs from the matched route ancestry");

  const union = new Set<string>();

  for (let index = 0; index < expected.length; index += 1) {
    const layer: FilesystemStaticLoadProgramInputV1["literalTagLayers"][number] | undefined =
      layers[index];
    const node = expected[index]!;

    if (
      !layer ||
      layer.routeId !== node.id ||
      layer.sourceFilename !== node.files.route ||
      !/^sha256-[0-9a-f]{64}$/u.test(layer.sourceDigest) ||
      layer.projection?.version !== 1 ||
      (layer.projection.kind !== "none" && layer.projection.kind !== "literal")
    )
      throw new TypeError("A static tag layer differs from its captured route source");

    if (layer.projection.kind === "literal") {
      if (
        !Array.isArray(layer.projection.tags) ||
        layer.projection.tags.some((tag: unknown) => typeof tag !== "string" || !tag) ||
        new Set(layer.projection.tags).size !== layer.projection.tags.length
      )
        throw new TypeError("A static tag layer has invalid values");

      for (const tag of layer.projection.tags) union.add(tag);
    }
  }

  const expectedTags = [...union];

  if (
    !Array.isArray(tags) ||
    tags.length !== expectedTags.length ||
    tags.some((tag, index) => tag !== expectedTags[index])
  )
    throw new TypeError("A static tag union differs from its matched route declarations");
}

interface StaticLoadSourceV1 {
  readonly cases?: readonly string[];
  readonly capture: FilesystemStaticLoadCaptureV1;
}

function createStaticLoadSource(
  root: string,
  filename: string,
  manifest: RouteManifest,
  routeIds: readonly string[],
  compositionSpecifiers: readonly string[],
  input: FilesystemStaticLoadsInputV1,
): StaticLoadSourceV1 {
  if (
    input.mode !== "static" ||
    input.programs.length !== routeIds.length ||
    compositionSpecifiers.length !== routeIds.length ||
    new Set(routeIds).size !== routeIds.length
  )
    throw new TypeError("Static load programs must match the complete page roster");

  const nodes = new Map<string, RouteNode>();
  const visit = (node: RouteNode): void => {
    if (nodes.has(node.id))
      throw new TypeError("The static load manifest repeats a route identity");

    nodes.set(node.id, node);
    for (const child of node.children) visit(child);
  };

  visit(manifest.root);

  const staticRoutes = new Map(manifest.routes.map((route) => [route.id, route]));

  if (staticRoutes.size !== manifest.routes.length)
    throw new TypeError("The static load manifest route table repeats an identity");

  const artifactsByRoute = new Map<string, FilesystemStaticLoadArtifactV1>();
  const artifactPaths = new Set<string>();

  for (const artifact of input.artifacts) {
    const route = nodes.get(artifact.routeId);
    const sourcePath = route?.files.route;
    const expectedModule = join(
      root,
      ".hesperia",
      "generated",
      "static-route-artifacts",
      "static-load-" + createHash("sha256").update(artifact.routeId).digest("hex") + ".ts",
    );
    const sourceSpecifier = relative(
      dirname(artifact.module.filename),
      artifact.sourceFilename,
    ).replaceAll("\\", "/");
    const expectedSource =
      "import routeConfiguration from " +
      JSON.stringify(sourceSpecifier.startsWith(".") ? sourceSpecifier : "./" + sourceSpecifier) +
      ";\nexport const staticLoad = routeConfiguration.load!;\n";

    if (
      !route ||
      !sourcePath ||
      sourcePath !== artifact.sourceFilename ||
      !/^sha256-[0-9a-f]{64}$/u.test(artifact.sourceDigest) ||
      sourceKey(expectedModule) !== sourceKey(artifact.module.filename) ||
      artifact.module.source !== expectedSource ||
      artifactsByRoute.has(artifact.routeId) ||
      artifactPaths.has(sourceKey(artifact.module.filename))
    )
      throw new TypeError("A static load artifact differs from its checked route source");

    artifactsByRoute.set(artifact.routeId, artifact);
    artifactPaths.add(sourceKey(artifact.module.filename));
  }

  const routeSourceIds = new Set<string>();

  for (const routeId of routeIds) {
    const route = staticRoutes.get(routeId);
    const node = nodes.get(routeId);

    if (!route || !node || !route.files.page)
      throw new TypeError("A static load program has no actual manifest page");

    const ancestry = routeHeaderRouteAncestry(manifest.root, routeId);

    for (const ancestorId of ancestry) {
      const ancestor = nodes.get(ancestorId);

      if (ancestor?.files.route) routeSourceIds.add(ancestorId);
    }
  }

  const programs = input.programs.map((program, index) => {
    const routeId = routeIds[index];
    const compositionSpecifier = compositionSpecifiers[index];
    const ancestry =
      routeId === undefined ? undefined : routeHeaderRouteAncestry(manifest.root, routeId);

    if (
      routeId === undefined ||
      compositionSpecifier === undefined ||
      program.routeId !== routeId ||
      !Array.isArray(program.actionRouteIds) ||
      program.actionRouteIds.some((actionRouteId) => typeof actionRouteId !== "string") ||
      !Array.isArray(program.literalTags) ||
      program.literalTags.some((tag) => typeof tag !== "string" || !tag) ||
      new Set(program.literalTags).size !== program.literalTags.length ||
      !ancestry
    )
      throw new TypeError("A static load program differs from the selected page roster");

    checkLiteralTagLayers(
      program.literalTagLayers,
      program.literalTags,
      ancestry.map((id) => nodes.get(id)!),
    );
    const expectedActions = ancestry.filter((actionRouteId) => artifactsByRoute.has(actionRouteId));

    if (
      program.actionRouteIds.length !== expectedActions.length ||
      program.actionRouteIds.some(
        (actionRouteId, actionIndex) => actionRouteId !== expectedActions[actionIndex],
      )
    )
      throw new TypeError("A static load program differs from its checked root-to-page actions");

    return { program, compositionSpecifier };
  });

  if (
    artifactsByRoute.size > routeSourceIds.size ||
    [...artifactsByRoute.keys()].some((routeId) => !routeSourceIds.has(routeId))
  )
    throw new TypeError("Static load artifacts differ from selected route ancestry");

  const artifactNames = new Map<string, string>();

  input.artifacts.forEach((artifact, index) =>
    artifactNames.set(artifact.routeId, "__hesperiaStaticLoadModule" + index),
  );
  const cases = programs.map(({ program, compositionSpecifier }) => {
    const imports = [
      "    import(" + JSON.stringify(compositionSpecifier) + "),",
      ...program.actionRouteIds.map((routeId) => {
        const artifact = artifactsByRoute.get(routeId);

        if (!artifact)
          throw new TypeError("A checked static load action has no generated import artifact");

        const target = relative(dirname(filename), artifact.module.filename).replaceAll("\\", "/");
        const specifier = target.startsWith(".") ? target : "./" + target;

        return "    import(" + JSON.stringify(specifier) + "),";
      }),
    ];
    const importedActions = program.actionRouteIds.map((actionRouteId) => {
      const local = artifactNames.get(actionRouteId);

      if (!local) throw new TypeError("A checked static load action has no module binding");
      return (
        "        Object.freeze({ producingRouteId: " +
        JSON.stringify(actionRouteId) +
        ", load: " +
        local +
        ".staticLoad }),"
      );
    });
    const bindings = program.actionRouteIds.map((actionRouteId) => {
      const local = artifactNames.get(actionRouteId);

      if (!local) throw new TypeError("A checked static load action has no module binding");
      return local;
    });
    const destructured = ["composition", ...bindings].join(", ");

    return [
      "case " + JSON.stringify(program.routeId) + ": {",
      "  const [" + destructured + "] = await Promise.all([",
      ...imports,
      "  ]);",
      "  return Object.freeze({",
      "    ...composition,",
      "    staticLoadProgram: Object.freeze({",
      "      version: 1 as const,",
      "      literalTags: Object.freeze(" + JSON.stringify(program.literalTags) + "),",
      "      actions: Object.freeze([",
      ...importedActions,
      "      ]),",
      "    }),",
      "  });",
      "}",
    ].join("\n");
  });

  return Object.freeze({
    cases: Object.freeze(cases),
    capture: Object.freeze({
      version: 1,
      mode: "static",
      artifacts: Object.freeze(
        input.artifacts.map((artifact) =>
          Object.freeze({
            routeId: artifact.routeId,
            sourceFilename: artifact.sourceFilename,
            sourceDigest: artifact.sourceDigest,
            moduleFilename: artifact.module.filename,
          }),
        ),
      ),
      programs: Object.freeze(
        input.programs.map((program) =>
          Object.freeze({
            routeId: program.routeId,
            actionRouteIds: Object.freeze([...program.actionRouteIds]),
            literalTags: Object.freeze([...program.literalTags]),
            literalTagLayers: Object.freeze([...program.literalTagLayers]),
          }),
        ),
      ),
    }),
  });
}

/**
 * Generate a finite checked input factory for the full selected static route roster.
 *
 * @param root Captured application root.
 * @param manifest Exact scanner manifest used by the selected static plans.
 * @param compositions Actual paired page compositions, in roster order.
 * @param population Complete finite build identity and route roster.
 * @param projectPolicy Captured policy passed to the static renderer.
 * @param maxBoundaryCount Positive limit for selected route boundaries.
 * @returns A fixed factory with one literal composition import per actual selected page.
 * @throws TypeError when a composition or route roster differs from the actual manifest.
 */
export function createFilesystemStaticBuildInputSource(
  root: string,
  manifest: RouteManifest,
  compositions: readonly FilesystemStaticCompositionSource[],
  population: FilesystemStaticBuildPopulationV1,
  projectPolicy: CompiledProjectPolicy,
  maxBoundaryCount: number,
  routeHeaders?: FilesystemStaticRouteHeadersInputV1,
  staticLoads?: FilesystemStaticLoadsInputV1,
): FilesystemStaticBuildInputSource {
  if (!Number.isSafeInteger(maxBoundaryCount) || maxBoundaryCount <= 0)
    throw new TypeError("The static renderer requires a positive boundary-count limit");

  if (
    population.version !== 1 ||
    !population.buildIdentity ||
    !population.renderIdentity ||
    !Array.isArray(population.routes) ||
    population.routes.length === 0 ||
    compositions.length !== population.routes.length
  )
    throw new TypeError("The finite static input factory requires its complete route roster");

  const routes = new Map<string, RouteNode>();

  for (const route of manifest.routes) {
    if (routes.has(route.id)) throw new TypeError("The captured manifest repeats a route identity");
    routes.set(route.id, route);
  }

  const sourceByRoute = new Map<string, FilesystemStaticCompositionSource>();

  for (const composition of compositions) {
    const route = routes.get(composition.routeId);

    if (
      !route ||
      !route.files.page ||
      route.files.page !== composition.page.filename ||
      sourceByRoute.has(composition.routeId)
    )
      throw new TypeError("A finite static composition differs from its captured page source");

    sourceByRoute.set(composition.routeId, composition);
  }

  const routeIds = population.routes.map((route) => route.routeId);

  if (new Set(routeIds).size !== routeIds.length)
    throw new TypeError("The finite static input route roster repeats a route identity");

  const orderedCompositions = population.routes.map((route) => {
    if (!routes.has(route.routeId))
      throw new TypeError("The finite static route roster is absent from its captured manifest");

    const composition = sourceByRoute.get(route.routeId);

    if (!composition)
      throw new TypeError("The finite static route has no exact checked page composition");

    return composition;
  });

  const filename = join(root, ".hesperia", "generated", "static-build-input.ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const routeModuleRows = population.routes.map((selected, index) => {
    const route = routes.get(selected.routeId);

    if (!route)
      throw new TypeError("The finite static route roster is absent from its captured manifest");

    if (route.files.route === undefined)
      return {
        importSource: undefined,
        rowSource:
          "Object.freeze({ routeId: " +
          JSON.stringify(selected.routeId) +
          ', kind: "scanner-absent" })',
      };

    const namespaceIdentifier = "__hesperiaStaticRoute" + index;

    return {
      importSource:
        "import * as " +
        namespaceIdentifier +
        " from " +
        JSON.stringify(specifier(route.files.route)) +
        ";",
      rowSource:
        "Object.freeze({ routeId: " +
        JSON.stringify(selected.routeId) +
        ', kind: "route", routeNamespace: ' +
        namespaceIdentifier +
        " })",
    };
  });
  const staticLoadSource = staticLoads
    ? createStaticLoadSource(
        root,
        join(root, ".hesperia", "generated", "static-build-input.ts"),
        manifest,
        routeIds,
        orderedCompositions.map((composition) => specifier(composition.filename)),
        staticLoads,
      )
    : undefined;
  const loads =
    staticLoadSource?.cases ??
    orderedCompositions.map(
      (composition) =>
        "case " +
        JSON.stringify(composition.routeId) +
        ": return import(" +
        JSON.stringify(specifier(composition.filename)) +
        ");",
    );
  const manifestJson = JSON.stringify(manifest);
  const projectPolicyJson = JSON.stringify(projectPolicy);
  const routeIdsJson = JSON.stringify(routeIds);
  const buildIdentityJson = JSON.stringify(population.buildIdentity);
  const renderIdentityJson = JSON.stringify(population.renderIdentity);
  const inputFilename = join(root, ".hesperia", "generated", "static-build-input.ts");
  const routeHeaderSource = routeHeaders
    ? createStaticRouteHeaderSource(
        inputFilename,
        manifest,
        routeIds,
        routeHeaders.artifacts,
        routeHeaders.inputs,
        routeHeaders.programs,
      )
    : undefined;

  if (
    manifestJson === undefined ||
    projectPolicyJson === undefined ||
    routeIdsJson === undefined ||
    buildIdentityJson === undefined ||
    renderIdentityJson === undefined
  )
    throw new TypeError("The finite static input data must be JSON data");

  const source = [
    'import type { FilesystemStaticBuildPopulationV1, FilesystemStaticBuildServerEntryInputV1 } from "@hesperia/hosting/internal";',
    ...routeModuleRows.flatMap((row) => (row.importSource ? [row.importSource] : [])),
    ...(routeHeaderSource?.imports ?? []),
    'type StaticDeferredInput = Omit<FilesystemStaticBuildServerEntryInputV1, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "const manifest = " + manifestJson + " as const;",
    "const projectPolicy = " + projectPolicyJson + " as const;",
    "const routeIds = " + routeIdsJson + " as const;",
    "const routeModules = Object.freeze([",
    ...routeModuleRows.map((row) => "  " + row.rowSource + ","),
    "] as const);",
    ...(routeHeaderSource
      ? ["const routeHeaderPrograms = Object.freeze([", ...routeHeaderSource.programs, "]);"]
      : []),
    "",
    "export function createEntryInput(population: FilesystemStaticBuildPopulationV1): StaticDeferredInput {",
    "  if (",
    "    population.version !== 1 ||",
    "    population.buildIdentity !== " + buildIdentityJson + " ||",
    "    population.renderIdentity !== " + renderIdentityJson + " ||",
    "    !Array.isArray(population.routes) ||",
    "    population.routes.length !== routeIds.length ||",
    "    population.routes.some((route, index) => route.routeId !== routeIds[index])",
    "  )",
    '    throw new TypeError("The finite static route roster differs from its captured input factory");',
    "",
    "  return {",
    "    manifest,",
    "    population,",
    "    projectPolicy,",
    "    routeModules,",
    ...(routeHeaderSource ? ["    routeHeaderPrograms,"] : []),
    "    maxBoundaryCount: " + maxBoundaryCount + ",",
    "    loadComposition: " + (staticLoadSource?.cases ? "async " : "") + "(routeId: string) => {",
    "      switch (routeId) {",
    ...loads.flatMap((load) => load.split("\n").map((line) => "        " + line)),
    '        default: throw new TypeError("The selected static route has no captured composition");',
    "      }",
    "    },",
    "  };",
    "}",
    "",
  ].join("\n");

  return Object.freeze({
    filename,
    source,
    ...(routeHeaderSource ? { routeHeaderCapture: routeHeaderSource.capture } : {}),
    ...(staticLoadSource ? { staticLoadCapture: staticLoadSource.capture } : {}),
  });
}

export function createFilesystemStaticInputSource(
  root: string,
  manifest: RouteManifest,
  compositions: readonly FilesystemStaticCompositionSource[],
  staticRouteIds: readonly string[],
  projectPolicy: CompiledProjectPolicy,
  maxBoundaryCount: number,
  routeHeaders?: FilesystemStaticRouteHeadersInputV1,
  staticLoads?: FilesystemStaticLoadsInputV1,
): FilesystemStaticInputSource {
  if (!Number.isSafeInteger(maxBoundaryCount) || maxBoundaryCount <= 0)
    throw new TypeError("The static renderer requires a positive boundary-count limit");

  if (
    !Array.isArray(compositions) ||
    compositions.length === 0 ||
    !Array.isArray(staticRouteIds) ||
    staticRouteIds.length === 0
  )
    throw new TypeError("The static input factory requires an actual page composition");

  const routes = new Map<string, RouteNode>();

  for (const route of manifest.routes) {
    if (routes.has(route.id)) throw new TypeError("The captured manifest repeats a route identity");

    routes.set(route.id, route);
  }

  const compositionIds = new Set<string>();

  for (const composition of compositions) {
    const route = routes.get(composition.routeId);

    if (
      !route ||
      !route.files.page ||
      route.files.page !== composition.page.filename ||
      compositionIds.has(composition.routeId)
    )
      throw new TypeError(
        "A static composition must match one unique page source in the captured manifest",
      );

    compositionIds.add(composition.routeId);
  }

  if (
    new Set(staticRouteIds).size !== staticRouteIds.length ||
    staticRouteIds.some((routeId) => !compositionIds.has(routeId))
  )
    throw new TypeError("The singleton static route roster differs from its selected compositions");

  const compositionsByRoute = new Map(
    compositions.map((composition) => [composition.routeId, composition]),
  );
  const orderedCompositions = staticRouteIds.map((routeId) => {
    const composition = compositionsByRoute.get(routeId);

    if (!composition)
      throw new TypeError("The singleton static route has no exact checked composition");

    return composition;
  });

  const filename = join(root, ".hesperia", "generated", "static-input.ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const routeModuleRows = staticRouteIds.map((routeId, index) => {
    const route = routes.get(routeId);

    if (!route)
      throw new TypeError("The singleton static route is absent from its captured manifest");

    if (route.files.route === undefined)
      return {
        importSource: undefined,
        rowSource:
          "Object.freeze({ routeId: " + JSON.stringify(routeId) + ', kind: "scanner-absent" })',
      };

    const namespaceIdentifier = "__hesperiaStaticRoute" + index;

    return {
      importSource:
        "import * as " +
        namespaceIdentifier +
        " from " +
        JSON.stringify(specifier(route.files.route)) +
        ";",
      rowSource:
        "Object.freeze({ routeId: " +
        JSON.stringify(routeId) +
        ', kind: "route", routeNamespace: ' +
        namespaceIdentifier +
        " })",
    };
  });
  const staticLoadSource = staticLoads
    ? createStaticLoadSource(
        root,
        filename,
        manifest,
        staticRouteIds,
        orderedCompositions.map((composition) => specifier(composition.filename)),
        staticLoads,
      )
    : undefined;
  const loads =
    staticLoadSource?.cases ??
    orderedCompositions.map(
      (composition) =>
        "case " +
        JSON.stringify(composition.routeId) +
        ": return import(" +
        JSON.stringify(specifier(composition.filename)) +
        ");",
    );
  const manifestJson = JSON.stringify(manifest);
  const projectPolicyJson = JSON.stringify(projectPolicy);
  const routeHeaderSource = routeHeaders
    ? createStaticRouteHeaderSource(
        join(root, ".hesperia", "generated", "static-input.ts"),
        manifest,
        staticRouteIds,
        routeHeaders.artifacts,
        routeHeaders.inputs,
        routeHeaders.programs,
      )
    : undefined;

  if (manifestJson === undefined || projectPolicyJson === undefined)
    throw new TypeError("The captured static input data must be JSON data");

  const source = [
    'import type { FilesystemStaticBootstrapPlanV1, FilesystemStaticServerEntryInputV1 } from "@hesperia/hosting/internal";',
    ...routeModuleRows.flatMap((row) => (row.importSource ? [row.importSource] : [])),
    ...(routeHeaderSource?.imports ?? []),
    'type StaticDeferredInput = Omit<FilesystemStaticServerEntryInputV1, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "const manifest = " + manifestJson + " as const;",
    "const projectPolicy = " + projectPolicyJson + " as const;",
    "const routeIds = " + JSON.stringify(staticRouteIds) + " as const;",
    "const routeModules = Object.freeze([",
    ...routeModuleRows.map((row) => "  " + row.rowSource + ","),
    "] as const);",
    ...(routeHeaderSource
      ? ["const routeHeaderPrograms = Object.freeze([", ...routeHeaderSource.programs, "]);"]
      : []),
    "",
    "export function createEntryInput(bootstrap: FilesystemStaticBootstrapPlanV1): StaticDeferredInput {",
    "  if (",
    "    bootstrap.version !== 1 ||",
    "    bootstrap.buildIdentity !== bootstrap.compositionPlan.buildIdentity ||",
    "    bootstrap.routePlan.routeId !== bootstrap.compositionPlan.routeId ||",
    "    bootstrap.routePlan.routeId !== bootstrap.routeRequest.routeId",
    "  )",
    '    throw new TypeError("The static bootstrap, route request, and composition plan identities differ");',
    "  if (!routeIds.some((routeId) => routeId === bootstrap.routePlan.routeId))",
    '    throw new TypeError("The static bootstrap route is outside its selected route roster");',
    "  const selectedRouteModules = routeModules.filter((route) => route.routeId === bootstrap.routePlan.routeId);",
    "  if (selectedRouteModules.length !== 1)",
    '    throw new TypeError("The static bootstrap has no unique selected route module row");',
    ...(routeHeaderSource
      ? [
          "  const selectedRouteHeaderPrograms = routeHeaderPrograms.filter((route) => route.routeId === bootstrap.routePlan.routeId);",
          "  if (selectedRouteHeaderPrograms.length !== 1)",
          '    throw new TypeError("The static bootstrap has no unique selected route-header program");',
        ]
      : []),
    "",
    "  return {",
    "    manifest,",
    "    bootstrap,",
    "    projectPolicy,",
    "    routeModules: Object.freeze(selectedRouteModules),",
    ...(routeHeaderSource
      ? ["    routeHeaderPrograms: Object.freeze(selectedRouteHeaderPrograms),"]
      : []),
    "    maxBoundaryCount: " + maxBoundaryCount + ",",
    "    loadComposition: " + (staticLoadSource?.cases ? "async " : "") + "(routeId: string) => {",
    "      switch (routeId) {",
    ...loads.flatMap((load) => load.split("\n").map((line) => "        " + line)),
    '        default: throw new TypeError("The selected static route has no captured composition");',
    "      }",
    "    },",
    "  };",
    "}",
    "",
  ].join("\n");

  return Object.freeze({
    filename,
    source,
    ...(routeHeaderSource ? { routeHeaderCapture: routeHeaderSource.capture } : {}),
    ...(staticLoadSource ? { staticLoadCapture: staticLoadSource.capture } : {}),
  });
}

/** Generate distinct route-module importers whose load members are checked in STATIC view. */
export function createFilesystemStaticLoadArtifacts(
  root: string,
  records: readonly {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
  }[],
): readonly FilesystemStaticLoadArtifactV1[] {
  if (!root) throw new TypeError("A STATIC load artifact requires a project root");
  const routeIds = new Set<string>();
  const sources = new Set<string>();

  return Object.freeze(
    records.map((record) => {
      if (
        !record.routeId ||
        !isAbsolute(record.sourceFilename) ||
        !/^sha256-[0-9a-f]{64}$/u.test(record.sourceDigest) ||
        routeIds.has(record.routeId) ||
        sources.has(sourceKey(record.sourceFilename))
      )
        throw new TypeError("A STATIC load artifact has repeated or incomplete route evidence");

      routeIds.add(record.routeId);
      sources.add(sourceKey(record.sourceFilename));
      const token = createHash("sha256").update(record.routeId).digest("hex");
      const filename = join(
        root,
        ".hesperia",
        "generated",
        "static-route-artifacts",
        "static-load-" + token + ".ts",
      );
      const relativeSource = relative(dirname(filename), record.sourceFilename).replaceAll(
        "\\",
        "/",
      );
      const specifier = relativeSource.startsWith(".") ? relativeSource : "./" + relativeSource;
      const module = Object.freeze({
        filename,
        source:
          "import routeConfiguration from " +
          JSON.stringify(specifier) +
          ";\n" +
          "export const staticLoad = routeConfiguration.load!;\n",
      });

      return Object.freeze({
        routeId: record.routeId,
        sourceFilename: record.sourceFilename,
        sourceDigest: record.sourceDigest,
        module,
      });
    }),
  );
}

/** Capture row-independent selection and composition metadata in a STATIC-root module. */
export function createFilesystemStaticProviderPlansSource(
  root: string,
  routes: readonly FilesystemStaticProviderRouteSourceV1[],
): FilesystemStaticProviderPlansSource {
  if (!root || routes.length === 0)
    throw new TypeError("A STATIC provider plan source requires selected pages");

  const filename = join(root, ".hesperia", "generated", "static-provider-plans.ts");
  const routeIds = new Set<string>();
  const imports: string[] = [];
  const selectionRows: string[] = [];
  const buildIdentity = routes[0]!.selectionPlan.buildIdentity;
  const renderIdentity = routes[0]!.compositionPlan.renderIdentity;
  const routeTreeIdentity = routes[0]!.selectionPlan.routeTreeIdentity;
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };

  routes.forEach((route, index) => {
    const selection = route.selectionPlan;
    const composition = route.compositionPlan;

    if (
      selection.version !== 1 ||
      !selection.routeId ||
      selection.buildIdentity !== buildIdentity ||
      selection.routeTreeIdentity !== routeTreeIdentity ||
      composition.version !== 1 ||
      composition.routeId !== selection.routeId ||
      composition.buildIdentity !== buildIdentity ||
      composition.renderIdentity !== renderIdentity ||
      composition.projection.producer !== "ssg" ||
      JSON.stringify(composition.projection) !== JSON.stringify(selection.renderTarget) ||
      routeIds.has(selection.routeId)
    )
      throw new TypeError("A STATIC provider plan has crossed route or build identities");

    routeIds.add(selection.routeId);
    const inputName =
      route.inputsDeclarationFilename === undefined ? undefined : "routeInputs" + index;

    if (route.inputsDeclarationFilename !== undefined)
      imports.push(
        "import { routeInputs as " +
          inputName +
          " } from " +
          JSON.stringify(specifier(route.inputsDeclarationFilename)) +
          ";",
      );

    const planJson = JSON.stringify(selection);

    if (planJson === undefined) throw new TypeError("STATIC provider plans must be JSON data");
    selectionRows.push(
      "  Object.freeze({ ..." +
        planJson +
        (inputName === undefined ? "" : ", inputsDeclaration: " + inputName) +
        " }),",
    );
  });

  const source = [
    'import type { StaticSelectionPagePlanV1 } from "@hesperia/hosting/internal";',
    ...imports,
    "",
    "export const staticProviderPlans: readonly StaticSelectionPagePlanV1[] = Object.freeze([",
    ...selectionRows,
    "]);",
    "",
  ].join("\n");

  return Object.freeze({
    filename,
    artifactPath: filesystemStaticProviderPlansArtifactPath,
    source,
  });
}

/** Generate the STATIC-role factory and its own lazy, requestless route action imports. */
export function createFilesystemStaticProviderEntryFactorySource(input: {
  readonly root: string;
  readonly manifest: RouteManifest;
  readonly canonicalMount: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly nativeOwnerSpecifier: string;
  readonly nativeOwnerFilename: string;
  readonly routes: readonly FilesystemStaticProviderRouteSourceV1[];
  readonly staticLoadArtifacts: readonly FilesystemStaticLoadArtifactV1[];
  readonly serverDataBindingSpecifier?: string;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
}): FilesystemStaticProviderFactorySource {
  const {
    root,
    manifest,
    canonicalMount,
    buildIdentity,
    renderIdentity,
    nativeOwnerSpecifier,
    nativeOwnerFilename,
    routes,
    staticLoadArtifacts,
    serverDataBindingSpecifier,
    projectPolicy,
    maxBoundaryCount,
  } = input;

  if (
    !root ||
    !buildIdentity ||
    !renderIdentity ||
    !nativeOwnerSpecifier.startsWith(`./static-provider/${filesystemNativeBootstrapPrefix}/`) ||
    !isAbsolute(nativeOwnerFilename) ||
    !canonicalMount.startsWith("/") ||
    routes.length === 0 ||
    !Number.isSafeInteger(maxBoundaryCount) ||
    maxBoundaryCount <= 0
  )
    throw new TypeError("A STATIC provider factory requires its captured build inputs");

  const routesById = new Map(manifest.routes.map((route) => [route.id, route]));

  if (routesById.size !== manifest.routes.length)
    throw new TypeError("The STATIC provider manifest repeats route identities");

  const loadByRoute = new Map(staticLoadArtifacts.map((artifact) => [artifact.routeId, artifact]));

  if (loadByRoute.size !== staticLoadArtifacts.length)
    throw new TypeError("The STATIC load artifact population repeats route identities");

  const routeIds = new Set<string>();
  const compositionCases: string[] = [];
  const selectionRouteIds: string[] = [];
  const compositionPlanRows: string[] = [];
  const routeModuleImports: string[] = [];
  const routeModuleRows: string[] = [];
  const plansRoutes: FilesystemStaticProviderRouteSourceV1[] = [];
  const filename = join(root, ".hesperia", "generated", "static-provider-input-factory.ts");
  const nativeOwnerSourceSpecifier = filesystemNativeOwnerSourceSpecifier(
    filename,
    nativeOwnerFilename,
  );
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const ancestry = (routeId: string): readonly RouteNode[] | undefined => {
    const find = (
      node: RouteNode,
      parents: readonly RouteNode[],
    ): readonly RouteNode[] | undefined => {
      const chain = [...parents, node];

      if (node.id === routeId) return chain;

      for (const child of node.children) {
        const found = find(child, chain);

        if (found) return found;
      }

      return undefined;
    };

    return find(manifest.root, []);
  };

  for (const route of routes) {
    const plan = route.selectionPlan;
    const routeNode = routesById.get(plan.routeId);
    const chain = ancestry(plan.routeId);

    if (
      !routeNode ||
      !routeNode.files.page ||
      !chain ||
      routeIds.has(plan.routeId) ||
      plan.buildIdentity !== buildIdentity ||
      route.compositionPlan.buildIdentity !== buildIdentity ||
      route.compositionPlan.renderIdentity !== renderIdentity
    )
      throw new TypeError("A STATIC provider route differs from its captured manifest/build");

    routeIds.add(plan.routeId);
    selectionRouteIds.push(plan.routeId);
    plansRoutes.push(route);

    if (routeNode.files.route === undefined) {
      routeModuleRows.push(
        "    Object.freeze({ routeId: " +
          JSON.stringify(plan.routeId) +
          ', kind: "scanner-absent" as const }),',
      );
    } else {
      const routeModuleIndex = routeModuleImports.length;

      routeModuleImports.push(
        "      import(" + JSON.stringify(specifier(routeNode.files.route)) + "),",
      );
      routeModuleRows.push(
        "    Object.freeze({ routeId: " +
          JSON.stringify(plan.routeId) +
          ', kind: "route" as const, routeNamespace: routeNamespaces[' +
          routeModuleIndex +
          "]! }),",
      );
    }

    const compositionPlanJson = JSON.stringify(route.compositionPlan);

    if (compositionPlanJson === undefined)
      throw new TypeError("STATIC composition plans must be JSON data");

    compositionPlanRows.push(
      "  " + JSON.stringify(plan.routeId) + ": Object.freeze(" + compositionPlanJson + "),",
    );
    const actionIds = route.staticLoadRouteIds;

    checkLiteralTagLayers(route.literalTagLayers, route.literalTags, chain);

    if (
      !Array.isArray(route.literalTags) ||
      route.literalTags.some((tag) => typeof tag !== "string" || !tag) ||
      new Set(route.literalTags).size !== route.literalTags.length
    )
      throw new TypeError("A STATIC route has invalid literal tags");

    const expectedActionIds = chain
      .filter((node) => node.files.route && loadByRoute.has(node.id))
      .map((node) => node.id);

    if (
      actionIds.length !== expectedActionIds.length ||
      actionIds.some((actionId, index) => actionId !== expectedActionIds[index])
    )
      throw new TypeError("A STATIC loader program differs from its actual route ancestry");

    const actions = actionIds.map((actionId, actionIndex) => {
      const artifact = loadByRoute.get(actionId);
      const actionRoute = chain.find((node) => node.id === actionId);

      if (
        !artifact ||
        !actionRoute?.files.route ||
        actionRoute.files.route !== artifact.sourceFilename
      )
        throw new TypeError("A STATIC loader action has no exact route source artifact");

      return Object.freeze({ actionId, actionIndex, artifact });
    });
    const actionImports =
      actions.length === 0
        ? '  const actions: MatchedStaticLoadProgramV1["actions"] = Object.freeze([]);\n'
        : "  const actionModules = await Promise.all([\n" +
          actions
            .map(
              ({ artifact }) =>
                "    import(" + JSON.stringify(specifier(artifact.module.filename)) + "),",
            )
            .join("\n") +
          '\n  ]);\n  const actions: MatchedStaticLoadProgramV1["actions"] = Object.freeze([\n' +
          actions
            .map(
              ({ actionId, actionIndex }) =>
                "    Object.freeze({ producingRouteId: " +
                JSON.stringify(actionId) +
                ", load: actionModules[" +
                actionIndex +
                "].staticLoad }),",
            )
            .join("\n") +
          "\n  ]);\n";

    compositionCases.push(
      "case " +
        JSON.stringify(plan.routeId) +
        ": {\n" +
        "  const composition = await import(" +
        JSON.stringify(specifier(route.compositionFilename)) +
        ");\n" +
        actionImports +
        "  return Object.freeze({\n" +
        "    compositionPlan: staticProviderCompositionPlans[" +
        JSON.stringify(plan.routeId) +
        "],\n" +
        "    staticLoadProgram: Object.freeze({ version: 1 as const, actions, literalTags: Object.freeze(" +
        JSON.stringify(route.literalTags) +
        ") }),\n" +
        "    renderComposition: composition.renderComposition,\n" +
        "  });\n" +
        "}",
    );
  }

  const plans = createFilesystemStaticProviderPlansSource(root, plansRoutes);
  const plansSpecifier = specifier(plans.filename);
  const nativeGraphBridgeFilename = join(
    root,
    ".hesperia",
    "generated",
    "static-provider-native-owner-v1.ts",
  );
  const nativeGraphBridge = createFilesystemNativeOwnerBridgeSource(
    nativeGraphBridgeFilename,
    filesystemNativeOwnerSourceSpecifier(nativeGraphBridgeFilename, nativeOwnerFilename),
    buildIdentity,
  );
  const nativeGraphBridgeSpecifier =
    "hesperia:native-graph-bridge:" + buildIdentity + ":static-provider";
  const manifestJson = JSON.stringify(manifest);
  const policyJson = JSON.stringify(projectPolicy);
  const supplierSpecifier =
    serverDataBindingSpecifier === undefined
      ? undefined
      : serverDataBindingSpecifier.startsWith(".")
        ? specifier(join(root, serverDataBindingSpecifier))
        : serverDataBindingSpecifier;

  if (manifestJson === undefined || policyJson === undefined)
    throw new TypeError("The STATIC provider manifest and policy must be JSON data");

  const supplierLoad =
    supplierSpecifier === undefined
      ? ""
      : [
          '  const supplier = await startupImports.start("static-data-binding", () => import(' +
            JSON.stringify(supplierSpecifier) +
            "));",
          '  const supplierDescriptor = Object.getOwnPropertyDescriptor(supplier, "dataBindingForGeneration");',
          '  let dataBindingForGeneration: Input["dataBindingForGeneration"];',
          "  if (supplierDescriptor !== undefined) {",
          '    if (!("value" in supplierDescriptor) || typeof supplierDescriptor.value !== "function")',
          '      throw new TypeError("The configured private module must export a function dataBindingForGeneration");',
          "    dataBindingForGeneration = supplierDescriptor.value;",
          "  }",
        ].join("\n") + "\n";
  const supplierField =
    supplierSpecifier === undefined
      ? ""
      : "    ...(supplierDescriptor === undefined ? {} : { dataBindingForGeneration }),\n";
  const routeModuleLoad =
    routeModuleImports.length === 0
      ? []
      : [
          '  const routeResults = await startupImports.start("route", () => Promise.allSettled([',
          ...routeModuleImports,
          "  ]));",
          "  const routeNamespaces = routeResults.map((result) => {",
          '    if (result.status === "rejected") throw result.reason;',
          "    return result.value;",
          "  });",
        ];
  const source = [
    "import * as nativeOwner from " + JSON.stringify(nativeOwnerSourceSpecifier) + ";",
    'import type { FilesystemStaticCompositionPlanV1, FilesystemStaticProviderServerEntryFactoryInputV1, FilesystemStaticProviderCompositionV1, MatchedStaticLoadProgramV1 } from "@hesperia/hosting/internal";',
    "type Input = FilesystemStaticProviderServerEntryFactoryInputV1;",
    'type StartupImports = { start<T>(role: "static-plans" | "hosting-static-runtime" | "static-data-binding" | "route", invoke: () => Promise<T>): Promise<T> };',
    'type HostingStaticRuntime = Pick<typeof import("@hesperia/hosting/internal"), "createFilesystemStaticProviderServerEntry" | "filesystemStaticProviderServerEntryOwner" | "captureFilesystemStaticProviderRevisionPolicy">;',
    "export { nativeOwner };",
    "const manifest = " + manifestJson + " as const;",
    "const projectPolicy = Object.freeze(" + policyJson + " as const);",
    'const staticProviderCompositionPlans: Readonly<Record<string, Omit<FilesystemStaticCompositionPlanV1, "logicalPathname">>> = Object.freeze({',
    ...compositionPlanRows,
    "});",
    "const selectedRouteIds = Object.freeze(" + JSON.stringify(selectionRouteIds) + " as const);",
    "",
    "export async function __hesperia_create_static_provider_entry_input_v1(startupImports: StartupImports): Promise<{ readonly input: Input; readonly hostingRuntime: HostingStaticRuntime; readonly nativeOwner: typeof nativeOwner }> {",
    "  const [plans, hostingRuntime] = await Promise.all([",
    '    startupImports.start("static-plans", () => import(' +
      JSON.stringify(plansSpecifier) +
      ")),",
    '    startupImports.start("hosting-static-runtime", () => import("@hesperia/hosting/internal")),',
    "  ]);",
    "  if (plans.staticProviderPlans.length !== selectedRouteIds.length || selectedRouteIds.some((routeId, index) => plans.staticProviderPlans[index]?.routeId !== routeId))",
    '    throw new TypeError("The STATIC selection plan roster differs from its captured factory");',
    ...routeModuleLoad,
    '  const routeModules: Input["routeModules"] = Object.freeze([',
    ...routeModuleRows,
    "  ]);",
    supplierLoad,
    "  const input: Input = {",
    "    buildIdentity: " + JSON.stringify(buildIdentity) + ",",
    "    renderIdentity: " + JSON.stringify(renderIdentity) + ",",
    "    manifest,",
    "    canonicalMount: " + JSON.stringify(canonicalMount) + ",",
    "    staticSelectionPlans: plans.staticProviderPlans,",
    "    routeModules,",
    "    projectPolicy,",
    "    maxBoundaryCount: " + maxBoundaryCount + ",",
    supplierField,
    "    loadComposition: async (routeId: string): Promise<FilesystemStaticProviderCompositionV1> => {",
    "      switch (routeId) {",
    ...compositionCases.map((value) => "        " + value),
    '        default: throw new TypeError("The selected STATIC route has no captured composition");',
    "      }",
    "    },",
    "  };",
    "  return Object.freeze({ input, hostingRuntime, nativeOwner });",
    "}",
    "",
  ].join("\n");
  const selection: FilesystemStaticProviderFactorySelectionV1 = Object.freeze({
    version: 1,
    buildIdentity,
    renderIdentity,
    factory: Object.freeze({
      sourceFilename: filename,
      sourceSha256: createHash("sha256").update(source).digest("hex"),
      artifactPath: filesystemStaticProviderFactoryArtifactPath,
      exportName: "__hesperia_create_static_provider_entry_input_v1",
    }),
    plans: Object.freeze({
      sourceFilename: plans.filename,
      sourceSha256: createHash("sha256").update(plans.source).digest("hex"),
      exportName: "staticProviderPlans",
    }),
  });

  return Object.freeze({
    filename,
    source,
    artifactPath: filesystemStaticProviderFactoryArtifactPath,
    plans,
    nativeGraphBridge,
    nativeGraphBridgeArtifactPath: filesystemStaticProviderNativeBridgeArtifactPath,
    nativeGraphBridgeSpecifier,
    selection,
  });
}

/** Join static selection metadata into the actual request-role entry input. */
export function createFilesystemRequestStaticSelectionInputSource(input: {
  readonly root: string;
  readonly requestInputFilename: string;
  readonly staticPlansFilename: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeTreeIdentity: string;
}): VirtualModule {
  const {
    root,
    requestInputFilename,
    staticPlansFilename,
    buildIdentity,
    renderIdentity,
    routeTreeIdentity,
  } = input;

  if (!root || !buildIdentity || !renderIdentity || !routeTreeIdentity)
    throw new TypeError("A request static-selection input requires its exact build roster");

  const filename = join(root, ".hesperia", "generated", "request-static-selection-input.ts");
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const source = [
    "import { createEntryInput as createRequestInput } from " +
      JSON.stringify(specifier(requestInputFilename)) +
      ";",
    "import { staticProviderPlans } from " + JSON.stringify(specifier(staticPlansFilename)) + ";",
    'import type { createFilesystemServerEntry } from "@hesperia/hosting/internal";',
    "type RequestInput = ReturnType<typeof createRequestInput>;",
    'type StaticSelectionFields = Pick<Parameters<typeof createFilesystemServerEntry>[0], "staticSelectionPlans" | "staticSelectionRenderIdentity" | "staticPolicyRouteModules">;',
    "type Input = RequestInput & StaticSelectionFields;",
    "",
    "export function createEntryInput(",
    "  buildIdentity: Parameters<typeof createRequestInput>[0],",
    "  plans: Parameters<typeof createRequestInput>[1],",
    "  routeData: Parameters<typeof createRequestInput>[2],",
    '  routeModules: NonNullable<Parameters<typeof createFilesystemServerEntry>[0]["staticPolicyRouteModules"]>,',
    "): Input {",
    "  if (buildIdentity !== " + JSON.stringify(buildIdentity) + " ||",
    "    staticProviderPlans.some((plan) => plan.buildIdentity !== buildIdentity || plan.routeTreeIdentity !== " +
      JSON.stringify(routeTreeIdentity) +
      "))",
    '    throw new TypeError("The request static-selection roster differs from its STATIC role");',
    "  const requestInput = createRequestInput(buildIdentity, plans, routeData);",
    "  return Object.freeze({",
    "    ...requestInput,",
    "    staticSelectionPlans: staticProviderPlans,",
    "    staticSelectionRenderIdentity: " + JSON.stringify(renderIdentity) + ",",
    "    staticPolicyRouteModules: routeModules,",
    "  });",
    "}",
    "",
  ].join("\n");

  return Object.freeze({ filename, source });
}

/**
 * Generate one static Native entry that admits the complete finite route and row population.
 *
 * The Native bridge remains the sole entry/capability owner. The input factory and graph plan
 * module are evaluated only while the bridge constructs that entry.
 *
 * @param root Captured application root.
 * @param staticInputFilename Generated finite input factory module.
 * @param staticRuntimeFilename Actual captured Hosting constructor module.
 * @param nativeOwnerSpecifier Relative staged import to the captured NativeModuleParent bridge.
 * @param plansFilename Generated finite identity graph and population module.
 * @param buildIdentity Build identity shared by all plans and the entry.
 * @param renderIdentity Render identity shared by all plans and the entry.
 * @param nativeOwnerFilename Absolute physical filename of the captured NativeModuleParent module.
 * @returns The private static entry and its Native owner bridge source.
 * @throws TypeError when the staged bridge import escapes its prefix or the owner has no
 * issuer-relative physical path.
 */
export function createFilesystemStaticBuildServerEntrySource(
  root: string,
  staticInputFilename: string,
  staticRuntimeFilename: string,
  nativeOwnerSpecifier: string,
  plansFilename: string,
  buildIdentity: string,
  renderIdentity: string,
  nativeOwnerFilename: string,
): FilesystemStaticServerEntrySources {
  const filename = join(root, ".hesperia", "generated", "static-entry.ts");
  const bridgeFilename = join(
    dirname(filename),
    filesystemNativeOwnerBridgeArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const nativeOwnerArtifactPath = nativeOwnerSpecifier.replaceAll("\\", "/");

  if (
    !nativeOwnerArtifactPath.startsWith("./" + filesystemNativeBootstrapPrefix + "/") ||
    nativeOwnerArtifactPath.split("/").some((segment) => segment === "..")
  )
    throw new TypeError("The native-owner import must remain inside its captured bootstrap prefix");

  const nativeOwnerPath = filesystemNativeOwnerSourceSpecifier(bridgeFilename, nativeOwnerFilename);

  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const bridgeSpecifier = specifier(bridgeFilename);
  const staticInputSpecifier = specifier(staticInputFilename);
  const staticRuntimePath = relative(dirname(filename), staticRuntimeFilename).replaceAll(
    "\\",
    "/",
  );
  const staticRuntimeSpecifier = staticRuntimePath.startsWith(".")
    ? staticRuntimePath
    : "./" + staticRuntimePath;
  const plansSpecifier = specifier(plansFilename);
  const source = [
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "",
    "import type { createFilesystemStaticServerEntry, filesystemStaticServerEntryOwner, FilesystemStaticBuildServerEntryInputV1 } from " +
      JSON.stringify(staticRuntimeSpecifier) +
      ";",
    'import type { ClosedClosureBindingsV1 } from "hesperia/runtime";',
    "",
    "type StaticInput = FilesystemStaticBuildServerEntryInputV1;",
    'type DeferredStaticInput = Omit<StaticInput, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "type StaticEntry = ReturnType<typeof createFilesystemStaticServerEntry>;",
    "type StaticOwner = ReturnType<typeof filesystemStaticServerEntryOwner>;",
    "",
    "let constructEntry: ((input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => Promise<{ readonly entry: StaticEntry; readonly companion: StaticOwner }>) | undefined;",
    "const createInput = async (startupImports: Parameters<Parameters<typeof bridge.createEntry>[0]>[0]): Promise<DeferredStaticInput> => {",
    "  const [factory, plansModule, staticRuntime] = await Promise.all([",
    '    startupImports.start("request-input", () => import(' +
      JSON.stringify(staticInputSpecifier) +
      ")),",
    '    startupImports.start("plans", () => import(' + JSON.stringify(plansSpecifier) + ")),",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    "  ]);",
    "  const population = plansModule.population;",
    "  if (",
    "    population.version !== 1 ||",
    "    population.buildIdentity !== " + JSON.stringify(buildIdentity) + " ||",
    "    population.renderIdentity !== " + JSON.stringify(renderIdentity) + " ||",
    "    population.plans !== plansModule.plans",
    "  )",
    '    throw new TypeError("The finite static population differs from its captured graph module");',
    "  constructEntry = async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    const staticInput: StaticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = staticRuntime.createFilesystemStaticServerEntry(staticInput);",
    "    return { entry, companion: staticRuntime.filesystemStaticServerEntryOwner(entry) };",
    "  };",
    "  return factory.createEntryInput(population);",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
    "",
  ].join("\n");
  const nativeOwnerBridge = createFilesystemNativeOwnerBridgeSource(
    bridgeFilename,
    nativeOwnerPath,
    buildIdentity,
  );

  return Object.freeze({
    filename,
    source,
    artifactPath: filesystemStaticServerEntryArtifactPath,
    nativeOwnerBridge,
    nativeOwnerBridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });
}

/**
 * Generate the fixed wrapper for one static input module and one actual Hosting namespace.
 *
 * The wrapper admits exactly one bootstrap page, retains its build identity, and calls the actual
 * static constructor and owner getter from the captured Hosting module. The bridge continues to
 * use the existing native entry capability and five-field owner companion.
 *
 * @param root - Captured application root.
 * @param staticInputFilename - Generated module exporting createEntryInput for the static plan.
 * @param staticRuntimeFilename - Actual captured Hosting module with the static constructor.
 * @param nativeOwnerSpecifier - Relative staged import to the captured NativeModuleParent bridge.
 * @param plansFilename - Generated module exporting the complete static bootstrap plan list.
 * @param buildIdentity - Build identity shared by the static plan and admitted entry.
 * @param nativeOwnerFilename - Absolute physical filename of the captured NativeModuleParent module.
 * @returns The private static entry wrapper and its actual native-owner bridge source.
 * @throws TypeError if the staged import escapes its prefix or the owner has no issuer-relative
 * physical path.
 */
export function createFilesystemStaticServerEntrySource(
  root: string,
  staticInputFilename: string,
  staticRuntimeFilename: string,
  nativeOwnerSpecifier: string,
  plansFilename: string,
  buildIdentity: string,
  nativeOwnerFilename: string,
): FilesystemStaticServerEntrySources {
  const filename = join(root, ".hesperia", "generated", "static-entry.ts");
  const bridgeFilename = join(
    dirname(filename),
    filesystemNativeOwnerBridgeArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const nativeOwnerArtifactPath = nativeOwnerSpecifier.replaceAll("\\", "/");

  if (
    !nativeOwnerArtifactPath.startsWith("./" + filesystemNativeBootstrapPrefix + "/") ||
    nativeOwnerArtifactPath.split("/").some((segment) => segment === "..")
  )
    throw new TypeError("The native-owner import must remain inside its captured bootstrap prefix");

  const nativeOwnerPath = filesystemNativeOwnerSourceSpecifier(bridgeFilename, nativeOwnerFilename);

  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const bridgeSpecifier = specifier(bridgeFilename);
  const staticInputSpecifier = specifier(staticInputFilename);
  const staticRuntimePath = relative(dirname(filename), staticRuntimeFilename).replaceAll(
    "\\",
    "/",
  );
  const staticRuntimeSpecifier = staticRuntimePath.startsWith(".")
    ? staticRuntimePath
    : "./" + staticRuntimePath;
  const plansSpecifier = specifier(plansFilename);
  const source = [
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "",
    "import type { createFilesystemStaticServerEntry, filesystemStaticServerEntryOwner } from " +
      JSON.stringify(staticRuntimeSpecifier) +
      ";",
    'import type { ClosedClosureBindingsV1 } from "hesperia/runtime";',
    "",
    "type StaticInput = Parameters<typeof createFilesystemStaticServerEntry>[0];",
    'type DeferredStaticInput = Omit<StaticInput, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "type StaticEntry = ReturnType<typeof createFilesystemStaticServerEntry>;",
    "type StaticOwner = ReturnType<typeof filesystemStaticServerEntryOwner>;",
    "",
    "let constructEntry: ((input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => Promise<{ readonly entry: StaticEntry; readonly companion: StaticOwner }>) | undefined;",
    "const createInput = async (startupImports: Parameters<Parameters<typeof bridge.createEntry>[0]>[0]): Promise<DeferredStaticInput> => {",
    "  const [factory, plansModule, staticRuntime] = await Promise.all([",
    '    startupImports.start("request-input", () => import(' +
      JSON.stringify(staticInputSpecifier) +
      ")),",
    '    startupImports.start("plans", () => import(' + JSON.stringify(plansSpecifier) + ")),",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    "  ]);",
    "  const plans = plansModule.plans;",
    "  if (!Array.isArray(plans) || plans.length !== 1)",
    '    throw new TypeError("The static entry requires exactly one captured bootstrap plan");',
    "  const bootstrap = plans[0];",
    "  if (!bootstrap || bootstrap.buildIdentity !== " + JSON.stringify(buildIdentity) + ")",
    '    throw new TypeError("The static bootstrap plan belongs to a different build identity");',
    "  constructEntry = async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    const staticInput: StaticInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = staticRuntime.createFilesystemStaticServerEntry(staticInput);",
    "    return { entry, companion: staticRuntime.filesystemStaticServerEntryOwner(entry) };",
    "  };",
    "  return factory.createEntryInput(bootstrap);",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input: DeferredStaticInput, pair: ClosedClosureBindingsV1) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
    "",
  ].join("\n");
  const nativeOwnerBridge = createFilesystemNativeOwnerBridgeSource(
    bridgeFilename,
    nativeOwnerPath,
    buildIdentity,
  );

  return Object.freeze({
    filename,
    source,
    artifactPath: filesystemStaticServerEntryArtifactPath,
    nativeOwnerBridge,
    nativeOwnerBridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });
}

/**
 * Generate the row-independent private entry for one captured route's actual entries callback.
 *
 * @param root Captured project root used for the entry and bridge module identities.
 * @param routeId Exact selected scanner page route identity used for its unique source path.
 * @param staticRuntimeFilename Actual captured Hosting module that exports the private entries factory.
 * @param nativeOwnerSpecifier Relative staged import to the captured NativeModuleParent bridge.
 * @param entriesImporterFilename Actual generated importer for the authored entries member.
 * @param routeFilename Original route module that owns the entries callback.
 * @param buildIdentity Identity shared by the bridge and entries entry.
 * @param projectPolicy Captured project policy used to create the real Host session.
 * @param maxBoundaryCount Positive boundary limit retained by the Host session.
 * @param nativeOwnerFilename Absolute physical filename of the captured NativeModuleParent module.
 * @returns A route-unique pre-row module with a shared Native bridge and fixed map artifact paths.
 * @throws TypeError when the staged import escapes its prefix, the owner has no issuer-relative
 * physical path, or policy is not JSON data.
 */
export function createFilesystemStaticEntriesEntrySource(
  root: string,
  routeId: string,
  staticRuntimeFilename: string,
  nativeOwnerSpecifier: string,
  entriesImporterFilename: string,
  routeFilename: string,
  buildIdentity: string,
  projectPolicy: CompiledProjectPolicy,
  maxBoundaryCount: number,
  nativeOwnerFilename: string,
): FilesystemStaticEntriesEntrySources {
  if (!routeId || !buildIdentity)
    throw new TypeError(
      "A finite static entries source requires its exact build and route identities",
    );

  const token = createHash("sha256")
    .update(buildIdentity + "\0" + routeId)
    .digest("hex")
    .slice(0, 24);
  const filename = join(
    root,
    ".hesperia",
    "generated",
    "static-entries",
    token,
    "static-entries-entry.ts",
  );
  const bridgeFilename = join(
    root,
    ".hesperia",
    "generated",
    "static-entries",
    filesystemNativeOwnerBridgeArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const nativeOwnerArtifactPath = nativeOwnerSpecifier.replaceAll("\\", "/");
  const projectPolicyJson = JSON.stringify(projectPolicy);

  if (projectPolicyJson === undefined)
    throw new TypeError("The captured static project policy must be JSON data");

  if (
    !nativeOwnerArtifactPath.startsWith("./" + filesystemNativeBootstrapPrefix + "/") ||
    nativeOwnerArtifactPath.split("/").some((segment) => segment === "..")
  )
    throw new TypeError("The native-owner import must remain inside its captured bootstrap prefix");

  const nativeOwnerPath = filesystemNativeOwnerSourceSpecifier(bridgeFilename, nativeOwnerFilename);

  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : "./" + path;
  };
  const bridgeSpecifier = specifier(bridgeFilename);
  const entriesImporterSpecifier = specifier(entriesImporterFilename);
  const routeSpecifier = specifier(routeFilename);
  const staticRuntimePath = relative(dirname(filename), staticRuntimeFilename).replaceAll(
    "\\",
    "/",
  );
  const staticRuntimeSpecifier = staticRuntimePath.startsWith(".")
    ? staticRuntimePath
    : "./" + staticRuntimePath;
  const source = [
    "import * as bridge from " + JSON.stringify(bridgeSpecifier) + ";",
    "",
    "import type { createFilesystemStaticEntriesEntry, filesystemStaticEntriesEntryOwner } from " +
      JSON.stringify(staticRuntimeSpecifier) +
      ";",
    'import type { ClosedClosureBindingsV1 } from "hesperia/runtime";',
    "",
    "type StaticEntriesInput = Parameters<typeof createFilesystemStaticEntriesEntry>[0];",
    'type DeferredStaticEntriesInput = Omit<StaticEntriesInput, "nativeRuntime" | "moduleCustody" | "closureBindings">;',
    "type StaticEntriesEntry = ReturnType<typeof createFilesystemStaticEntriesEntry>;",
    "type StaticEntriesOwner = ReturnType<typeof filesystemStaticEntriesEntryOwner>;",
    "",
    "let constructEntry: ((input: DeferredStaticEntriesInput, pair: ClosedClosureBindingsV1) => Promise<{ readonly entry: StaticEntriesEntry; readonly companion: StaticEntriesOwner }>) | undefined;",
    "const projectPolicy = Object.freeze(" + projectPolicyJson + " as const);",
    "const maxBoundaryCount = " + maxBoundaryCount + ";",
    "const createInput = async (startupImports: Parameters<Parameters<typeof bridge.createEntry>[0]>[0]): Promise<DeferredStaticEntriesInput> => {",
    "  const [factory, routeImporterNamespace, routeNamespace] = await Promise.all([",
    '    startupImports.start("hosting-runtime", () => import(' +
      JSON.stringify(staticRuntimeSpecifier) +
      ")),",
    '    startupImports.start("entries-importer", () => import(' +
      JSON.stringify(entriesImporterSpecifier) +
      ")),",
    '    startupImports.start("route", () => import(' + JSON.stringify(routeSpecifier) + ")),",
    "  ]);",
    "  constructEntry = async (input: DeferredStaticEntriesInput, pair: ClosedClosureBindingsV1) => {",
    "    const staticInput: StaticEntriesInput = {",
    "      ...input,",
    "      nativeRuntime: bridge.__hesperia_native_owner_v1,",
    "      moduleCustody: bridge.moduleCustody,",
    "      closureBindings: pair,",
    "    };",
    "    const entry = factory.createFilesystemStaticEntriesEntry(staticInput);",
    "    return { entry, companion: factory.filesystemStaticEntriesEntryOwner(entry) };",
    "  };",
    "  return {",
    "    buildIdentity: " + JSON.stringify(buildIdentity) + ",",
    "    projectPolicy,",
    "    maxBoundaryCount,",
    "    routeImporterNamespace,",
    "    routeNamespace,",
    "  };",
    "};",
    "const entry = await bridge.createEntry(",
    "  createInput,",
    "  bridge.entryCapability,",
    "  async (input: DeferredStaticEntriesInput, pair: ClosedClosureBindingsV1) => {",
    "    if (!constructEntry)",
    '      throw new TypeError("The captured static Hosting factory was not initialized");',
    "    return constructEntry(input, pair);",
    "  },",
    ");",
    "",
    "export default entry;",
    "export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);",
    "",
  ].join("\n");
  const nativeOwnerBridge = createFilesystemNativeOwnerBridgeSource(
    bridgeFilename,
    nativeOwnerPath,
    buildIdentity,
  );

  return Object.freeze({
    filename,
    source,
    artifactPath: filesystemStaticEntriesEntryArtifactPath,
    nativeOwnerBridge,
    nativeOwnerBridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });
}

function filesystemNativeOwnerSourceSpecifier(
  bridgeFilename: string,
  nativeOwnerFilename: string,
): string {
  if (!isAbsolute(bridgeFilename))
    throw new TypeError("The generated native-owner bridge filename must be absolute");

  if (!isAbsolute(nativeOwnerFilename))
    throw new TypeError("The captured native-owner filename must be absolute");

  const path = relative(dirname(bridgeFilename), nativeOwnerFilename);

  if (!path || isAbsolute(path) || /^[A-Za-z]:[\\/]/u.test(path))
    throw new TypeError("The captured native-owner filename has no issuer-relative import path");

  const specifier = path.replaceAll("\\", "/");

  return specifier.startsWith("./") || specifier.startsWith("../") ? specifier : "./" + specifier;
}

function createFilesystemNativeOwnerBridgeSource(
  filename: string,
  nativeOwnerPath: string,
  buildIdentity: string,
): VirtualModule {
  return Object.freeze({
    filename,
    source: [
      "import { createNativeModuleEntryBridge } from " + JSON.stringify(nativeOwnerPath) + ";",
      "",
      "const bridge = createNativeModuleEntryBridge(" + JSON.stringify(buildIdentity) + ");",
      "export const __hesperia_native_owner_v1 = bridge.nativeRuntime;",
      "export const version = 3;",
      "export const buildIdentity = " + JSON.stringify(buildIdentity) + ";",
      "export const entryCapability = bridge.entryCapability;",
      "export const moduleCustody = bridge.moduleCustody;",
      "export const admitRequestScope = bridge.admitRequestScope;",
      "export const observeSelectedRequest = bridge.observeSelectedRequest;",
      "export const admitClosureBindings = bridge.admitClosureBindings;",
      "export const failEntryBootstrap = bridge.failEntryBootstrap;",
      "export const acquireGraphConstruction = bridge.acquireGraphConstruction;",
      "export const runRequestSessionLifetime = bridge.runRequestSessionLifetime;",
      "export const createEntry = bridge.createEntry;",
      "export const ownerForEntry = bridge.ownerForEntry;",
      "",
    ].join("\n"),
  });
}

/** Generate one route-bound browser entry for its actual paired resume declarations. */
export function createFilesystemResumeEntrySource(input: {
  readonly root: string;
  readonly token: string;
  readonly plan: FilesystemResumePlan;
  readonly maxBoundaryCount: number;
  readonly channelDefaults: unknown;
  readonly hasConfiguration: boolean;
  readonly descriptorModules: readonly {
    readonly moduleId: string;
    readonly descriptors: string;
    readonly definitions?: string;
  }[];
}): FilesystemResumeEntrySource {
  if (!/^[a-f0-9]{16,64}$/u.test(input.token))
    throw new TypeError("The captured resume asset token must be lowercase hexadecimal");

  const filename = join(
    input.root,
    ".hesperia",
    "generated",
    "resume",
    `resume-${input.token}.mts`,
  );
  const descriptorImports = input.descriptorModules.map(
    (_module, index) =>
      `const resumeModule${index} = await import(${JSON.stringify(`hesperia-resume-module:${index}`)});`,
  );
  const descriptors = input.descriptorModules.map(
    (_module, index) =>
      `...resumeModule${index}[${JSON.stringify(input.descriptorModules[index]!.descriptors)}]`,
  );
  const definitions = input.descriptorModules.flatMap((module, index) =>
    module.definitions
      ? [
          `...resumeModule${index}[${JSON.stringify(module.definitions)}].map((item: ResumeDefinitionSource) => ({
  moduleId: ${JSON.stringify(module.moduleId)},
  componentId: item.componentId,
  definition: item.definition,
}))`,
        ]
      : [],
  );
  const plan = JSON.stringify(input.plan);
  const channelDefaults = JSON.stringify(input.channelDefaults);
  const carrierSource =
    input.plan.routePlan.version === 1
      ? `const carriers = document.querySelectorAll<HTMLScriptElement>("script[type=\\"application/json\\"][data-hesperia-resume]");

if (carriers.length !== 1 || carriers[0]!.textContent === null)
  throw new TypeError("The server document must contain exactly one resume carrier");
`
      : "";
  const carrierInput =
    input.plan.routePlan.version === 1 ? "  carrierText: carriers[0]!.textContent," : "";
  const completeBoundaryCount =
    input.plan.routePlan.version === 1 ? `  maxBoundaryCount: ${input.maxBoundaryCount},\n` : "";

  if (plan === undefined || channelDefaults === undefined)
    throw new TypeError("The selected resume plan and channel defaults must be JSON data");

  if (!Number.isSafeInteger(input.maxBoundaryCount) || input.maxBoundaryCount <= 0)
    throw new TypeError(
      "The native progressive policy must provide a positive boundary-count limit",
    );

  const bootstrapImport =
    input.plan.routePlan.version === 2
      ? `import { bootstrapFilesystemResumeEntry } from "hesperia/runtime";
import type { bootstrapFilesystemResume } from "hesperia/runtime";`
      : `import { bootstrapFilesystemResume } from "hesperia/runtime";`;
  const bootstrapFunction =
    input.plan.routePlan.version === 2
      ? "bootstrapFilesystemResumeEntry"
      : "bootstrapFilesystemResume";
  const source = `${bootstrapImport}

type ResumeDefinitionSource = Pick<
  Awaited<ReturnType<Parameters<typeof bootstrapFilesystemResume>[1]["loadDescriptors"]>>["definitions"][number],
  "componentId" | "definition"
>;

${carrierSource}

await ${bootstrapFunction}(window, {
  channelDefaults: ${channelDefaults},
  plan: ${plan},
${completeBoundaryCount}
  selectedMount: { kind: "managed-resume-entry", entryURL: import.meta.url },
${carrierInput}
  loadConfiguration: () => ${input.hasConfiguration ? `import("hesperia-app-resume-configuration").then(module => module.default)` : `({})`},
  loadShell: () => import("hesperia-app-resume-shell").then(module => module.default),
  loadRoutes: () => import("hesperia-app-resume-routes").then(module => module.default),
  loadDescriptors: async () => {
    ${descriptorImports.join("\n    ")}
    return {
      descriptors: [${descriptors.join(",")}],
      definitions: [${definitions.join(",")}],
    };
  },
  loadStyles: () => undefined,
});
`;

  return Object.freeze({
    filename,
    source,
    assetPath: `/assets/resume-${input.token}.mjs`,
  });
}

/**
 * Generate a private root that exports live references from the actual paired resume modules.
 *
 * The root makes the actual paired resume modules inputs to the static target's private closure even when the generated page does not hydrate.
 * It never reads a carrier, calls a runtime bootstrap, or creates a public resume asset.
 *
 * @param input - Captured root, route token, and actual paired descriptor/definition exports.
 * @returns A generated private module whose exports retain the selected compiler values.
 * @throws TypeError if the route token or actual paired module population is invalid.
 */
export function createFilesystemStaticQualificationSource(
  input: FilesystemStaticQualificationInput,
): FilesystemStaticQualificationSource {
  if (!/^[a-f0-9]{16,64}$/u.test(input.token))
    throw new TypeError("The static qualification token must be lowercase hexadecimal");

  if (!Array.isArray(input.descriptorModules) || input.descriptorModules.length === 0)
    throw new TypeError("Static qualification requires the actual paired resume modules");

  const moduleIds = new Set<string>();

  for (const module of input.descriptorModules) {
    if (!module.moduleId || moduleIds.has(module.moduleId))
      throw new TypeError("Static qualification module identities must be non-empty and unique");

    if (!module.descriptors || (module.definitions !== undefined && !module.definitions))
      throw new TypeError("Static qualification exports must name actual paired values");

    moduleIds.add(module.moduleId);
  }

  const filename = join(
    input.root,
    ".hesperia",
    "generated",
    "static-qualification",
    input.token + ".mts",
  );
  const imports = input.descriptorModules.map(
    (_module, index) =>
      "const qualificationModule" +
      index +
      " = await import(" +
      JSON.stringify("hesperia-resume-module:" + index) +
      ");",
  );
  const moduleReferences = input.descriptorModules.map(
    (_module, index) => "qualificationModule" + index,
  );
  const descriptors = input.descriptorModules.map(
    (module, index) =>
      "...qualificationModule" + index + "[" + JSON.stringify(module.descriptors) + "]",
  );
  const definitions = input.descriptorModules.flatMap((module, index) =>
    module.definitions === undefined
      ? []
      : [
          "...qualificationModule" +
            index +
            "[" +
            JSON.stringify(module.definitions) +
            "].map((item) => Object.freeze({ moduleId: " +
            JSON.stringify(module.moduleId) +
            ", componentId: item.componentId, definition: item.definition }))",
        ],
  );
  const source = [
    ...imports,
    "export const qualification = Object.freeze({",
    "  modules: Object.freeze([" + moduleReferences.join(", ") + "]),",
    "  descriptors: Object.freeze([" + descriptors.join(", ") + "]),",
    "  definitions: Object.freeze([" + definitions.join(", ") + "]),",
    "});",
    "",
  ].join("\n");

  return Object.freeze({
    filename,
    source,
    assetPath: "static-qualification/" + input.token + ".mjs",
  });
}

/**
 * @internal Generate the final wrapper around the actual deferred entry factory.
 * @param root Captured application root.
 * @param requestFilename Generated factory module selected for the final native entry.
 * @param requestRuntimeFilename Same request runtime selected when generating that factory.
 * @param nativeOwnerSpecifier Relative staged artifact specifier for the captured native-owner module.
 * @param plansFilename Producer-issued checked plans module exporting its actual `plans` value.
 * @param buildIdentity Captured build identity shared by the entry and checked plans.
 * @param nativeOwnerFilename Absolute physical filename of the captured NativeModuleParent module.
 * The generated bridge import is relative to the bridge's physical source filename.
 * @param routeData Optional checked browser route-data dispatcher bound to this exact emitted entry.
 * @param staticPolicyRoutes Checked joint request pages and their scanned route-file selections.
 * @returns The final entry wrapper and its exact relative native-owner bridge source.
 * @throws TypeError if the staged import escapes its prefix or the owner has no issuer-relative
 * physical path.
 */
const filesystemServerEntryRequests = new WeakMap<
  VirtualModule,
  { readonly filename: string; readonly specifier: string }
>();

/** Read the request input actually emitted by this generated server entry. */
export function generatedFilesystemServerEntryRequest(
  entry: VirtualModule,
): { readonly filename: string; readonly specifier: string } | undefined {
  return filesystemServerEntryRequests.get(entry);
}

function filesystemRequestInputSpecifier(entryFilename: string, target: string): string {
  const path = relative(dirname(entryFilename), target).replaceAll("\\", "/");

  return path.startsWith(".") ? path : `./${path}`;
}

export function createFilesystemServerEntrySource(
  root: string,
  requestFilename: string,
  requestRuntimeFilename: string,
  nativeOwnerSpecifier: string,
  plansFilename: string,
  buildIdentity: string,
  nativeOwnerFilename: string,
  routeData?: {
    readonly renderIdentity: string;
    readonly serverEntry: { readonly path: string; readonly exportName: "default" };
  },
  requestImports = false,
  staticPolicyRoutes?: readonly { readonly routeId: string; readonly filename?: string }[],
): FilesystemServerEntrySources {
  const filename = join(root, ".hesperia", "generated", "server-entry.ts");

  if (
    routeData &&
    (!routeData.renderIdentity ||
      routeData.serverEntry.path !== filesystemServerEntryArtifactPath ||
      routeData.serverEntry.exportName !== "default")
  )
    throw new TypeError(
      "The route-data descriptor must identify the actual generated server entry",
    );

  const bridgeFilename = join(
    dirname(filename),
    filesystemNativeOwnerBridgeArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const nativeOwnerArtifactPath = nativeOwnerSpecifier.replaceAll("\\", "/");

  if (
    !nativeOwnerArtifactPath.startsWith(`./${filesystemNativeBootstrapPrefix}/`) ||
    nativeOwnerArtifactPath.split("/").some((segment) => segment === "..")
  )
    throw new TypeError("The native-owner import must remain inside its captured bootstrap prefix");

  const nativeOwnerPath = filesystemNativeOwnerSourceSpecifier(bridgeFilename, nativeOwnerFilename);

  const requestRuntimePath = relative(dirname(filename), requestRuntimeFilename).replaceAll(
    "\\",
    "/",
  );
  const requestRuntimeSpecifier = requestRuntimePath.startsWith(".")
    ? requestRuntimePath
    : `./${requestRuntimePath}`;
  const wrapper = createFilesystemServerEntryWrapper(
    filename,
    bridgeFilename,
    requestFilename,
    requestRuntimeSpecifier,
    plansFilename,
    buildIdentity,
    routeData,
    requestImports,
    staticPolicyRoutes,
  );
  const nativeOwnerBridge: VirtualModule = Object.freeze({
    filename: bridgeFilename,
    source: `import { createNativeModuleEntryBridge } from ${JSON.stringify(nativeOwnerPath)};

const bridge = createNativeModuleEntryBridge(${JSON.stringify(buildIdentity)});
export const __hesperia_native_owner_v1 = bridge.nativeRuntime;
export const version = 3;
export const buildIdentity = ${JSON.stringify(buildIdentity)};
export const entryCapability = bridge.entryCapability;
export const moduleCustody = bridge.moduleCustody;
export const admitRequestScope = bridge.admitRequestScope;
export const observeSelectedRequest = bridge.observeSelectedRequest;
export const admitClosureBindings = bridge.admitClosureBindings;
export const failEntryBootstrap = bridge.failEntryBootstrap;
export const acquireGraphConstruction = bridge.acquireGraphConstruction;
${requestImports ? "export const isNativeRequestImportOwner = bridge.isNativeRequestImportOwner;\nexport const requestOwnedModuleImport = bridge.requestOwnedModuleImport;\n" : ""}export const runRequestSessionLifetime = bridge.runRequestSessionLifetime;
export const createEntry = bridge.createEntry;
export const ownerForEntry = bridge.ownerForEntry;
`,
  });

  const entry = Object.freeze({
    ...wrapper,
    nativeOwnerBridge,
    nativeOwnerBridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });

  filesystemServerEntryRequests.set(
    entry,
    Object.freeze({
      filename: requestFilename,
      specifier: filesystemRequestInputSpecifier(filename, requestFilename),
    }),
  );
  return entry;
}

/** Private producer selection for an unregistered per-owner construction role. */
export interface FilesystemPerOwnerFactorySelectionV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly logicalEntry: { readonly path: string; readonly exportName: "default" };
  readonly routeData?: {
    readonly renderIdentity: string;
    readonly serverEntry: { readonly path: string; readonly exportName: "default" };
  };
  readonly factory: {
    readonly sourceFilename: string;
    readonly sourceSha256: string;
    readonly artifactPath: string;
    readonly exportName: "__hesperia_create_per_owner_entry_input_v1";
  };
}

/** Generate the private input loader for one per-owner entry construction. @internal */
export function createFilesystemPerOwnerEntryFactorySource(
  root: string,
  requestFilename: string,
  requestRuntimeFilename: string,
  plansFilename: string,
  buildIdentity: string,
  routeData?: FilesystemPerOwnerFactorySelectionV1["routeData"],
): VirtualModule & {
  readonly artifactPath: string;
  readonly selection: FilesystemPerOwnerFactorySelectionV1;
} {
  const filename = join(root, ".hesperia", "generated", "per-owner-entry-factory.ts");

  if (
    !buildIdentity ||
    (routeData &&
      (!routeData.renderIdentity ||
        routeData.serverEntry.path !== filesystemServerEntryArtifactPath ||
        routeData.serverEntry.exportName !== "default"))
  )
    throw new TypeError(
      "The per-owner factory requires its captured build and logical route-data entry",
    );

  const logicalEntry = Object.freeze({
    path: filesystemServerEntryArtifactPath,
    exportName: "default" as const,
  });
  const selectedRouteData =
    routeData === undefined
      ? undefined
      : Object.freeze({
          renderIdentity: routeData.renderIdentity,
          serverEntry: logicalEntry,
        });
  const routeDataArgument =
    selectedRouteData === undefined ? "" : ", " + JSON.stringify(selectedRouteData);

  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : `./${path}`;
  };
  const requestRuntimeSpecifier = specifier(requestRuntimeFilename);
  const source = `import type { createFilesystemServerEntry, filesystemServerEntryOwner } from ${JSON.stringify(requestRuntimeSpecifier)};

type RequestInput = Parameters<typeof createFilesystemServerEntry>[0];
type DeferredRequestInput = Omit<RequestInput, "nativeRuntime" | "closureBindings" | "moduleCustody" | "runRequestSessionLifetime">;
type RequestRuntime = {
  readonly createFilesystemServerEntry: typeof createFilesystemServerEntry;
  readonly filesystemServerEntryOwner: typeof filesystemServerEntryOwner;
};

type StartupImports = {
  start<T>(role: "request-input" | "plans" | "hosting-runtime", invoke: () => Promise<T>): Promise<T>;
};

export async function __hesperia_create_per_owner_entry_input_v1(startupImports: StartupImports): Promise<{
  readonly input: DeferredRequestInput;
  readonly requestRuntime: RequestRuntime;
}> {
  const [factory, plansModule, requestRuntime] = await Promise.all([
    startupImports.start("request-input", () => import(${JSON.stringify(specifier(requestFilename))})),
    startupImports.start("plans", () => import(${JSON.stringify(specifier(plansFilename))})),
    startupImports.start("hosting-runtime", () => import(${JSON.stringify(requestRuntimeSpecifier)})),
  ]);
  return {
    input: factory.createEntryInput(${JSON.stringify(buildIdentity)}, plansModule.plans${routeDataArgument}),
    requestRuntime,
  };
}
`;

  const artifactPath = "per-owner-entry-factory.mjs";
  const selection: FilesystemPerOwnerFactorySelectionV1 = Object.freeze({
    version: 1,
    buildIdentity,
    logicalEntry,
    ...(selectedRouteData === undefined ? {} : { routeData: selectedRouteData }),
    factory: Object.freeze({
      sourceFilename: filename,
      sourceSha256: createHash("sha256").update(source).digest("hex"),
      artifactPath,
      exportName: "__hesperia_create_per_owner_entry_input_v1",
    }),
  });

  return Object.freeze({ filename, source, artifactPath, selection });
}

/** Exact source filename and canonical URL selected for one development framework role. */
export interface DevelopmentFilesystemFrameworkModule {
  readonly filename: string;
  readonly moduleURL: string;
}

/** Main-selected source filename and canonical module URL for one development bridge role. */
export interface DevelopmentFilesystemFrameworkURLs {
  readonly runtime: DevelopmentFilesystemFrameworkModule;
  readonly owner: DevelopmentFilesystemFrameworkModule;
  readonly nativeOwner: DevelopmentFilesystemFrameworkModule;
  readonly scheduler: DevelopmentFilesystemFrameworkModule;
  readonly aeolia: DevelopmentFilesystemFrameworkModule;
  readonly hosting: DevelopmentFilesystemFrameworkModule;
}

/**
 * Generate one development server entry that imports the actual main-selected Hosting factory
 * and emits the exact six live first-party framework source roles in its private bridge. The
 * source filenames are compiled first; canonical URLs are retained for the later native output
 * rewrite after the compiler has selected and emitted those imports.
 * @param root Captured project root.
 * @param requestFilename Final checked deferred request factory module.
 * @param plansFilename Final checked route plans module.
 * @param buildIdentity Main-issued input-selection identity bound to this final population.
 * @param frameworkURLs Canonical file URLs joined to the original captured framework sources.
 * @returns The checked entry wrapper and its exact bridge source.
 * @throws TypeError for noncanonical or repeated framework URLs.
 */
export function createDevelopmentFilesystemServerEntrySource(
  root: string,
  requestFilename: string,
  plansFilename: string,
  buildIdentity: string,
  frameworkURLs: DevelopmentFilesystemFrameworkURLs,
  requestImports = false,
): FilesystemServerEntrySources {
  const filename = join(root, ".hesperia", "generated", "server-entry.ts");
  const bridgeFilename = join(
    dirname(filename),
    filesystemNativeOwnerBridgeArtifactPath.replace(/\.mjs$/u, ".mts"),
  );
  const modules = [
    frameworkURLs.runtime,
    frameworkURLs.owner,
    frameworkURLs.nativeOwner,
    frameworkURLs.scheduler,
    frameworkURLs.aeolia,
    frameworkURLs.hosting,
  ];

  for (const module of modules) {
    const url = new URL(module.moduleURL);

    if (
      !isAbsolute(module.filename) ||
      url.protocol !== "file:" ||
      url.href !== module.moduleURL ||
      url.search ||
      url.hash
    )
      throw new TypeError("Development framework modules require canonical file URLs");
  }

  if (
    new Set(modules.map((module) => module.filename)).size !== modules.length ||
    new Set(modules.map((module) => module.moduleURL)).size !== modules.length
  )
    throw new TypeError(
      "Development framework roles must select six distinct source modules and URLs",
    );

  const sourceSpecifier = (target: string): string => {
    const path = relative(dirname(bridgeFilename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : `./${path}`;
  };
  const requestRuntimeSpecifier = sourceSpecifier(frameworkURLs.hosting.filename);

  const wrapper = createFilesystemServerEntryWrapper(
    filename,
    bridgeFilename,
    requestFilename,
    requestRuntimeSpecifier,
    plansFilename,
    buildIdentity,
    undefined,
    requestImports,
  );
  const nativeOwnerBridge: VirtualModule = Object.freeze({
    filename: bridgeFilename,
    source: `import * as runtime from ${JSON.stringify(sourceSpecifier(frameworkURLs.runtime.filename))};
import * as owner from ${JSON.stringify(sourceSpecifier(frameworkURLs.owner.filename))};
import * as nativeOwner from ${JSON.stringify(sourceSpecifier(frameworkURLs.nativeOwner.filename))};
import * as scheduler from ${JSON.stringify(sourceSpecifier(frameworkURLs.scheduler.filename))};
import * as aeolia from ${JSON.stringify(sourceSpecifier(frameworkURLs.aeolia.filename))};
import * as hosting from ${JSON.stringify(sourceSpecifier(frameworkURLs.hosting.filename))};

const bridge = nativeOwner.createNativeModuleEntryBridge(${JSON.stringify(buildIdentity)});
export const __hesperia_native_owner_v1 = bridge.nativeRuntime;
export const version = 3;
export const buildIdentity = ${JSON.stringify(buildIdentity)};
export const entryCapability = bridge.entryCapability;
export const moduleCustody = bridge.moduleCustody;
export const admitRequestScope = bridge.admitRequestScope;
export const admitClosureBindings = bridge.admitClosureBindings;
export const failEntryBootstrap = bridge.failEntryBootstrap;
export const acquireGraphConstruction = bridge.acquireGraphConstruction;
${requestImports ? "export const isNativeRequestImportOwner = bridge.isNativeRequestImportOwner;\nexport const requestOwnedModuleImport = bridge.requestOwnedModuleImport;\n" : ""}export const runRequestSessionLifetime = bridge.runRequestSessionLifetime;
export const createEntry = bridge.createEntry;
export const ownerForEntry = bridge.ownerForEntry;
export const __hesperia_development_framework_v1 = Object.freeze({ runtime, owner, nativeOwner, scheduler, aeolia, hosting });
`,
  });

  return Object.freeze({
    ...wrapper,
    nativeOwnerBridge,
    nativeOwnerBridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });
}

function createFilesystemServerEntryWrapper(
  filename: string,
  bridgeFilename: string,
  requestFilename: string,
  requestRuntimeSpecifier: string,
  plansFilename: string,
  buildIdentity: string,
  routeData?: {
    readonly renderIdentity: string;
    readonly serverEntry: { readonly path: string; readonly exportName: "default" };
  },
  requestImports = false,
  staticPolicyRoutes?: readonly { readonly routeId: string; readonly filename?: string }[],
): Pick<FilesystemServerEntrySources, "filename" | "source" | "artifactPath"> {
  const specifier = (target: string): string => {
    const path = relative(dirname(filename), target).replaceAll("\\", "/");

    return path.startsWith(".") ? path : `./${path}`;
  };
  const bridgeSpecifier = specifier(bridgeFilename);
  const requestSpecifier = filesystemRequestInputSpecifier(filename, requestFilename);
  const routeDataArgument = routeData === undefined ? "" : ", " + JSON.stringify(routeData);

  if (
    staticPolicyRoutes &&
    (requestImports ||
      staticPolicyRoutes.length === 0 ||
      new Set(staticPolicyRoutes.map((route) => route.routeId)).size !==
        staticPolicyRoutes.length ||
      staticPolicyRoutes.some(
        (route) => !route.routeId || (route.filename !== undefined && !isAbsolute(route.filename)),
      ))
  )
    throw new TypeError("The joint request entry requires its exact static route roster");

  const routeImports = staticPolicyRoutes?.flatMap((route) =>
    route.filename === undefined ? [] : [specifier(route.filename)],
  );
  const routeRows = staticPolicyRoutes?.map((route, index) => {
    const importIndex = staticPolicyRoutes
      .slice(0, index)
      .filter((item) => item.filename !== undefined).length;

    return route.filename === undefined
      ? `Object.freeze({ routeId: ${JSON.stringify(route.routeId)}, kind: "scanner-absent" as const })`
      : `Object.freeze({ routeId: ${JSON.stringify(route.routeId)}, kind: "route" as const, routeNamespace: routeNamespaces[${importIndex}]! })`;
  });
  const routeRole = staticPolicyRoutes
    ? `,\n      startupImports.start("route", () => Promise.allSettled([${routeImports!.map((item) => `import(${JSON.stringify(item)})`).join(", ")}]))`
    : "";
  const routeModuleCapture = staticPolicyRoutes
    ? `    const routeNamespaces = routeResults.map((result: PromiseSettledResult<object>) => {\n      if (result.status === "rejected") throw result.reason;\n      return result.value;\n    });\n    const routeModules: NonNullable<RequestInput["staticPolicyRouteModules"]> = Object.freeze([${routeRows!.join(", ")}]);\n`
    : "";
  const requestInputArguments = staticPolicyRoutes
    ? `, ${routeData === undefined ? "undefined" : JSON.stringify(routeData)}, routeModules`
    : routeDataArgument;
  const hostSealParameter = requestImports ? ", hostSeal?: <T extends object>(value: T) => T" : "";
  const hostSealArgument = requestImports ? ", hostSeal" : "";
  const entryConstruction = requestImports
    ? 'if (!hostSeal) throw new TypeError("The Native request entry has no captured Host sealer");\n      const entry = requestRuntime.createFilesystemServerEntry(requestInput, hostSeal);'
    : "const entry = requestRuntime.createFilesystemServerEntry(requestInput);";
  const source = `import * as bridge from ${JSON.stringify(bridgeSpecifier)};

import type { createFilesystemServerEntry, filesystemServerEntryOwner } from ${JSON.stringify(requestRuntimeSpecifier)};
import type { ClosedClosureBindingsV1 } from "hesperia/runtime";
type RequestInput = Parameters<typeof createFilesystemServerEntry>[0];
type DeferredRequestInput = Omit<RequestInput, "nativeRuntime" | "closureBindings" | "moduleCustody" | "runRequestSessionLifetime">;
type RequestConstructionInput = RequestInput & {
  readonly nativeRuntime: typeof bridge.__hesperia_native_owner_v1;
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly moduleCustody: typeof bridge.moduleCustody;
  readonly runRequestSessionLifetime: typeof bridge.runRequestSessionLifetime;
};
type RequestEntry = ReturnType<typeof createFilesystemServerEntry>;
type RequestOwner = ReturnType<typeof filesystemServerEntryOwner>;
let constructEntry: ((input: DeferredRequestInput, pair: ClosedClosureBindingsV1${hostSealParameter}) => Promise<{ entry: RequestEntry; companion: RequestOwner }>) | undefined;
const createInput = async (startupImports: Parameters<Parameters<typeof bridge.createEntry>[0]>[0]): Promise<DeferredRequestInput> => {
    const [factory, plansModule, requestRuntime${staticPolicyRoutes ? ", routeResults" : ""}] = await Promise.all([
      startupImports.start("request-input", () => import(${JSON.stringify(requestSpecifier)})),
      startupImports.start("plans", () => import(${JSON.stringify(specifier(plansFilename))})),
      startupImports.start("hosting-runtime", () => import(${JSON.stringify(requestRuntimeSpecifier)}))${routeRole},
    ]);
${routeModuleCapture}    constructEntry = async (input: DeferredRequestInput, pair: ClosedClosureBindingsV1${hostSealParameter}) => {
      const requestInput: RequestConstructionInput = {
        ...input,
        nativeRuntime: bridge.__hesperia_native_owner_v1,
        closureBindings: pair,
        moduleCustody: bridge.moduleCustody,
        runRequestSessionLifetime: bridge.runRequestSessionLifetime,
      };
      ${entryConstruction}
      return { entry, companion: requestRuntime.filesystemServerEntryOwner(entry) };
    };
    return factory.createEntryInput(${JSON.stringify(buildIdentity)}, plansModule.plans${requestInputArguments});
  };
const entry = await bridge.createEntry(
  createInput,
  bridge.entryCapability,
  async (input: DeferredRequestInput, pair: ClosedClosureBindingsV1${hostSealParameter}) => {
    if (!constructEntry) throw new TypeError("The captured server factory was not initialized");
    return constructEntry(input, pair${hostSealArgument});
  },
);

export default entry;
export const __hesperia_native_entry_owner_v1 = bridge.ownerForEntry(entry);
`;

  return Object.freeze({
    filename,
    source,
    artifactPath: filesystemServerEntryArtifactPath,
  });
}

function sameServerDescriptorModules(
  left: readonly FilesystemServerDescriptorModule[],
  right: readonly FilesystemServerDescriptorModule[],
): boolean {
  return (
    left.length === right.length &&
    left.every((module, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        module.filename === other.filename &&
        module.moduleId === other.moduleId &&
        module.descriptors === other.descriptors &&
        module.namespaceRoot === other.namespaceRoot &&
        module.componentIds.length === other.componentIds.length &&
        module.componentIds.every((id, position) => id === other.componentIds[position])
      );
    })
  );
}

function checkedServerDescriptorModules(
  source: FilesystemCompositionSource,
  server: ProjectCompilation,
  pair: CheckedRenderPair,
  _serverImportEdges: readonly PreparedNativeImportEdge[],
  _capturedImports: readonly CapturedNativeImportV1[],
  nativeResolution: NativeModuleResolutionSnapshot,
): readonly FilesystemServerDescriptorModule[] {
  if (nativeResolution.version !== 2 || nativeResolution.target !== "server")
    throw new TypeError("SERVER descriptor origins require the actual final native selection");

  const roots = new Set(
    [
      source.application,
      source.page.filename,
      ...source.layouts.map((layout) => layout.filename),
      ...source.errors.map((error) => error.filename),
      ...(source.loading ? [source.loading.filename] : []),
    ].map(sourceKey),
  );
  const compiled = new Map(
    [...server.modules].map(([filename, result]) => [sourceKey(filename), result]),
  );
  const selected: FilesystemServerDescriptorModule[] = [];

  for (const paired of pair.modules) {
    const result = compiled.get(sourceKey(paired.filename));

    if (!result) throw new TypeError("The original SERVER pair lost its retained compiler module");
    const exports = result.resumeExports;

    if (!exports) continue;
    const plan = result.renderPlan;

    if (
      !plan ||
      plan.moduleId !== paired.filename ||
      paired.server.resumeExports?.descriptors !== exports.descriptors ||
      paired.server.sourceDigest !== paired.sourceDigest ||
      exports.definitions !== undefined ||
      paired.server.codeDigest !==
        "sha256-" + createHash("sha256").update(result.code).digest("hex")
    )
      throw new TypeError("A SERVER descriptor origin differs from its original compiler emission");

    const componentIds = Object.freeze(plan.components.map((component) => component.id));

    if (componentIds.length === 0) continue;

    if (
      componentIds.length !== paired.renderPlan.components.length ||
      !componentIds.every((id, index) => id === paired.renderPlan.components[index]?.id)
    )
      throw new TypeError(
        "A SERVER descriptor origin lost its complete paired component population",
      );

    selected.push(
      Object.freeze({
        filename: paired.filename,
        moduleId: plan.moduleId,
        descriptors: exports.descriptors,
        componentIds,
        namespaceRoot: roots.has(sourceKey(paired.filename)),
      }),
    );
  }

  for (const root of roots)
    if (!selected.some((module) => sourceKey(module.filename) === root))
      throw new TypeError("An actual filesystem role has no original SERVER descriptor origin");

  return Object.freeze(
    selected.sort((left, right) =>
      left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0,
    ),
  );
}

/**
 * Select role identities from the two original compiler results, including their private issuance.
 * @param source The primary generated composition and its actual authored role files.
 * @param server Original server compilation retained before checking-session disposal.
 * @param resume Original resume compilation from that same session and render identity.
 * @param serverImportEdges Exact prepared imports from the actual SERVER Program.
 * @param capturedStaticImports Raw captured source syntax; actual native callback evidence owns runtime-edge selection.
 * @param nativeResolution The same native resolver snapshot that owns all selected importer and target bytes.
 * @returns Role identities and all original descriptor origins; only actual eager role namespaces are retained.
 * @throws TypeError if a result was copied, changed, unresolved, or has no unique compiled default role export.
 */
export function checkedFilesystemComposition(
  source: FilesystemCompositionSource,
  server: ProjectCompilation,
  resume: ProjectCompilation,
  serverImportEdges: readonly PreparedNativeImportEdge[],
  capturedStaticImports: readonly CapturedNativeImportV1[],
  nativeResolution: NativeModuleResolutionSnapshot,
): {
  readonly application: { readonly moduleId: string; readonly componentId: string };
  readonly layouts: readonly {
    readonly moduleId: string;
    readonly componentId: string;
    readonly routeNodeId: string;
  }[];
  readonly page: {
    readonly moduleId: string;
    readonly componentId: string;
    readonly routeNodeId: string;
  };
  readonly errors: readonly {
    readonly moduleId: string;
    readonly componentId: string;
    readonly routeNodeId: string;
  }[];
  readonly loading?: {
    readonly moduleId: string;
    readonly componentId: string;
    readonly routeNodeId: string;
  };
  readonly serverDescriptorModules: readonly FilesystemServerDescriptorModule[];
} {
  if (source.view !== "page" && source.view !== "not-found")
    throw new TypeError("The filesystem composition has an invalid view identity");

  if (source.page.routeNodeId !== source.routeId)
    throw new TypeError("The selected terminal view has a different route identity");

  const errorRouteIds = new Set<string>();

  for (const error of source.errors) {
    if (!error.routeNodeId || !isAbsolute(error.filename) || errorRouteIds.has(error.routeNodeId))
      throw new TypeError("The filesystem composition has an invalid or repeated error role");

    errorRouteIds.add(error.routeNodeId);
  }

  const pair = checkedRenderPair(server, resume);

  if (!pair)
    throw new TypeError("The filesystem composition has no original paired compiler results");

  const modules = new Map<string, CheckedRenderPair["modules"][number]>();

  for (const module of pair.modules) {
    const key = sourceKey(module.filename);

    if (modules.has(key))
      throw new TypeError("The paired program repeats a canonical module identity");

    modules.set(key, module);
  }

  const primary = modules.get(sourceKey(source.filename));
  const sourceDigest = `sha256-${createHash("sha256").update(source.source).digest("hex")}`;

  if (!primary || primary.sourceDigest !== sourceDigest)
    throw new TypeError("The framework composition was not a primary module in the paired program");

  const serverDescriptorModules = checkedServerDescriptorModules(
    source,
    server,
    pair,
    serverImportEdges,
    capturedStaticImports,
    nativeResolution,
  );

  if (
    source.serverDescriptorModules !== undefined &&
    !sameServerDescriptorModules(source.serverDescriptorModules, serverDescriptorModules)
  )
    throw new TypeError(
      "The generated composition SERVER selectors differ from its actual paired source closure",
    );

  const role = (filename: string) => {
    const module = modules.get(sourceKey(filename));
    const defaults = module?.renderPlan.exports.filter((item) => item.exported === "default") ?? [];

    if (
      !module ||
      defaults.length !== 1 ||
      !module.renderPlan.components.some((item) => item.id === defaults[0]!.componentId)
    )
      throw new TypeError(
        `The filesystem role has no unique compiled default component: ${filename}`,
      );

    return Object.freeze({
      moduleId: module.renderPlan.moduleId,
      componentId: defaults[0]!.componentId,
    });
  };

  return Object.freeze({
    application: role(source.application),
    layouts: Object.freeze(
      source.layouts.map((layout) =>
        Object.freeze({ ...role(layout.filename), routeNodeId: layout.routeNodeId }),
      ),
    ),
    page: Object.freeze({ ...role(source.page.filename), routeNodeId: source.page.routeNodeId }),
    errors: Object.freeze(
      source.errors.map((error) =>
        Object.freeze({ ...role(error.filename), routeNodeId: error.routeNodeId }),
      ),
    ),
    serverDescriptorModules,
    ...(source.loading
      ? {
          loading: Object.freeze({
            ...role(source.loading.filename),
            routeNodeId: source.loading.routeNodeId,
          }),
        }
      : {}),
  });
}
