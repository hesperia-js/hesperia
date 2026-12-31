import { isAbsolute, join, relative, resolve } from "node:path";
import type { RouteManifest, RouteNode, RouteSegment } from "hesperia/routing";
import { RouteScanError, scanRouteFiles } from "./scanner.ts";
import type { VirtualModule } from "./checking.ts";
import { normalizeFilename as normalize } from "./utils.ts";

/** Marker identifying declarations generated and owned by Hesperia. */
export const PAGE_DECLARATION_MARKER = "// HESPERIA GENERATED PAGE ROUTES";

/** Normalized scanner facts for one authored +route.ts file. */
export interface PageRouteFileInfo {
  /** Canonical identity of the scanner-selected route node. */
  readonly routeId: string;
  /** Canonical route pattern used to check an authored explicit route pattern. */
  readonly pattern: string;
  /** Normalized absolute +page.tsx filename owned by this route node, when present. */
  readonly pageFilename?: string;
  /** Generated type alias for this route's own checked entries-row inputs. */
  readonly staticInputsType: string;
  /** Generated type expression for this route's own page inputs, broad when no page is attached. */
  readonly staticLoadInputsType: string;
}

/** Generated root declaration and route aliases used by checking views. */
export interface PageDeclarations {
  /** Root hesperia.d.ts source generated from this route snapshot. */
  readonly declaration: VirtualModule;
  /** Normalized absolute page, layout, error, or not-found filename to its per-file route context alias. */
  readonly contexts: ReadonlyMap<string, string>;
  /** Normalized absolute +route.ts filename to scanner identity, pattern, entry inputs, load inputs, and owned page. */
  readonly routeFiles: ReadonlyMap<string, PageRouteFileInfo>;
  /** Normalized absolute page filename to a separate static route context alias. */
  readonly staticContexts: ReadonlyMap<string, string>;
  /** Canonical scanner route ID to the authored StaticPage.Props inputs alias, when a page exists. */
  readonly staticPageInputs: ReadonlyMap<string, string>;
  /** Scanner failure; publishers must refuse to write this declaration. */
  readonly routeError?: RouteScanError;
}

/** Options for deterministic page declaration generation. */
export interface PageDeclarationOptions {
  /** Application directory; defaults to the current working directory. */
  readonly root?: string;
  /** @internal Use checker-only authored page prop aliases; omitted for source-valid declarations. */
  readonly authoredPagePropsAliases?: ReadonlyMap<string, string>;
}

/**
 * Derive route parameter and loader-result aliases from one source snapshot.
 *
 * The declaration includes page and layout contexts, declared error and not-found contexts,
 * separate static page contexts, and route-file scanner facts. Only error contexts make loader-result
 * accessor properties optional; result values retain their exact types. Invalid route snapshots produce
 * an empty declaration; the route checker
 * remains responsible for diagnostics.
 */
export function generatePageDeclarations(
  modules: readonly VirtualModule[],
  options: PageDeclarationOptions = {},
): PageDeclarations {
  return pageDeclarationsForSnapshot(modules, options);
}

/** @internal A static checking session can also prove absence on an exact route object. */
export function pageDeclarationsForSnapshot(
  modules: readonly VirtualModule[],
  options: PageDeclarationOptions,
  staticRoutesWithoutEntries?: ReadonlySet<string>,
): PageDeclarations {
  const root = resolve(options.root ?? process.cwd());
  const routeRoot = resolve(root, "src/routes");
  const sourcePaths = modules
    .map((module) =>
      isAbsolute(module.filename) ? resolve(module.filename) : resolve(root, module.filename),
    )
    .filter((filename) => {
      const prefix = `${normalize(routeRoot)}/`;

      return normalize(filename).startsWith(prefix);
    });
  let manifest: RouteManifest | undefined;
  let routeError: RouteScanError | undefined;

  try {
    manifest = scanRouteFiles(routeRoot, sourcePaths);
  } catch (error) {
    if (!(error instanceof RouteScanError)) throw error;

    routeError = error;
  }

  const contexts = new Map<string, string>();
  const staticContexts = new Map<string, string>();
  const staticPageInputs = new Map<string, string>();
  const routeFiles = new Map<string, PageRouteFileInfo>();
  const aliases: string[] = [];
  const staticAliases: string[] = [];
  const chains = new Map<RouteNode, readonly RouteNode[]>();

  if (manifest) collectRouteChains(manifest.root, [], chains);

  const routeResultNames = new Map<RouteNode, string>();
  const staticRouteResultNames = new Map<RouteNode, string>();
  const routeInputNames = new Map<RouteNode, string>();
  const routeEntryStateNames = new Map<RouteNode, string>();
  const pageInputNames = new Map<RouteNode, string>();
  const routeResultAliases: string[] = [];

  for (const [index, node] of (manifest?.routes ?? []).entries()) {
    if (node.files.page) pageInputNames.set(node, "__hesperia_static_page_inputs_" + index);
  }

  for (const node of chains.keys()) {
    if (!node.files.route) continue;

    const suffix = String(routeResultNames.size);
    const alias = "__hesperia_route_data_result_" + suffix;
    const sourceAlias = "__hesperia_route_data_source_" + suffix;
    const staticInputsAlias = "__hesperia_static_inputs_" + suffix;
    const staticEntryStateAlias = "__hesperia_static_entry_state_" + suffix;
    const identity = relative(root, node.files.route).replaceAll("\\", "/");
    const specifier = "./" + identity.replace(/\.ts$/u, "");

    routeResultNames.set(node, alias);
    staticRouteResultNames.set(node, "__hesperia_route_data_static_result_" + suffix);
    routeInputNames.set(node, staticInputsAlias);
    routeEntryStateNames.set(node, staticEntryStateAlias);
    routeFiles.set(
      normalize(node.files.route),
      Object.freeze({
        routeId: node.id,
        pattern: node.pattern,
        ...(node.files.page ? { pageFilename: normalize(node.files.page) } : {}),
        staticInputsType: staticInputsAlias,
        staticLoadInputsType:
          pageInputNames.get(node) ?? 'import("hesperia/routing").Route.StaticInputs',
      }),
    );
    // The public route return type includes optional entries even for route({}).
    const entrySource =
      staticRoutesWithoutEntries?.has(normalize(node.files.route)) &&
      node.segments.every((segment) => segment.kind === "static")
        ? "Omit<" + sourceAlias + ', "entries">'
        : sourceAlias;

    routeResultAliases.push(
      "  type " + sourceAlias + " = typeof import(" + JSON.stringify(specifier) + ").default;",
      "  type __hesperia_route_data_return_" +
        suffix +
        " = __hesperia_route_data_return_from_configuration<" +
        sourceAlias +
        ">;",
      "  type " + alias + " = __hesperia_route_data_from_configuration<" + sourceAlias + ">;",
      "  type __hesperia_route_data_static_result_" +
        suffix +
        " = __hesperia_route_data_static_from_configuration<" +
        sourceAlias +
        ">;",
      "  type " +
        staticInputsAlias +
        " = __hesperia_static_inputs_from_configuration<" +
        entrySource +
        ", " +
        (node.segments.some((segment) => segment.kind !== "static") ? "true" : "false") +
        ">;",
      "  type " +
        staticEntryStateAlias +
        " = __hesperia_static_entry_state_from_configuration<" +
        entrySource +
        ", " +
        (node.segments.some((segment) => segment.kind !== "static") ? "true" : "false") +
        ">;",
    );
  }

  for (const [index, node] of (manifest?.routes ?? []).entries()) {
    const filename = node.files.page;

    if (!filename) continue;

    const alias = "__hesperia_page_route_" + index;

    contexts.set(normalize(filename), alias);

    if (node.files.layout) contexts.set(normalize(node.files.layout), alias);

    const identity = relative(root, filename).replaceAll("\\", "/");
    const chain = chains.get(node) ?? [node];

    aliases.push(
      "  // " +
        JSON.stringify(identity) +
        "\n  type " +
        alias +
        " = " +
        pageRouteContext(node, chain, routeResultNames) +
        ";",
    );

    const staticAlias = "__hesperia_static_page_route_" + index;
    const pageInputAlias = pageInputNames.get(node) ?? "__hesperia_static_page_inputs_" + index;
    const pageSpecifier = "./" + identity.replace(/\.tsx?$/u, "");
    const pagePath = normalize(filename);
    const authoredPropsAlias = options.authoredPagePropsAliases?.get(pagePath);
    const pageInputsType =
      options.authoredPagePropsAliases !== undefined
        ? authoredPropsAlias
          ? "__hesperia_static_page_inputs_from_authored_props<import(" +
            JSON.stringify(pageSpecifier) +
            ")." +
            authoredPropsAlias +
            ">"
          : 'import("hesperia/routing").Route.StaticInputs'
        : "__hesperia_static_page_inputs_from_component<typeof import(" +
          JSON.stringify(pageSpecifier) +
          ").default>";

    staticContexts.set(pagePath, staticAlias);
    staticPageInputs.set(node.id, pageInputAlias);
    staticAliases.push(
      "  type " + pageInputAlias + " = " + pageInputsType + ";",
      "  type " +
        staticAlias +
        " = " +
        staticPageRouteContext(
          node,
          chain,
          staticRouteResultNames,
          routeInputNames,
          routeEntryStateNames,
        ) +
        ";",
    );
  }

  let notFoundIndex = 0;

  for (const node of chains.keys()) {
    const filename = node.files.notFound;

    if (!filename) continue;

    const alias = "__hesperia_not_found_route_" + notFoundIndex++;

    contexts.set(normalize(filename), alias);

    const identity = relative(root, filename).replaceAll("\\", "/");
    const chain = chains.get(node) ?? [node];

    aliases.push(
      "  // " +
        JSON.stringify(identity) +
        "\n  type " +
        alias +
        " = " +
        pageRouteContext(node, chain, routeResultNames) +
        ";",
    );
  }

  let errorIndex = 0;

  for (const node of chains.keys()) {
    const filename = node.files.error;

    if (!filename) continue;

    const alias = "__hesperia_error_route_" + errorIndex++;

    contexts.set(normalize(filename), alias);

    const identity = relative(root, filename).replaceAll("\\", "/");
    const chain = chains.get(node) ?? [node];

    aliases.push(
      "  // " +
        JSON.stringify(identity) +
        "\n  type " +
        alias +
        " = " +
        pageRouteContext(node, chain, routeResultNames, "partial") +
        ";",
    );
  }

  let layoutIndex = 0;

  for (const node of chains.keys()) {
    const filename = node.files.layout;

    if (!filename || contexts.has(normalize(filename))) continue;

    const alias = "__hesperia_layout_route_" + layoutIndex++;

    contexts.set(normalize(filename), alias);

    const identity = relative(root, filename).replaceAll("\\", "/");
    const chain = chains.get(node) ?? [node];

    aliases.push(
      "  // " +
        JSON.stringify(identity) +
        "\n  type " +
        alias +
        " = " +
        pageRouteContext(node, chain, routeResultNames) +
        ";",
    );
  }

  const helpers = [
    "  type __hesperia_route_data_map<Data> = { readonly [Key in keyof Data as [Data[Key]] extends [never] ? never : Key]: Data[Key] };",
    "  type __hesperia_route_data_return<Loader> = Loader extends (...args: never[]) => infer Result ? Result : never;",
    "  type __hesperia_route_data_return_from_configuration<Configuration> = Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_return<Loader> : never;",
    "  type __hesperia_route_data_value<Loader> = Loader extends (...args: never[]) => infer Result ? Exclude<Awaited<Result>, Response> : never;",
    "  type __hesperia_route_data_from_configuration<Configuration> = Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_value<Loader> : never;",
    '  type __hesperia_route_data_static_value<Loader> = Loader extends (...args: never[]) => infer Result ? Exclude<import("hesperia/routing").Route.StaticLoadData<Awaited<Result>>, Response> : never;',
    "  type __hesperia_route_data_static_from_configuration<Configuration> = Configuration extends { readonly load: infer Loader } ? __hesperia_route_data_static_value<Loader> : never;",
    '  type __hesperia_route_data_static_wrapper = import("hesperia/routing").Route.StaticLoadResult<unknown>;',
    '  type __hesperia_route_data_static_tags = import("hesperia/routing").Route.StaticLoadTags;',
    "  type __hesperia_route_data_response = Response;",
    '  type __hesperia_route_data_server_node = import("hesperia/runtime").ServerNode;',
    "  type __hesperia_route_data_promise = Promise<unknown>;",
    "  type __hesperia_route_data_promise_like = PromiseLike<unknown>;",
    "  type __hesperia_static_is_any<Value> = 0 extends (1 & Value) ? true : false;",
    "  type __hesperia_static_is_unknown<Value> = __hesperia_static_is_any<Value> extends true ? false : unknown extends Value ? true : false;",
    '  type __hesperia_static_input_value<Value> = [Value] extends [never] ? import("hesperia/routing").Route.StaticInputs : __hesperia_static_is_any<Value> extends true ? import("hesperia/routing").Route.StaticInputs : __hesperia_static_is_unknown<Value> extends true ? import("hesperia/routing").Route.StaticInputs : Value extends import("hesperia/routing").Route.StaticInputs ? Readonly<Value> : import("hesperia/routing").Route.StaticInputs;',
    "  type __hesperia_static_entry_result<Entries> = NonNullable<Entries> extends (...args: never[]) => infer Result ? Awaited<Result> : unknown;",
    '  type __hesperia_static_inputs_from_entry_result<Result> = __hesperia_static_is_any<Result> extends true ? import("hesperia/routing").Route.StaticInputs : __hesperia_static_is_unknown<Result> extends true ? import("hesperia/routing").Route.StaticInputs : [Result] extends [never] ? import("hesperia/routing").Route.StaticInputs : Result extends readonly (infer Row)[] ? [Row] extends [never] ? never : Row extends { readonly inputs: infer Inputs } ? __hesperia_static_input_value<Inputs> : import("hesperia/routing").Route.StaticInputs : import("hesperia/routing").Route.StaticInputs;',
    '  type __hesperia_static_inputs_from_configuration<Configuration, HasPathParams extends boolean> = Configuration extends { readonly entries: infer Entries } ? __hesperia_static_inputs_from_entry_result<__hesperia_static_entry_result<Entries>> : "entries" extends keyof Configuration ? import("hesperia/routing").Route.StaticInputs : HasPathParams extends true ? import("hesperia/routing").Route.StaticInputs : {};',
    "  type __hesperia_static_page_parameters<Component> = Component extends (...args: infer Arguments) => unknown ? Arguments : never;",
    '  type __hesperia_static_page_inputs_from_component<Component> = __hesperia_static_page_parameters<Component> extends readonly [infer Props, ...unknown[]] ? __hesperia_static_page_inputs_from_authored_props<Props> : import("hesperia/routing").Route.StaticInputs;',
    '  type __hesperia_static_page_inputs_from_authored_props<Props> = [Props] extends [never] ? import("hesperia/routing").Route.StaticInputs : Props extends { readonly inputs: infer Inputs } ? __hesperia_static_input_value<Inputs> : import("hesperia/routing").Route.StaticInputs;',
    '  type __hesperia_static_entry_state_from_configuration<Configuration, HasPathParams extends boolean> = Configuration extends { readonly entries: infer Entries } ? __hesperia_static_is_any<Entries> extends true ? "unproved" : __hesperia_static_is_unknown<Entries> extends true ? "unproved" : NonNullable<Entries> extends (...args: never[]) => unknown ? "declared" : "unproved" : "entries" extends keyof Configuration ? "unproved" : HasPathParams extends true ? "unproved" : "absent";',
  ];
  const declaration =
    PAGE_DECLARATION_MARKER +
    "\nexport {};\ndeclare global {\n" +
    [...helpers, ...routeResultAliases, ...aliases, ...staticAliases].join("\n") +
    "\n}\n";

  return {
    declaration: {
      filename: options.root === undefined ? "hesperia.d.ts" : join(root, "hesperia.d.ts"),
      source: declaration,
    },
    contexts,
    routeFiles,
    staticContexts,
    staticPageInputs,
    ...(routeError ? { routeError } : {}),
  };
}

function collectRouteChains(
  node: RouteNode,
  parents: readonly RouteNode[],
  chains: Map<RouteNode, readonly RouteNode[]>,
): void {
  const chain = [...parents, node];

  chains.set(node, chain);

  for (const child of node.children) collectRouteChains(child, chain, chains);
}

function pageRouteContext(
  node: RouteNode,
  chain: readonly RouteNode[],
  routeResultNames: ReadonlyMap<RouteNode, string>,
  availability: "complete" | "partial" = "complete",
): string {
  const routeData = chain.flatMap((routeNode) => {
    const result = routeResultNames.get(routeNode);

    return result ? ["readonly " + JSON.stringify(routeNode.id) + ": " + result + ";"] : [];
  });
  const availabilityArgument = availability === "partial" ? ', "partial"' : "";

  return (
    'import("hesperia/runtime").PageRouteContext<' +
    routeType(node.segments) +
    ", __hesperia_route_data_map<{ " +
    routeData.join(" ") +
    " }>, " +
    JSON.stringify(node.pattern) +
    availabilityArgument +
    ">"
  );
}
function staticPageRouteContext(
  node: RouteNode,
  chain: readonly RouteNode[],
  routeResultNames: ReadonlyMap<RouteNode, string>,
  routeInputNames: ReadonlyMap<RouteNode, string>,
  routeEntryStateNames: ReadonlyMap<RouteNode, string>,
): string {
  const routeData = chain.flatMap((routeNode) => {
    const result = routeResultNames.get(routeNode);

    return result ? ["readonly " + JSON.stringify(routeNode.id) + ": " + result + ";"] : [];
  });

  const hasPathParams = node.segments.some((segment) => segment.kind !== "static");
  const inputs =
    routeInputNames.get(node) ??
    (hasPathParams ? 'import("hesperia/routing").Route.StaticInputs' : "{}");
  const entryState =
    routeEntryStateNames.get(node) ?? JSON.stringify(hasPathParams ? "unproved" : "absent");

  return (
    'import("hesperia/runtime").StaticPageRouteContext<' +
    routeType(node.segments) +
    ", " +
    inputs +
    ", __hesperia_route_data_map<{ " +
    routeData.join(" ") +
    " }>, " +
    JSON.stringify(node.pattern) +
    ", " +
    entryState +
    ">"
  );
}

function routeType(segments: readonly RouteSegment[]): string {
  const fields = segments.map((segment) => {
    const key = JSON.stringify(segment.value);

    if (segment.kind === "param") return `readonly ${key}: string;`;

    if (segment.kind === "optional") return `readonly ${key}?: string;`;

    if (segment.kind === "rest") return `readonly ${key}: readonly string[];`;

    if (segment.kind === "optional-rest") return `readonly ${key}?: readonly string[];`;

    return "";
  });

  return `{ ${fields.filter(Boolean).join(" ")} }`;
}
