import { moduleImportCoverage, type SourceImport } from "./native-module-imports.ts";
import { createHash } from "node:crypto";
import { parseSync } from "oxc-parser";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import {
  NativeModuleResolver,
  readConfiguredNativeLookup,
  type NativeModuleResolution,
  type NativeResolutionPolicy,
} from "./native-module-resolution.ts";
import type { BrowserBuildMode, ModuleResolver } from "./module-resolution.ts";
import type { PreparedNativeImportEdge } from "./project-compilation.ts";
import { absolutePathKey as sourceKey } from "./utils.ts";

const nativeResolve = NativeModuleResolver.prototype.resolve;
const nativeEntry = NativeModuleResolver.prototype.resolveCompilerEntry;

type Selected = Extract<NativeModuleResolution, { kind: "resolved" }>;
export interface ConfiguredNativeBootstrap {
  readonly runtimeIssuer: string;
  readonly runtime: Selected;
  readonly nativeOwnerSpecifier: string;
  readonly nativeOwner: Selected;
  readonly bridgeOwnerRequests: ReadonlyMap<string, string>;
}
export interface ConfiguredWalkDiagnostics {
  projectError(message: string): Error;
  requestFailure(input: {
    importer: string;
    request: string;
    failure: string;
    cause: unknown;
    authoredLocation?: PreparedNativeImportEdge["authoredLocation"];
  }): Error;
}
export interface ConfiguredNativeWalk {
  readonly requestModules: readonly string[];
  readonly requestRoots: readonly string[];
  readonly capturedSourceImports: readonly CapturedSourceImport[];
}
type CapturedSourceImport = Pick<SourceImport, "kind" | "specifier" | "reExports" | "exportAll"> & {
  readonly importer: string;
  readonly sourceDigest: string;
};

export function configuredRequestWalker(
  root: string,
  requestRoots: readonly string[],
  dispatcher: string,
  compositionIssuer: string | undefined,
  runtimeModule: string,
  checked: ModuleResolver,
  preparedEdges: readonly PreparedNativeImportEdge[],
  preparedModuleFilenames: readonly string[],
  population: readonly { readonly filename: string; readonly source: string }[],
  active: () => boolean,
  rootsTaken: () => boolean,
) {
  let fork: NativeModuleResolver | undefined;
  let constructorTaken = false;
  let started = false;
  let completed: ConfiguredNativeWalk | undefined;
  let stillOwned: (() => boolean) | undefined;
  const captured = new Map<string, { readonly filename: string; readonly source: string }>();

  return {
    createResolver(
      sources: ReadonlyMap<string, string>,
      mode: BrowserBuildMode,
      policy: NativeResolutionPolicy,
      generatedImports: ReadonlyMap<string, string>,
    ) {
      if (constructorTaken || !active())
        throw new TypeError("Configured Native resolver construction has expired");

      constructorTaken = true;

      if (mode !== "production")
        throw new TypeError("Configured Native discovery requires production mode");

      const inputs = new Map(sources);

      for (const [filename, source] of inputs)
        captured.set(sourceKey(filename), { filename, source });

      if (
        !population.every(
          (row) => captured.get(sourceKey(resolve(root, row.filename)))?.source === row.source,
        )
      )
        throw new TypeError("Configured Native resolver sources differ from the prepared Program");

      const selected = new NativeModuleResolver(
        root,
        inputs,
        mode,
        policy,
        new Map(),
        checked,
      ).forkWithGeneratedSources(new Map(), generatedImports);

      if (selected.policy.binding.descriptorIdentity !== "hesperia.target/bun-hono/1" || !active())
        throw new TypeError("Configured Native discovery lost its Bun/Hono resolver");

      fork = selected;
      return selected;
    },
    walk(
      resolution: NativeModuleResolver,
      bootstrap: ConfiguredNativeBootstrap,
      diagnostics: ConfiguredWalkDiagnostics,
    ): ConfiguredNativeWalk {
      if (!fork || resolution !== fork || started || !rootsTaken() || !active())
        throw new TypeError("Configured Native request walk requires its fresh resolver fork");

      started = true;
      const { runtimeIssuer, runtime, nativeOwnerSpecifier, nativeOwner } = bootstrap;

      if (compositionIssuer) {
        if (sourceKey(runtimeIssuer) !== sourceKey(compositionIssuer))
          throw new TypeError(
            "Configured Native Runtime issuer differs from its first composition",
          );
      } else {
        const internal = readConfiguredNativeLookup(
          resolution,
          dispatcher,
          "@hesperia/hosting/internal",
        );

        if (internal?.kind !== "resolved")
          throw new TypeError("Configured Data-only dispatcher lost its Hosting entry");

        const specifier = namedReExportSpecifier(internal.source, internal.filename, [
          "createFilesystemServerEntry",
          "filesystemServerEntryOwner",
        ]);
        const factory =
          specifier && readConfiguredNativeLookup(resolution, internal.filename, specifier);

        if (
          !factory ||
          factory.kind !== "resolved" ||
          sourceKey(runtimeIssuer) !== sourceKey(factory.filename) ||
          namedImportSpecifier(factory.source, factory.filename, "validateServerRouteLoadValue") !==
            "hesperia/runtime"
        )
          throw new TypeError(
            "Configured Data-only Runtime issuer differs from its Hosting factory",
          );
      }

      if (
        readConfiguredNativeLookup(resolution, runtimeIssuer, "hesperia/runtime") !== runtime ||
        nativeReExportSpecifier(runtime.source, runtime.filename, "createNativeModuleRuntime") !==
          nativeOwnerSpecifier ||
        readConfiguredNativeLookup(resolution, runtime.filename, nativeOwnerSpecifier) !==
          nativeOwner
      )
        throw new TypeError("Configured Native walk lost its actual bootstrap selections");

      const checkedBootstrap = (from: string, specifier: string, selected: Selected) => {
        const edge = checked.capturedRequestEdge(from, specifier);

        return (
          edge?.outcome === "resolved" &&
          sourceKey(edge.resolvedFilename) === sourceKey(selected.filename) &&
          edge.resolvedDigest === selected.digest
        );
      };

      if (
        !checkedBootstrap(runtimeIssuer, "hesperia/runtime", runtime) ||
        !checkedBootstrap(runtime.filename, nativeOwnerSpecifier, nativeOwner)
      )
        throw new TypeError(
          "Configured Native bootstrap differs from the original checked resolution",
        );

      const bridgeOwnerRequests = new Map(bootstrap.bridgeOwnerRequests);

      for (const [key, specifier] of bridgeOwnerRequests) {
        const bridge = captured.get(key);
        const path =
          bridge && relative(dirname(bridge.filename), nativeOwner.filename).replaceAll("\\", "/");

        if (
          !bridge ||
          !path ||
          isAbsolute(path) ||
          /^[A-Za-z]:[\\/]/u.test(path) ||
          (path.startsWith("./") || path.startsWith("../") ? path : "./" + path) !== specifier ||
          (namedImportSpecifier(bridge.source, bridge.filename, "createNativeModuleEntryBridge") !==
            specifier &&
            !isNativeOwnerFactory(bridge.filename, bridge.source, specifier))
        )
          throw new TypeError("Configured Native walk lost a generated owner import");
      }

      const preparedModuleKeys = new Set(preparedModuleFilenames.map(sourceKey));
      const edgesByImporter = new Map<string, PreparedNativeImportEdge[]>();
      const requestFailure = (input: Parameters<ConfiguredWalkDiagnostics["requestFailure"]>[0]) =>
        diagnostics.requestFailure(input);
      const assertCheckedSelection = (from: string, specifier: string, selected: Selected) => {
        const result = checked.resolve(from, specifier);

        if (
          result.kind !== "resolved" ||
          sourceKey(result.filename) !== sourceKey(selected.filename) ||
          result.source !== selected.source
        )
          throw diagnostics.projectError(
            `Native target import ${specifier} does not match the final checked source identity: ${from}`,
          );
      };
      const requestForEdge = (edge: PreparedNativeImportEdge): string => {
        if (edge.kind === "dynamic-finite")
          return `finite dynamic imports ${JSON.stringify(edge.specifiers)}`;

        if (edge.kind === "dynamic-unbounded") return "unbounded dynamic import";

        return `${edge.kind} import ${JSON.stringify(edge.specifier)}`;
      };

      for (const edge of preparedEdges) {
        const key = sourceKey(edge.importer);

        if (!preparedModuleKeys.has(key))
          throw requestFailure({
            importer: edge.importer,
            request: requestForEdge(edge),
            failure: "its importer is not in the exact checked server Program",
            cause: edge,
            authoredLocation: edge.authoredLocation,
          });

        const edges = edgesByImporter.get(key) ?? [];

        edges.push(edge);
        edgesByImporter.set(key, edges);
      }

      const queue = [...requestRoots];
      const seen = new Set<string>();
      const requestModules = new Map<string, string>();
      const capturedSourceImports: CapturedSourceImport[] = [];

      while (queue.length) {
        const filename = queue.shift()!;
        const key = sourceKey(filename);

        if (seen.has(key)) continue;

        seen.add(key);
        requestModules.set(key, filename);

        const source =
          captured.get(key) ??
          resolution.capturedSources.find((item) => sourceKey(item.filename) === key);

        if (!source)
          throw diagnostics.projectError(
            "The native request graph has no captured importer: " + filename,
          );

        const coverage = moduleImportCoverage(filename, source.source, true);
        const sourceDigest = "sha256-" + createHash("sha256").update(source.source).digest("hex");
        const isPreparedModule = preparedModuleKeys.has(key);

        for (const imported of coverage.imports) {
          if (imported.typeOnly || (isPreparedModule && imported.kind !== "re-export")) continue;

          capturedSourceImports.push(
            Object.freeze({
              importer: filename,
              sourceDigest,
              specifier: imported.specifier,
              kind: imported.kind,
              ...(imported.reExports ? { reExports: imported.reExports } : {}),
              ...(imported.exportAll ? { exportAll: true } : {}),
            }),
          );
        }

        const selectImport = (specifier: string, edge?: PreparedNativeImportEdge): void => {
          const selected =
            specifier === runtimeModule
              ? nativeEntry.call(resolution, filename, specifier, runtime.filename)
              : bridgeOwnerRequests.get(sourceKey(filename)) === specifier
                ? nativeEntry.call(resolution, filename, specifier, nativeOwner.filename)
                : nativeResolve.call(resolution, filename, specifier);

          if (selected.kind === "failure")
            throw requestFailure({
              importer: filename,
              request: "specifier " + JSON.stringify(specifier),
              failure: selected.message,
              cause: selected,
              ...(edge?.authoredLocation ? { authoredLocation: edge.authoredLocation } : {}),
            });

          if (readConfiguredNativeLookup(resolution, filename, specifier) !== selected)
            throw new TypeError("Configured Native request did not retain this resolver's result");

          if (selected.kind !== "resolved") return;

          if (specifier !== runtimeModule) {
            try {
              assertCheckedSelection(filename, specifier, selected);
            } catch (cause) {
              throw requestFailure({
                importer: filename,
                request: "specifier " + JSON.stringify(specifier),
                failure: cause instanceof Error ? cause.message : String(cause),
                cause,
                ...(edge?.authoredLocation ? { authoredLocation: edge.authoredLocation } : {}),
              });
            }
          }

          captured.set(sourceKey(selected.filename), selected);
          queue.push(selected.filename);
        };

        const packageRequests = !isPreparedModule
          ? resolution.capturedPackageRequires(filename, source.source)
          : undefined;

        if (packageRequests) {
          for (const specifier of packageRequests) selectImport(specifier);
        } else if (isPreparedModule) {
          for (const edge of edgesByImporter.get(key) ?? []) {
            if (edge.kind === "dynamic-unbounded")
              throw requestFailure({
                importer: filename,
                request: requestForEdge(edge),
                failure: "the prepared dynamic import is unbounded",
                cause: edge,
                authoredLocation: edge.authoredLocation,
              });

            const specifiers = edge.kind === "dynamic-finite" ? edge.specifiers : [edge.specifier];

            if (
              !specifiers.length ||
              specifiers.some(
                (specifier) => typeof specifier !== "string" || specifier.length === 0,
              )
            )
              throw requestFailure({
                importer: filename,
                request: requestForEdge(edge),
                failure: "the prepared import edge has no valid request set",
                cause: edge,
                authoredLocation: edge.authoredLocation,
              });

            for (const specifier of specifiers) selectImport(specifier, edge);
          }
        } else {
          if (!coverage.complete)
            throw diagnostics.projectError(
              "The native request graph has an uncovered module import: " + filename,
            );

          for (const imported of coverage.imports)
            if (!imported.typeOnly) selectImport(imported.specifier);
        }
      }

      if (!active()) throw new TypeError("Configured Native request walk expired during traversal");
      const output = Object.freeze({
        requestRoots,
        requestModules: Object.freeze(
          [...requestModules.values()].sort((left, right) => left.localeCompare(right)),
        ),
        capturedSourceImports: Object.freeze(capturedSourceImports),
      });

      stillOwned = () =>
        readConfiguredNativeLookup(resolution, runtimeIssuer, "hesperia/runtime") === runtime &&
        readConfiguredNativeLookup(resolution, runtime.filename, nativeOwnerSpecifier) ===
          nativeOwner;
      completed = output;
      return output;
    },
    owns(result: unknown): result is ConfiguredNativeWalk {
      return completed !== undefined && completed === result && stillOwned?.() === true;
    },
  };
}

function namedImportSpecifier(source: string, filename: string, name: string): string | undefined {
  let parsed: ReturnType<typeof parseSync>;

  try {
    const isTypeScript = /\.(?:ts|tsx|mts|cts)$/iu.test(filename);

    parsed = parseSync(filename, source, {
      lang: filename.endsWith(".tsx") ? "tsx" : isTypeScript ? "ts" : "js",
      astType: isTypeScript ? "ts" : "js",
      range: true,
      sourceType: "module",
    });
  } catch {
    return undefined;
  }

  const origins = new Set<string>();

  for (const item of parsed.program.body) {
    if (item.type !== "ImportDeclaration") continue;

    for (const value of item.specifiers) {
      if (value.type !== "ImportSpecifier") continue;

      const localName = value.local.type === "Identifier" ? value.local.name : undefined;
      const importedName =
        value.imported.type === "Identifier"
          ? value.imported.name
          : value.imported.type === "Literal" && typeof value.imported.value === "string"
            ? value.imported.value
            : undefined;

      if (localName === name && importedName === name) origins.add(item.source.value);
    }
  }

  return origins.size === 1 ? [...origins][0] : undefined;
}

function nativeReExportSpecifier(
  source: string,
  filename: string,
  exportName: string,
): string | undefined {
  let parsed: ReturnType<typeof parseSync>;

  try {
    const isTypeScript = /\.(?:ts|tsx|mts|cts)$/iu.test(filename);

    parsed = parseSync(filename, source, {
      lang: filename.endsWith(".tsx") ? "tsx" : isTypeScript ? "ts" : "jsx",
      astType: isTypeScript ? "ts" : "js",
      range: true,
      sourceType: "module",
    });
  } catch {
    return undefined;
  }

  if (parsed.errors.length) return undefined;

  const specifiers: string[] = [];

  for (const item of parsed.program.body) {
    if (item.type !== "ExportNamedDeclaration" || !item.source) continue;

    const matches = item.specifiers.some(
      (specifier) =>
        specifier.local.type === "Identifier" &&
        specifier.local.name === exportName &&
        specifier.exported.type === "Identifier" &&
        specifier.exported.name === exportName,
    );

    if (matches) specifiers.push(item.source.value);
  }

  return specifiers.length === 1 ? specifiers[0] : undefined;
}

function namedReExportSpecifier(
  source: string,
  filename: string,
  names: readonly string[],
): string | undefined {
  let parsed: ReturnType<typeof parseSync>;

  try {
    const isTypeScript = /\.(?:ts|tsx|mts|cts)$/iu.test(filename);

    parsed = parseSync(filename, source, {
      lang: filename.endsWith(".tsx") ? "tsx" : isTypeScript ? "ts" : "js",
      astType: isTypeScript ? "ts" : "js",
      range: true,
      sourceType: "module",
    });
  } catch {
    return undefined;
  }

  const origins = new Map<string, string>();

  for (const item of parsed.program.body) {
    if (item.type !== "ExportNamedDeclaration" || !item.source) continue;

    for (const value of item.specifiers) {
      const localName = value.local.type === "Identifier" ? value.local.name : undefined;
      const exportedName = value.exported.type === "Identifier" ? value.exported.name : undefined;

      if (localName !== undefined && localName === exportedName && names.includes(localName))
        origins.set(localName, item.source.value);
    }
  }

  const selected = new Set(
    names.map((name) => origins.get(name)).filter((value): value is string => value !== undefined),
  );

  return selected.size === 1 && names.every((name) => origins.has(name))
    ? [...selected][0]
    : undefined;
}

function isNativeOwnerFactory(filename: string, source: string, specifier: string): boolean {
  const parsed = parseSync(filename, source, {
    lang: "ts",
    astType: "ts",
    sourceType: "module",
  });
  const imports = parsed.program.body.filter(
    (item) =>
      item.type === "ImportDeclaration" &&
      item.specifiers.some(
        (member) =>
          member.type === "ImportNamespaceSpecifier" && member.local.name === "nativeOwner",
      ),
  );
  const selected = imports[0];

  return !(
    parsed.errors.length ||
    imports.length !== 1 ||
    !selected ||
    selected.type !== "ImportDeclaration" ||
    selected.importKind === "type" ||
    selected.specifiers.length !== 1 ||
    selected.source.value !== specifier
  );
}
