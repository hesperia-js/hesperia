#!/usr/bin/env bun
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAIN_IMPORT = "#hesperia-cli-main";
const EXPECTED_PACKAGE_NAME = "@hesperia/language-server";
const EXPECTED_MAIN_ROUTE = {
  types: "./dist/cli-main.d.ts",
  development: "./dist/development/cli-main.js",
  default: "./dist/cli-main.js",
} as const;
const MAIN_ROUTE_KEYS = ["types", "development", "default"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPackageChild(packageRoot: string, targetPath: string): boolean {
  const fromRoot = relative(packageRoot, targetPath);

  return (
    fromRoot.length > 0 &&
    fromRoot !== ".." &&
    !fromRoot.startsWith(".." + sep) &&
    !isAbsolute(fromRoot)
  );
}

function samePath(left: string, right: string): boolean {
  return relative(left, right) === "" && relative(right, left) === "";
}

function canonicalPackageTarget(packageRoot: string, relativeTarget: string): string {
  const targetPath = resolve(packageRoot, relativeTarget);

  if (!isPackageChild(packageRoot, targetPath))
    throw new TypeError("Language-server main target is outside its package");

  const canonicalTarget = realpathSync(targetPath);

  if (!isPackageChild(packageRoot, canonicalTarget) || !statSync(canonicalTarget).isFile())
    throw new TypeError("Language-server main target is not a package-owned file");

  return canonicalTarget;
}

function resolveAdmittedMain(): string {
  const canonicalEntryPath = realpathSync(fileURLToPath(import.meta.url));
  const entryDirectory = dirname(canonicalEntryPath);
  const packageRoot = realpathSync(resolve(entryDirectory, ".."));
  const expectedEntryPath = resolve(packageRoot, "dist", "cli.js");

  if (
    basename(entryDirectory) !== "dist" ||
    basename(canonicalEntryPath) !== "cli.js" ||
    !samePath(canonicalEntryPath, expectedEntryPath)
  )
    throw new TypeError("Language-server CLI is not the package-owned dist entry");

  const expectedMetadataPath = resolve(packageRoot, "package.json");
  const packageMetadataPath = realpathSync(expectedMetadataPath);

  if (!samePath(packageMetadataPath, expectedMetadataPath))
    throw new TypeError("Language-server package metadata is not owned by its entry");

  const metadata: unknown = JSON.parse(readFileSync(packageMetadataPath, "utf8"));

  if (!isRecord(metadata) || metadata.name !== EXPECTED_PACKAGE_NAME)
    throw new TypeError("Language-server CLI is not running from its owning package");

  const imports = metadata.imports;

  if (!isRecord(imports)) throw new TypeError("Language-server private main route is missing");

  const mainRoute = imports[MAIN_IMPORT];

  if (!isRecord(mainRoute)) throw new TypeError("Language-server private main route is missing");

  const routeKeys = Object.keys(mainRoute);

  if (
    routeKeys.length !== MAIN_ROUTE_KEYS.length ||
    MAIN_ROUTE_KEYS.some(
      (key, index) => routeKeys[index] !== key || mainRoute[key] !== EXPECTED_MAIN_ROUTE[key],
    )
  )
    throw new TypeError("Language-server private main route is invalid");

  const developmentTarget = canonicalPackageTarget(packageRoot, EXPECTED_MAIN_ROUTE.development);
  const defaultTarget = canonicalPackageTarget(packageRoot, EXPECTED_MAIN_ROUTE.default);

  if (samePath(developmentTarget, defaultTarget))
    throw new TypeError("Language-server development and default main targets must be distinct");

  const resolvedUrl = new URL(import.meta.resolve(MAIN_IMPORT));

  if (resolvedUrl.protocol !== "file:" || resolvedUrl.search !== "" || resolvedUrl.hash !== "")
    throw new TypeError("Language-server native resolver returned a non-file main target");

  const resolvedPath = realpathSync(fileURLToPath(resolvedUrl));

  if (!isPackageChild(packageRoot, resolvedPath) || !statSync(resolvedPath).isFile())
    throw new TypeError("Language-server native resolver returned a non-package file");

  const canonicalResolvedUrl = pathToFileURL(resolvedPath).href;

  if (
    canonicalResolvedUrl !== pathToFileURL(developmentTarget).href &&
    canonicalResolvedUrl !== pathToFileURL(defaultTarget).href
  )
    throw new TypeError("Language-server native resolver returned an unadmitted main target");

  return canonicalResolvedUrl;
}

const mainModule: unknown = await import(resolveAdmittedMain());
const invokeLanguageServer = isRecord(mainModule) ? mainModule.invokeLanguageServer : undefined;

if (typeof invokeLanguageServer !== "function")
  throw new TypeError("Language-server main module has no invocation function");

invokeLanguageServer();
