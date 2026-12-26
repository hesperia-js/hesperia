import type { ChannelProjectDefaults, ResolvedGeneratedAssets } from "hesperia/runtime";
import type { RouteTable } from "hesperia/routing";
import { managedNativeUseSiteIdForSourceSite } from "@hesperia/compiler/tooling";

export interface BrowserRouteDataBootstrapV1 {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeLoadPrograms: NonNullable<RouteTable["routeLoadPrograms"]>;
}

export interface ManagedDevelopmentStartupInput {
  readonly filename: string;
  readonly assetAttemptId: string;
  readonly publicRuntimeModule?: string;
}

export interface DevelopmentStartupReferenceSource {
  readonly filename: string;
  readonly source: string;
  readonly assetAttemptId: string;
  readonly assetAttemptSpan: { readonly start: number; readonly end: number };
  readonly publicRuntimeModule: string;
  readonly sites: readonly {
    readonly declarationKey: string;
    readonly role: "startup-import";
    readonly resourceOriginKey: string;
    readonly sourceCoordinateUnit: "utf16";
    readonly span: { readonly start: number; readonly end: number };
    readonly importSpan: { readonly start: number; readonly end: number };
    readonly decodedValue: string;
    readonly siteId: string;
    readonly siteIdSpan: { readonly start: number; readonly end: number };
    readonly nativeUsePortName: string;
    readonly nativeUsePermitName: string;
    readonly callableIdentifier: string;
    readonly callableSpan: { readonly start: number; readonly end: number };
  }[];
}

const developmentStartupSources = new WeakMap<
  ManagedDevelopmentStartupInput,
  DevelopmentStartupReferenceSource
>();

/** Read only the source and sites emitted for this original managed startup input. */
export function readDevelopmentStartupReferenceSource(
  input: ManagedDevelopmentStartupInput,
  source: string,
): DevelopmentStartupReferenceSource | undefined {
  const retained = developmentStartupSources.get(input);

  return retained?.source === source &&
    retained.filename === input.filename &&
    retained.assetAttemptId === input.assetAttemptId &&
    retained.publicRuntimeModule === (input.publicRuntimeModule ?? "hesperia/runtime")
    ? retained
    : undefined;
}

/** Virtual module identities used only by the browser build plugin. */
export const startupModules = Object.freeze({
  shell: "hesperia-app-shell",
  configuration: "hesperia-app-configuration",
  routes: "hesperia-app-routes",
});

/**
 * Generate an import-safe startup module with authored modules behind explicit loaders.
 * The caller chooses the mount and starts the application after importing this module.
 * @param channelDefaults The resolved defaults shared with this project's compiled definitions.
 */
export function browserStartupSource(
  hasConfiguration: boolean,
  channelDefaults: ChannelProjectDefaults,
  runtimeModule = "hesperia/runtime",
  routeDataCapability?: BrowserRouteDataBootstrapV1,
  browserPreloads = false,
  publicFiles?: readonly string[],
): string {
  if (browserPreloads && routeDataCapability)
    throw new TypeError("Browser preload startup must not use the Native route-data argument");

  if (publicFiles !== undefined && !browserPreloads)
    throw new TypeError("Public-file navigation requires browser/static startup");

  const publicFileOption =
    publicFiles === undefined ? "" : ", publicFiles: " + JSON.stringify(publicFiles);
  const routeModule = JSON.stringify(startupModules.routes);
  const routeDataTypeSource = routeDataCapability
    ? 'type RouteLoadProgram={readonly view:"page"|"not-found";readonly routeId:string;readonly actionRouteIds:readonly string[]};\ntype RouteDataBootstrapV1={readonly buildIdentity:string;readonly renderIdentity:string;readonly routeLoadPrograms:readonly RouteLoadProgram[]};\n'
    : "";
  const routeDataRoutes = routeDataCapability
    ? [
        "async () => {",
        "  const table = await import(" + routeModule + ").then(module => module.default);",
        "  const descriptor = routeDataBootstrap;",
        "  const sourcePrograms = table.routeLoadPrograms;",
        "  const hostPrograms = descriptor?.routeLoadPrograms;",
        "  const programsMatch = Array.isArray(sourcePrograms) && Array.isArray(hostPrograms) && sourcePrograms.length === hostPrograms.length && sourcePrograms.every((program, index) => {",
        "    const other = hostPrograms[index];",
        "    return other !== undefined && program.view === other.view && program.routeId === other.routeId && Array.isArray(program.actionRouteIds) && Array.isArray(other.actionRouteIds) && program.actionRouteIds.length === other.actionRouteIds.length && program.actionRouteIds.every((routeId: unknown, actionIndex: number) => routeId === other.actionRouteIds[actionIndex]);",
        "  });",
        "  if (!descriptor || descriptor.buildIdentity !== " +
          JSON.stringify(routeDataCapability.buildIdentity) +
          " || descriptor.renderIdentity !== " +
          JSON.stringify(routeDataCapability.renderIdentity) +
          " || !programsMatch) return table;",
        "  const routeLoadPrograms = Object.freeze(hostPrograms.map(program => Object.freeze({ view: program.view, routeId: program.routeId, actionRouteIds: Object.freeze([...program.actionRouteIds]) })));",
        "  return Object.freeze({ ...table, routeDataCapability: Object.freeze({ buildIdentity: descriptor.buildIdentity, renderIdentity: descriptor.renderIdentity, routeLoadPrograms }) });",
        "}",
      ].join(String.fromCharCode(10))
    : "() => import(" + routeModule + ").then(module => module.default)";

  return `import { bootstrapApplication } from ${JSON.stringify(runtimeModule)};
import type { ResolvedGeneratedAssets } from ${JSON.stringify(runtimeModule)};
${routeDataTypeSource}
export async function start(mountPath: string, generatedAssets: ResolvedGeneratedAssets${browserPreloads ? ", modulePreloads?: Readonly<Record<string, readonly string[]>>" : routeDataCapability === undefined ? "" : ", routeDataBootstrap?: RouteDataBootstrapV1"}): Promise<void> {
  await bootstrapApplication(window, {
    configuration: ${hasConfiguration ? `() => import(${JSON.stringify(startupModules.configuration)}).then(module => module.default)` : "() => ({})"},
    shell: () => import(${JSON.stringify(startupModules.shell)}).then(module => module.default),
    routes: ${routeDataRoutes},
  }, { mountPath, channelDefaults: ${JSON.stringify(channelDefaults)}, generatedAssets${browserPreloads ? ", modulePreloads" : ""}${publicFileOption} });
}
`;
}

/** Generate the development entry that binds transport to an authority-only root. */
export function developmentStartupSource(
  hasConfiguration: boolean,
  styleRuntimeModule: string | undefined,
  channelDefaults: ChannelProjectDefaults,
  runtimeModule = "hesperia/internal/compiler-runtime",
  managed?: ManagedDevelopmentStartupInput,
): string {
  if (managed)
    return managedDevelopmentStartupSource(
      hasConfiguration,
      styleRuntimeModule,
      channelDefaults,
      runtimeModule,
      managed,
    );

  return `${styleRuntimeModule ? `import { styles as initialStyles } from ${JSON.stringify(styleRuntimeModule)};\n` : ""}import { bootstrapDevelopmentAuthorityApplication } from ${JSON.stringify(runtimeModule)};
import type { DevelopmentRootInitialization, ResolvedGeneratedAssets } from ${JSON.stringify(runtimeModule)};

const requiredMeta = (name: string): HTMLMetaElement => {
  const matches = document.querySelectorAll<HTMLMetaElement>(\`meta[name="\${name}"]\`);
  if (matches.length !== 1) throw new TypeError(\`Expected one development meta value for \${name}\`);
  return matches[0]!;
};

export async function start(mountPath: string, generatedAssets: ResolvedGeneratedAssets) {
  const publication = JSON.parse(requiredMeta("hesperia-development-publication").content) as DevelopmentRootInitialization["publication"];
  const eventsURL = new URL(requiredMeta("hesperia-development-events").content, location.href);
  const styles = ${styleRuntimeModule ? "initialStyles" : "undefined"};
  const development: Pick<Extract<
    DevelopmentRootInitialization,
    { readonly kind: "authority-only" }
  >, "kind" | "publication"> = { kind: "authority-only", publication };
  const modules = {
    configuration: ${hasConfiguration ? `() => import(${JSON.stringify(startupModules.configuration)}).then(module => module.default)` : "() => ({})"},
    shell: () => import(${JSON.stringify(startupModules.shell)}).then(module => module.default),
    routes: () => import(${JSON.stringify(startupModules.routes)}).then(module => module.default),
  };
  const boot = await bootstrapDevelopmentAuthorityApplication(window, modules, development, {
    mountPath,
    channelDefaults: ${JSON.stringify(channelDefaults)},
    generatedAssets,
  });
  boot.updates.connect(eventsURL);
  return { ...boot, ...(styles === undefined ? {} : { styles }) };
}
`;
}

function managedDevelopmentStartupSource(
  hasConfiguration: boolean,
  styleRuntimeModule: string | undefined,
  channelDefaults: ChannelProjectDefaults,
  runtimeModule: string,
  input: ManagedDevelopmentStartupInput,
): string {
  const publicRuntimeModule = input.publicRuntimeModule ?? "hesperia/runtime";
  let source =
    `${styleRuntimeModule ? `import { styles as initialStyles } from ${JSON.stringify(styleRuntimeModule)};\n` : ""}` +
    `import * as Runtime from ${JSON.stringify(publicRuntimeModule)};\n` +
    `import type { DevelopmentRootInitialization, ResolvedGeneratedAssets } from ${JSON.stringify(runtimeModule)};\n` +
    `export { Runtime };\n\n` +
    `type ModuleUsePort = { reserve(permit: object, siteId: string): object; observe(ticket: object, original: Promise<unknown>): void; threw(ticket: object, cause: unknown): void };\n` +
    `type Initial = Extract<DevelopmentRootInitialization, {readonly kind:"authority-only"}> | Omit<Extract<DevelopmentRootInitialization, {readonly kind:"compatible"}>, "capabilities">;\n` +
    `const requiredMeta = (name: string): HTMLMetaElement => {\n` +
    `  const matches = document.querySelectorAll<HTMLMetaElement>(\`meta[name="\${name}"]\`);\n` +
    `  if (matches.length !== 1) throw new TypeError(\`Expected one development meta value for \${name}\`);\n` +
    `  return matches[0]!;\n};\n\n` +
    `export async function start(mountPath: string, generatedAssets: ResolvedGeneratedAssets) {\n` +
    `  const initial = JSON.parse(requiredMeta("hesperia-development-initialization").content) as Initial;\n` +
    `  if (Object.hasOwn(initial, "capabilities")) throw new TypeError("Development initialization cannot serialize local capabilities");\n` +
    `  if (initial.initialAssetAttemptId !== `;
  const assetAttemptStart = source.length;

  source += JSON.stringify(input.assetAttemptId);
  const assetAttemptEnd = source.length;

  source +=
    `) throw new TypeError("Development startup belongs to another asset attempt");\n` +
    `  const styles = ${styleRuntimeModule ? "initialStyles" : "undefined"};\n` +
    `  const development = initial.kind === "compatible" ? {...initial, capabilities: {runtime: Runtime, ...(styles === undefined ? {} : {styles})}} : initial;\n` +
    `  const modules = {\n`;
  const sites: DevelopmentStartupReferenceSource["sites"][number][] = [];
  const pendingSites: {
    readonly idStart: number;
    readonly idEnd: number;
    readonly role: string;
    readonly specifier: string;
    readonly span: { readonly start: number; readonly end: number };
    readonly importSpan: { readonly start: number; readonly end: number };
    readonly callableIdentifier: string;
    readonly callableSpan: { readonly start: number; readonly end: number };
  }[] = [];

  const appendLoader = (role: string, specifier: string): void => {
    const callableIdentifier = `__hesperiaStartup_${role}`;

    source += `    ${role}: `;
    const callableStart = source.length;

    source +=
      `function ${callableIdentifier}(port?: ModuleUsePort, permit?: object) {\n` +
      `      if (!port || !permit) throw new TypeError("Managed startup import has no original Runtime permit");\n` +
      `      const ticket = port.reserve(permit, "`;
    const idStart = source.length;

    source += "0".repeat(64);
    const idEnd = source.length;

    source += `");\n      let original: Promise<typeof import(${JSON.stringify(specifier)})>;\n      try { original = `;
    const importStart = source.length;

    source += "import(";
    const start = source.length;

    source += JSON.stringify(specifier);
    const end = source.length;

    source += ")";
    const importEnd = source.length;

    source +=
      `; } catch (cause) { try { port.threw(ticket, cause); } catch {} throw cause; }\n` +
      `      try { port.observe(ticket, original); } catch {}\n` +
      `      return original.then(module => ${role === "routes" ? "module.createRouteTable(port)" : "module.default"});\n    }`;
    const callableSpan = { start: callableStart, end: source.length };

    source += ",\n";
    pendingSites.push({
      idStart,
      idEnd,
      role,
      specifier,
      span: { start, end },
      importSpan: { start: importStart, end: importEnd },
      callableIdentifier,
      callableSpan,
    });
  };

  if (hasConfiguration) appendLoader("configuration", startupModules.configuration);
  else source += "    configuration: () => ({}),\n";

  appendLoader("shell", startupModules.shell);
  appendLoader("routes", startupModules.routes);
  source +=
    `  };\n` +
    `  const boot = await Runtime.bootstrapDevelopmentApplication(window, modules, development, {\n` +
    `    mountPath, channelDefaults: ${JSON.stringify(channelDefaults)}, generatedAssets,\n  });\n` +
    `  boot.updates.connect(new URL(initial.eventsURL, location.href));\n  return boot;\n}\n`;

  for (const site of pendingSites) {
    const siteId = managedNativeUseSiteIdForSourceSite(
      input.filename,
      site.importSpan,
      site.specifier,
      input.assetAttemptId,
    );

    if (!siteId) throw new TypeError("Managed startup has no canonical native import identity");

    source = source.slice(0, site.idStart) + siteId + source.slice(site.idEnd);
    sites.push(
      Object.freeze({
        declarationKey: `startup:${site.role}`,
        role: "startup-import",
        resourceOriginKey: `startup-module:${site.specifier}`,
        sourceCoordinateUnit: "utf16",
        span: Object.freeze(site.span),
        importSpan: Object.freeze(site.importSpan),
        decodedValue: site.specifier,
        siteId,
        siteIdSpan: Object.freeze({ start: site.idStart - 1, end: site.idEnd + 1 }),
        nativeUsePortName: "port",
        nativeUsePermitName: "permit",
        callableIdentifier: site.callableIdentifier,
        callableSpan: Object.freeze(site.callableSpan),
      }),
    );
  }

  developmentStartupSources.set(
    input,
    Object.freeze({
      filename: input.filename,
      source,
      assetAttemptId: input.assetAttemptId,
      assetAttemptSpan: Object.freeze({ start: assetAttemptStart, end: assetAttemptEnd }),
      publicRuntimeModule,
      sites: Object.freeze(sites),
    }),
  );

  return source;
}

/** Minimal transport document; app.tsx supplies the authored HTML/head/body tree. */
export function browserStartupHtml(
  script: string,
  mountPath: string,
  generatedAssets: ResolvedGeneratedAssets,
): string {
  const entryPath = script.startsWith("/") ? script : `/${script}`;
  const mountPrefix = mountPath === "/" ? "" : mountPath;
  const importPath = `${mountPrefix}${entryPath}`;

  return `<!doctype html>\n<html><head><meta charset="utf-8"></head><body><script type="module">import { start } from ${JSON.stringify(importPath)}; await start(${JSON.stringify(mountPath)}, ${JSON.stringify(generatedAssets)});</script></body></html>\n`;
}
