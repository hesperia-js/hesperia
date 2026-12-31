import { relative, resolve } from "node:path";
import type { RouteManifest, RouteNode, RouteTable } from "hesperia/routing";
import type { RouteStylePlan, RouteViewStyles } from "./route-style-topology.ts";
import { readPublishedRouteGuardBuildOrigin, type PublishedRouteGuard } from "./route-build.ts";
import {
  createManagedRouteTableSource,
  managedNativeUseSiteIdForSourceSite,
} from "@hesperia/compiler/tooling";

type RouteLoadProgram = NonNullable<RouteTable["routeLoadPrograms"]>[number];

/** Inputs needed to produce the virtual module consumed by the browser bundler. */
export interface RouteTableInput {
  readonly manifest: RouteManifest;
  readonly root: string;
  /** Actual generated module path, used to emit source accepted by its parser. */
  readonly outputFilename?: string;
  /** Canonical captured public URL paths available to route data loaders. */
  readonly publicFilePaths?: readonly string[];
  /** Route declaration filename to its separately published client guard asset URL. */
  readonly guardUrls?: ReadonlyMap<string, string>;
  /** Original guard objects whose exact outputs supply the generated guard references. */
  readonly guardArtifacts?: ReadonlyMap<string, PublishedRouteGuard>;
  /** Finite private CSS composition IDs for each selectable route view. */
  readonly styleMetadata?: RouteStylePlan;
  /** Complete checked Host route-load identity population; no server modules are imported. */
  readonly routeLoadPrograms?: readonly RouteLoadProgram[];
  /** Checked STATIC Pages served separately from the request route-load population. */
  readonly requestStaticPageIds?: readonly string[];
  /** Private module namespace selected for this route table's actual compiler target. */
  readonly moduleSpecifierPrefix?: "hesperia-route-module:" | "hesperia-resume-route-module:";
  /** Original attempt and source identity for generator-owned native loader instrumentation. */
  readonly managedDevelopment?: { readonly filename: string; readonly assetAttemptId: string };
}

/** A generated route-table module and the source paths its lazy imports may resolve. */
export interface RouteTableSource {
  readonly code: string;
  readonly modules: ReadonlyMap<string, string>;
}

/** A literal span recorded while the actual route-table source is constructed. */
export interface RouteTableReferenceSite {
  readonly declarationKey: string;
  readonly role: "route-filename" | "route-import" | "guard-filename" | "guard-import";
  readonly resourceOriginKey: string;
  readonly sourceCoordinateUnit: "utf16";
  readonly span: { readonly start: number; readonly end: number };
  readonly decodedValue: string;
  readonly importSpan?: { readonly start: number; readonly end: number };
  readonly siteIdSpan?: { readonly start: number; readonly end: number };
  readonly siteId?: string;
  readonly nativeUsePortName?: string;
  readonly nativeUseSpanName?: string;
  readonly callableIdentifier?: string;
  readonly callableSpan?: { readonly start: number; readonly end: number };
  readonly target:
    | { readonly kind: "route-module"; readonly filename: string }
    | {
        readonly kind: "route-guard";
        readonly filename: string;
        readonly guard: PublishedRouteGuard | undefined;
      };
}

export interface RouteTableReferenceSource {
  readonly source: string;
  readonly sites: readonly RouteTableReferenceSite[];
  readonly managedDevelopment?: { readonly filename: string; readonly assetAttemptId: string };
}

const routeTableReferenceSources = new WeakMap<
  RouteTableSource,
  {
    readonly source: RouteTableReferenceSource;
    readonly modules: readonly (readonly [string, string])[];
  }
>();

/** Read the exact original source/sites only while the actual table remains unchanged. */
export function readRouteTableReferenceSource(
  table: RouteTableSource,
): RouteTableReferenceSource | undefined {
  const retained = routeTableReferenceSources.get(table);

  try {
    if (
      !retained ||
      table.code !== retained.source.source ||
      table.modules.size !== retained.modules.length ||
      ![...table.modules].every(
        ([specifier, filename], index) =>
          retained.modules[index]?.[0] === specifier && retained.modules[index]?.[1] === filename,
      ) ||
      !retained.source.sites.every(
        (site) =>
          site.target.kind !== "route-guard" ||
          !site.target.guard ||
          readPublishedRouteGuardBuildOrigin(site.target.guard) !== undefined,
      )
    )
      return undefined;
  } catch {
    return undefined;
  }

  return retained.source;
}

const roles = ["page", "layout", "loading", "error", "notFound"] as const;

/**
 * Generate an internal route table without selecting startup ownership or composing components.
 *
 * The resulting source has no authored route executable code. Its dynamic imports resolve only to
 * scanner-approved TSX roles, and each loader returns that module's default export when invoked.
 */
export function createRouteTable(input: RouteTableInput): RouteTableSource {
  return generateRouteTable(input);
}

type PreparedManagedRouteTable = NonNullable<ReturnType<typeof createManagedRouteTableSource>> & {
  readonly emit: (input: RouteTableInput) => RouteTableSource;
};

export function prepareManagedRouteTable(
  ...args: Parameters<typeof createManagedRouteTableSource>
): PreparedManagedRouteTable | undefined {
  const prepared = createManagedRouteTableSource(...args);

  if (!prepared) return undefined;

  const [projection, attempt] = args;
  const filename = resolve(projection.root, ".hesperia", "generated", "route-table.js");

  return Object.freeze({
    ...prepared,
    emit(input: RouteTableInput): RouteTableSource {
      if (
        input.manifest !== projection.manifest ||
        input.root !== projection.root ||
        input.outputFilename !== filename ||
        input.managedDevelopment?.filename !== filename ||
        input.managedDevelopment.assetAttemptId !== attempt ||
        input.guardUrls?.size ||
        input.guardArtifacts?.size ||
        input.routeLoadPrograms !== undefined ||
        routeTableReferenceSources.has(prepared.table)
      )
        throw new TypeError("The checked route table belongs to a different browser build");

      return generateRouteTable(input, prepared.table);
    },
  });
}

function generateRouteTable(input: RouteTableInput, checked?: RouteTableSource): RouteTableSource {
  const root = resolve(input.root);

  if (input.styleMetadata) validateRouteStyleMetadata(input.manifest, input.styleMetadata);

  const moduleIds = new Map<string, string>();
  const modules = new Map<string, string>();
  const nodes: RouteNode[] = [];
  const nodeIds = new Map<RouteNode, string>();
  let loaderIndex = 0;

  const visit = (node: RouteNode): void => {
    if (nodeIds.has(node)) return;

    nodeIds.set(node, `node${nodes.length}`);

    nodes.push(node);

    for (const child of node.children) visit(child);
  };

  visit(input.manifest.root);

  const routeLoadPrograms =
    input.routeLoadPrograms === undefined
      ? undefined
      : validateRouteLoadPrograms(
          input.manifest,
          input.routeLoadPrograms,
          input.requestStaticPageIds ?? [],
        );

  const shiftSite = (site: RouteTableReferenceSite, offset: number): RouteTableReferenceSite => ({
    ...site,
    span: { start: site.span.start + offset, end: site.span.end + offset },
    ...(site.importSpan
      ? {
          importSpan: {
            start: site.importSpan.start + offset,
            end: site.importSpan.end + offset,
          },
        }
      : {}),
    ...(site.siteIdSpan
      ? {
          siteIdSpan: {
            start: site.siteIdSpan.start + offset,
            end: site.siteIdSpan.end + offset,
          },
        }
      : {}),
    ...(site.callableSpan
      ? {
          callableSpan: {
            start: site.callableSpan.start + offset,
            end: site.callableSpan.end + offset,
          },
        }
      : {}),
  });

  const moduleSpecifier = (filename: string): string => {
    const absolute = resolve(filename);
    const existing = moduleIds.get(absolute);

    if (existing) return existing;

    const specifier = `${input.moduleSpecifierPrefix ?? "hesperia-route-module:"}${moduleIds.size}`;

    moduleIds.set(absolute, specifier);

    modules.set(specifier, absolute);

    return specifier;
  };

  const viewStylesSource = (styles: {
    readonly page?: RouteViewStyles;
    readonly notFound?: RouteViewStyles;
  }): string => {
    let source = JSON.stringify(styles);

    if (!input.outputFilename?.endsWith(".ts")) return source;

    const annotated = new Set<string>();
    const identityType =
      ' as Parameters<typeof import("hesperia/runtime").createInternalStyleRuntime>[0]["compositions"][number]["compositionId"]';
    const annotate = (field: "destination" | "loading" | "compositionId", id: string): void => {
      const token = `${JSON.stringify(field)}:${JSON.stringify(id)}`;

      if (annotated.has(token)) return;

      if (!source.includes(token))
        throw new TypeError("A validated route style identity is absent");

      source = source.replaceAll(token, token + identityType);
      annotated.add(token);
    };

    for (const view of [styles.page, styles.notFound]) {
      if (!view) continue;

      annotate("destination", view.destination);
      annotate("loading", view.loading);

      for (const error of view.errors) annotate("compositionId", error.compositionId);
    }

    return source;
  };

  const nodeExpression = (node: RouteNode): { code: string; sites: RouteTableReferenceSite[] } => {
    const files: string[] = [];
    const fileSites: RouteTableReferenceSite[] = [];
    let filesLength = 0;

    const addFile = (code: string, sites: readonly RouteTableReferenceSite[]): void => {
      const offset = filesLength + (files.length === 0 ? 0 : 1);

      for (const site of sites) fileSites.push(shiftSite(site, offset));

      files.push(code);
      filesLength = offset + code.length;
    };

    const loader = (
      prefix: string,
      filename: string,
      specifier: string,
      declarationKey: string,
      resourceOriginKey: string,
      target: RouteTableReferenceSite["target"],
      guard: boolean,
    ): void => {
      const filenameLiteral = JSON.stringify(filename);
      const importLiteral = JSON.stringify(specifier);
      let code = `${prefix}${filenameLiteral},load:`;
      let siteIdSpan: { start: number; end: number } | undefined;
      let callableStart: number | undefined;
      let callableIdentifier: string | undefined;

      if (input.managedDevelopment) {
        callableIdentifier = `__hesperiaRouteLoader${loaderIndex++}`;
        callableStart = code.length;
        code +=
          `function ${callableIdentifier}(){` +
          `const span=routeUsePort.enter(${callableIdentifier});` +
          `let end:object={kind:"returned"};try{` +
          `const ticket=routeUsePort.reserve(span,`;
        const start = code.length;

        code += JSON.stringify("0".repeat(64));
        siteIdSpan = { start, end: code.length };
        code += `);let original:Promise<typeof import(${importLiteral})>;try{original=`;
      } else code += "()=>";

      const importStart = code.length;

      code += "import(";
      const importLiteralStart = code.length;

      code += `${importLiteral})`;
      const importEnd = code.length;

      if (input.managedDevelopment)
        code +=
          `;}catch(cause){try{routeUsePort.threw(ticket,cause);}catch{}throw cause;}` +
          `try{routeUsePort.observe(ticket,original);}catch{}` +
          `return original${guard ? "" : ".then(module=>module.default)"};` +
          `}catch(cause){end={kind:"threw",cause};throw cause;}` +
          `finally{try{routeUsePort.leave(span,end);}catch{}}}`;
      else if (!guard) code += ".then(module=>module.default)";

      const callableSpan =
        callableStart === undefined ? undefined : { start: callableStart, end: code.length };

      code += "}";

      addFile(code, [
        {
          declarationKey,
          resourceOriginKey,
          role: guard ? "guard-filename" : "route-filename",
          sourceCoordinateUnit: "utf16",
          span: { start: prefix.length, end: prefix.length + filenameLiteral.length },
          decodedValue: filename,
          target,
        },
        {
          declarationKey,
          resourceOriginKey,
          role: guard ? "guard-import" : "route-import",
          sourceCoordinateUnit: "utf16",
          span: { start: importLiteralStart, end: importLiteralStart + importLiteral.length },
          importSpan: { start: importStart, end: importEnd },
          ...(siteIdSpan ? { siteIdSpan } : {}),
          ...(callableSpan
            ? {
                callableSpan,
                callableIdentifier: callableIdentifier!,
                nativeUsePortName: "routeUsePort",
                nativeUseSpanName: "span",
              }
            : {}),
          decodedValue: specifier,
          target,
        },
      ]);
    };

    for (const role of roles) {
      const filename = node.files[role];

      if (!filename) continue;

      const specifier = moduleSpecifier(filename);
      const rootRelative = relative(root, resolve(filename)).replaceAll("\\", "/");

      const prefix = `${JSON.stringify(role)}:{filename:`;
      const target = Object.freeze({ kind: "route-module" as const, filename: resolve(filename) });
      const declarationKey = `route:${node.id}:${role}`;
      const resourceOriginKey = `route-module:${rootRelative}`;

      loader(prefix, rootRelative, specifier, declarationKey, resourceOriginKey, target, false);
    }

    if (node.files.route) {
      const guardUrl =
        input.guardUrls?.get(sourceKey(node.files.route)) ?? input.guardUrls?.get(node.files.route);

      if (guardUrl) {
        const guardImport = relativeAssetImport(guardUrl);
        const guard =
          input.guardArtifacts?.get(sourceKey(node.files.route)) ??
          input.guardArtifacts?.get(node.files.route);

        if (
          guard &&
          (guard.outputUrl !== guardUrl ||
            sourceKey(guard.routeFilename) !== sourceKey(node.files.route))
        )
          throw new TypeError(
            `Route guard reference does not match its original artifact: ${node.files.route}`,
          );

        const prefix = "guard:{filename:";
        const target = Object.freeze({
          kind: "route-guard" as const,
          filename: resolve(node.files.route),
          guard,
        });
        const declarationKey = `route:${node.id}:guard`;
        const resourceOriginKey = `route-guard:${relative(root, resolve(node.files.route)).replaceAll("\\", "/")}`;

        loader(prefix, guardUrl, guardImport, declarationKey, resourceOriginKey, target, true);
      }
    }

    const segmentLiterals = node.segments
      .map((part) => `{kind:${JSON.stringify(part.kind)},value:${JSON.stringify(part.value)}}`)
      .join(",");
    const segments = `[${segmentLiterals}]${input.outputFilename?.endsWith(".ts") ? " as const" : ""}`;
    const children = `[${node.children.map((child) => nodeIds.get(child)!).join(",")}]`;
    const viewStyles = input.styleMetadata?.views.get(node.id);
    const prefix = `{id:${JSON.stringify(node.id)},pattern:${JSON.stringify(node.pattern)},segments:${segments},files:{`;

    return {
      code: `${prefix}${files.join(",")}},children:${children}${viewStyles ? `,viewStyles:${viewStylesSource(viewStyles)}` : ""}}`,
      sites: fileSites.map((site) => shiftSite(site, prefix.length)),
    };
  };

  let declarations = input.managedDevelopment
    ? "type RouteModuleUsePort={enter(actualCallable:Function):object;leave(span:object,end:object):void;reserve(span:object,siteId:string):object;observe(ticket:object,original:Promise<unknown>):void;threw(ticket:object,cause:unknown):void};\nexport function createRouteTable(routeUsePort:RouteModuleUsePort){\n"
    : "";
  const sites: RouteTableReferenceSite[] = [];

  for (const node of [...nodes].reverse()) {
    const expression = nodeExpression(node);
    const prefix = `${declarations.length === 0 || declarations.endsWith("\n") ? "" : "\n"}const ${nodeIds.get(node)}=`;
    const offset = declarations.length + prefix.length;

    for (const site of expression.sites) sites.push(shiftSite(site, offset));

    declarations += `${prefix}${expression.code};`;
  }

  const rootExpression = nodeIds.get(input.manifest.root)!;
  const routes = `[${input.manifest.routes.map((node) => nodeIds.get(node)!).join(",")}]`;
  const publicFilePaths = JSON.stringify([...new Set(input.publicFilePaths ?? [])].sort());
  const routeLoadProgramsSource = routeLoadPrograms
    ? ",routeLoadPrograms:Object.freeze([" +
      routeLoadPrograms
        .map(
          (program) =>
            "Object.freeze({view:" +
            JSON.stringify(program.view) +
            ",routeId:" +
            JSON.stringify(program.routeId) +
            ",actionRouteIds:Object.freeze(" +
            JSON.stringify(program.actionRouteIds) +
            ")})",
        )
        .join(",") +
      "])"
    : "";
  const versionLiteral = input.outputFilename?.endsWith(".ts") ? "1 as const" : "1";
  let code =
    `${declarations}\nconst routeTable={version:${versionLiteral},root:${rootExpression},routes:${routes},publicFilePaths:Object.freeze(${publicFilePaths})${routeLoadProgramsSource}};\n` +
    (input.managedDevelopment
      ? "return routeTable;\n}\n"
      : "export {routeTable};\nexport default routeTable;\n");
  const managedDevelopment =
    input.managedDevelopment && Object.freeze({ ...input.managedDevelopment });
  const finalSites = sites.map((site) => {
    let siteId: string | undefined;

    if (managedDevelopment && site.importSpan && site.siteIdSpan) {
      siteId = managedNativeUseSiteIdForSourceSite(
        managedDevelopment.filename,
        site.importSpan,
        site.decodedValue,
        managedDevelopment.assetAttemptId,
      );

      if (!siteId)
        throw new TypeError("Managed route loader has no canonical native import identity");

      code =
        code.slice(0, site.siteIdSpan.start + 1) + siteId + code.slice(site.siteIdSpan.end - 1);
    }

    return Object.freeze({
      ...site,
      ...(siteId ? { siteId } : {}),
      span: Object.freeze(site.span),
      ...(site.importSpan ? { importSpan: Object.freeze(site.importSpan) } : {}),
      ...(site.siteIdSpan ? { siteIdSpan: Object.freeze(site.siteIdSpan) } : {}),
      ...(site.callableSpan ? { callableSpan: Object.freeze(site.callableSpan) } : {}),
    });
  });
  const entries = [...modules];

  if (
    checked &&
    (code !== checked.code ||
      checked.modules.size !== entries.length ||
      ![...checked.modules].every(
        ([specifier, target], index) =>
          entries[index]?.[0] === specifier && entries[index]?.[1] === target,
      ))
  )
    throw new TypeError("The emitted route table differs from the checked browser module");

  const table = checked ?? Object.freeze({ code, modules });

  routeTableReferenceSources.set(table, {
    source: Object.freeze({
      source: code,
      sites: Object.freeze(finalSites),
      ...(managedDevelopment ? { managedDevelopment } : {}),
    }),
    modules: Object.freeze(entries.map((entry) => Object.freeze(entry))),
  });

  return table;
}

function relativeAssetImport(path: string): string {
  if (!path.startsWith("/assets/") || path.includes("\\"))
    throw new TypeError(`Route guard asset path is not a logical browser asset: ${path}`);

  const segments = path.slice("/assets/".length).split("/");

  if (segments.some((segment) => !segment || segment === "." || segment === ".."))
    throw new TypeError(`Route guard asset path is not canonical: ${path}`);

  return `./${segments.join("/")}`;
}

function validateRouteLoadPrograms(
  manifest: RouteManifest,
  programs: readonly RouteLoadProgram[],
  requestStaticPageIds: readonly string[],
): readonly RouteLoadProgram[] {
  if (!Array.isArray(programs))
    throw new TypeError("The checked route-load population must be an array");

  const nodes = new Map<string, RouteNode>();
  const chains = new Map<string, readonly RouteNode[]>();
  const visit = (node: RouteNode, parents: readonly RouteNode[]): void => {
    if (!node.id || nodes.has(node.id))
      throw new TypeError("The route tree repeats or omits a route identity");

    const chain = [...parents, node];

    nodes.set(node.id, node);
    chains.set(node.id, chain);

    for (const child of node.children) visit(child, chain);
  };

  visit(manifest.root, []);

  const expected = new Map<
    string,
    {
      readonly view: RouteLoadProgram["view"];
      readonly routeId: string;
      readonly chain: readonly RouteNode[];
    }
  >();
  const addExpected = (view: RouteLoadProgram["view"], node: RouteNode): void => {
    const chain = chains.get(node.id);
    const key = JSON.stringify([view, node.id]);

    if (nodes.get(node.id) !== node || !chain || expected.has(key))
      throw new TypeError("The route-view population repeats or loses an actual route identity");

    expected.set(key, { view, routeId: node.id, chain });
  };

  for (const route of manifest.routes) {
    if (!route.files.page)
      throw new TypeError("A routable page has no actual scanner page declaration");

    addExpected("page", route);
  }

  for (const node of nodes.values()) if (node.files.notFound) addExpected("not-found", node);

  for (const routeId of requestStaticPageIds) {
    if (!expected.delete(JSON.stringify(["page", routeId])))
      throw new TypeError("The STATIC page roster repeats or invents a page view");
  }

  if (programs.length !== expected.size)
    throw new TypeError("The route-load programs must cover every actual route view");

  const selected = new Set<string>();

  return Object.freeze(
    programs.map((program) => {
      if (
        !program ||
        (program.view !== "page" && program.view !== "not-found") ||
        typeof program.routeId !== "string" ||
        !Array.isArray(program.actionRouteIds)
      )
        throw new TypeError("A checked route-load program has invalid fields");

      const key = JSON.stringify([program.view, program.routeId]);
      const selection = expected.get(key);

      if (!selection || selected.has(key))
        throw new TypeError("A route-load program repeats or invents a route view");

      let previousIndex = -1;
      const actionRouteIds = program.actionRouteIds.map((routeId: unknown) => {
        if (typeof routeId !== "string")
          throw new TypeError("A route-load action identity must be a string");

        const index = selection.chain.findIndex(
          (node) => node.id === routeId && node.files.route !== undefined,
        );

        if (index <= previousIndex)
          throw new TypeError(
            "Route-load action identities must follow their checked root-to-view order",
          );

        previousIndex = index;
        return routeId;
      });

      if (new Set(actionRouteIds).size !== actionRouteIds.length)
        throw new TypeError("A route-load program repeats an action identity");

      selected.add(key);

      return Object.freeze({
        view: program.view,
        routeId: program.routeId,
        actionRouteIds: Object.freeze(actionRouteIds),
      });
    }),
  );
}

function validateRouteStyleMetadata(manifest: RouteManifest, metadata: RouteStylePlan): void {
  const compositions = new Set<string>();

  for (const item of metadata.compositions) {
    if (!item.compositionId || compositions.has(item.compositionId))
      throw new TypeError(`Duplicate or missing stylesheet composition ID: ${item.compositionId}`);

    compositions.add(item.compositionId);
  }

  const seenNodes = new Set<string>();

  const checkView = (
    node: RouteNode,
    chain: readonly RouteNode[],
    mode: "page" | "notFound",
    view: RouteViewStyles | undefined,
  ): void => {
    if (!node.files[mode] && view)
      throw new TypeError(`Route ${node.id} has ${mode} styles without a ${mode} file`);

    if (node.files[mode] && !view)
      throw new TypeError(`Route ${node.id} is missing ${mode} style metadata`);

    if (!view) return;

    for (const id of [view.destination, view.loading])
      if (!compositions.has(id))
        throw new TypeError(`Route ${node.id} references unknown stylesheet composition ${id}`);

    const boundaries = new Set<string>();

    for (const error of view.errors) {
      if (boundaries.has(error.boundaryNodeId))
        throw new TypeError(`Route ${node.id} repeats error boundary ${error.boundaryNodeId}`);

      boundaries.add(error.boundaryNodeId);

      if (!chain.some((item) => item.id === error.boundaryNodeId && item.files.error))
        throw new TypeError(
          `Route ${node.id} has non-ancestor error boundary ${error.boundaryNodeId}`,
        );

      if (!compositions.has(error.compositionId))
        throw new TypeError(
          `Route ${node.id} references unknown stylesheet composition ${error.compositionId}`,
        );
    }
  };

  const visit = (node: RouteNode, ancestors: readonly RouteNode[]): void => {
    if (seenNodes.has(node.id)) throw new TypeError(`Duplicate route node ID ${node.id}`);

    seenNodes.add(node.id);

    const chain = [...ancestors, node];
    const views = metadata.views.get(node.id);

    checkView(node, chain, "page", views?.page);

    checkView(node, chain, "notFound", views?.notFound);

    for (const child of node.children) visit(child, chain);
  };

  visit(manifest.root, []);

  for (const id of metadata.views.keys())
    if (!seenNodes.has(id)) throw new TypeError(`Unknown route style node ${id}`);
}

function sourceKey(filename: string): string {
  const normalized = resolve(filename).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
