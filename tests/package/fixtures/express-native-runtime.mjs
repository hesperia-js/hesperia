import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile, realpath, readdir, stat } from "node:fs/promises";
import http from "node:http";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createExpressHostServer } from "@hesperia/hosting/express/node";
import { createNodeHostServer } from "@hesperia/hosting/node";

const backendPath = "/__hesperia_express_fixture/backend";
const backendErrorPath = "/__hesperia_express_fixture/backend-error";
const heldBackendPath = "/__hesperia_express_fixture/backend-held";
const unreadPostPath = "/__hesperia_express_fixture/unread-post";
const postCloseBackendPath = "/__hesperia_express_fixture/post-close-backend";
const backendErrorMessage = "Express backend failure";
const bodyMarker = "chunked-request-body-crossed-hosting";
const postCloseMarker = "app-unchanged-after-closed-resource-rejection";
const unreadPostResponseBody = "unread POST response completed after Host close";
const binaryBytes = [0, 127, 128, 255, 13, 10];
const supplierControlHeader = "x-hesperia-supplier-control";
const supplierOriginalMethodHeader = "x-hesperia-original-method";
const supplierOriginalUrlHeader = "x-hesperia-original-url";
const supplierReleaseHeader = "x-hesperia-supplier-release";
const supplierReleaseBody = "hesperia-supplier-release-confirmed";
const supplierProgressBody = "hesperia-supplier-progress-confirmed";

/** @typedef {{ readonly [key: string]: unknown; readonly name?: unknown; readonly version?: unknown; readonly type?: unknown; readonly main?: unknown; readonly exports?: unknown; readonly imports?: unknown; readonly dependencies?: unknown; readonly optionalDependencies?: unknown; readonly peerDependencies?: unknown; readonly engines?: unknown; readonly os?: unknown; readonly cpu?: unknown; readonly napi?: unknown; readonly binary?: unknown; readonly browser?: unknown; readonly module?: unknown }} PackageManifest */
/** @typedef {{ readonly root: string; readonly manifest: PackageManifest; readonly manifestPath: string; readonly manifestBytes: number; readonly manifestSha256: string }} InstalledManifest */

/** @typedef {{ readonly searchRank: number; readonly searchPath: string; readonly packageRootPath: string | null; readonly installed: InstalledManifest | null; readonly error: string | null; readonly entryPath: string | null; readonly reason: string | null; readonly disposition: string }} PackageSearchCandidate */
/** @typedef {{ readonly kind: "optional-package-main"; readonly packageName: string; readonly path: string; readonly packageRootPath: string; readonly package: ReturnType<typeof packageIdentity>; readonly searchRank: number; readonly manifestMain: string }} NativePackageMainCandidate */
/** @typedef {{ readonly name: string; readonly kind: "native-addon" | "wasi-fallback"; readonly path: string; readonly canonicalPath: string | null; readonly bytes: number | null; readonly sha256: string | null; readonly status: "absent" | "observed" | "error" }} LocalNativeFileEntry */
/** @typedef {{ readonly status: "observed" | "partial" | "error"; readonly enumerationComplete: boolean; readonly directoryPath: string; readonly candidateNames: readonly string[]; readonly entries: readonly LocalNativeFileEntry[] }} LocalNativeFilesObservation */

const hostParserRequire = createRequire(import.meta.url);
const hostParserConfigNames = ["package.json", "tsconfig.json", "jsconfig.json", "bunfig.toml"];
const hostParserSourcePins = [
  {
    role: "public-api",
    sourceRelativePath: "packages/hosting/src/index.ts",
    bytes: 22339,
    sha256: "FDA435FBE00D25824169FA2AF88B5043DFA715D2CBF9D200A259F66B18200954",
    emittedRelativePath: "dist/index.js",
    relation: "index re-exports createTargetedHost",
  },
  {
    role: "targeted-host",
    sourceRelativePath: "packages/hosting/src/targeted-host.ts",
    bytes: 11922,
    sha256: "8D38343367E01755C35BCB3789494C4CEE187F51180DE725706C38FFC90A105F",
    emittedRelativePath: "dist/targeted-host.js",
    relation: "Node server profile dynamically imports the native target host",
  },
  {
    role: "native-target-host",
    sourceRelativePath: "packages/hosting/src/native-target-host.ts",
    bytes: 45570,
    sha256: "62E807C34D89B846C50093E44C3F0FCD3C30886F8AF31AAB59E3098E456B26DC",
    emittedRelativePath: "dist/native-target-host.js",
    relation: "native server executor admits the captured closure before entry import",
  },
  {
    role: "application-host",
    sourceRelativePath: "packages/hosting/src/application-host.ts",
    bytes: 29350,
    sha256: "C00D1D01688987292028680FA8CFF16A2C9D23671C27D0ADE2462EFDF4D5227A",
    emittedRelativePath: "dist/application-host.js",
    relation: "server host awaits its verified entry executor",
  },
  {
    role: "native-module-closure",
    sourceRelativePath: "packages/hosting/src/native-module-closure.ts",
    bytes: 37866,
    sha256: "E34E476215C2E2F6EB931F605933C8A7F719624715DB9D3E67AE51BDB99DC015",
    emittedRelativePath: "dist/native-module-closure.js",
    relation: "closure inspection calls parseSync for every visited module",
  },
];
const hostParserOxcLoaderPins = [
  {
    role: "parser-entry",
    relativePath: "src-js/index.js",
    bytes: 3645,
    sha256: "164A44660EB797757B760CB945C082FD123A45A33274398EA6490790B2ED3EDE",
  },
  {
    role: "bindings-loader",
    relativePath: "src-js/bindings.js",
    bytes: 29863,
    sha256: "8380312050403CB9FACF096ED135D6291316C4F1475092F8092C09A8647985D0",
  },
];

/** @param {Buffer | string} bytes */
function sha256Upper(bytes) {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {string} phase @param {string} operation @param {unknown} cause */
function observerErrorRow(phase, operation, cause) {
  return {
    phase,
    operation,
    name: cause instanceof Error ? cause.name : typeof cause,
    message: cause instanceof Error ? cause.message : String(cause),
  };
}

/** @param {unknown} cause @param {string} code @returns {cause is Record<string, unknown> & { readonly code: string }} */
function hasErrorCode(cause, code) {
  return isJsonObject(cause) && "code" in cause && cause.code === code;
}

/** @param {PackageManifest} manifest */
function relevantPackageFields(manifest) {
  /** @type {Record<string, unknown>} */
  const fields = {};

  for (const key of [
    "name",
    "version",
    "type",
    "main",
    "module",
    "exports",
    "imports",
    "browser",
    "os",
    "cpu",
    "engines",
    "napi",
    "binary",
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    if (Object.hasOwn(manifest, key)) fields[key] = manifest[key];
  }

  return fields;
}

/** @param {InstalledManifest} installed */
function packageIdentity(installed) {
  return {
    rootPath: installed.root,
    manifestPath: installed.manifestPath,
    manifestName: typeof installed.manifest.name === "string" ? installed.manifest.name : null,
    manifestVersion:
      typeof installed.manifest.version === "string" ? installed.manifest.version : null,
    manifestBytes: installed.manifestBytes,
    manifestSha256: installed.manifestSha256,
    relevantFields: relevantPackageFields(installed.manifest),
  };
}

/** @param {string} rootPath @returns {Promise<InstalledManifest>} */
async function readManifestAtRoot(rootPath) {
  const manifestPath = await realpath(join(rootPath, "package.json"));
  const manifestBytes = await readFile(manifestPath);
  const manifestValue = JSON.parse(manifestBytes.toString("utf8"));

  if (!isJsonObject(manifestValue))
    throw new TypeError("Package manifest is not a JSON object: " + manifestPath);

  return {
    root: dirname(manifestPath),
    manifest: /** @type {PackageManifest} */ (manifestValue),
    manifestPath,
    manifestBytes: manifestBytes.length,
    manifestSha256: sha256Upper(manifestBytes),
  };
}

/** @param {string} path */
/** @param {string} path */
function ancestorDirectories(path) {
  const directories = [];
  let directory = dirname(path);

  while (true) {
    directories.push(directory);
    const parent = dirname(directory);

    if (parent === directory) break;
    directory = parent;
  }

  return directories;
}

/** @param {string} issuerPath @param {string} packageName @param {unknown[]} observerErrors @param {string} phase @returns {Promise<PackageSearchCandidate[]>} */
async function findPackageCandidates(issuerPath, packageName, observerErrors, phase) {
  const names = packageName.split("/");
  const directories = ancestorDirectories(issuerPath);
  const candidates = [];

  for (let searchRank = 0; searchRank < directories.length; searchRank++) {
    const directory = directories[searchRank];
    const segment = basename(directory);

    if ((process.platform === "win32" ? segment.toLowerCase() : segment) === "node_modules")
      continue;

    const searchPath = join(directory, "node_modules", ...names);
    let directoryStat;

    try {
      directoryStat = await stat(searchPath);
    } catch (cause) {
      if (hasErrorCode(cause, "ENOENT") || hasErrorCode(cause, "ENOTDIR")) continue;
      observerErrors.push(observerErrorRow(phase, "stat-package-candidate", cause));
      continue;
    }

    if (!directoryStat.isDirectory()) continue;
    let packageRootPath = null;
    let installed = null;
    let error = null;

    try {
      packageRootPath = await realpath(searchPath);
      installed = await readManifestAtRoot(packageRootPath);
      packageRootPath = installed.root;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      observerErrors.push(observerErrorRow(phase, "read-package-candidate", cause));
    }

    candidates.push({
      searchRank,
      searchPath,
      packageRootPath,
      installed,
      error,
      entryPath: null,
      reason: null,
      disposition: "unusable",
    });
  }

  return candidates;
}

/** @param {InstalledManifest} installed */
async function packageEntry(installed) {
  const pinnedShape =
    installed.manifest.name === "oxc-parser" &&
    installed.manifest.version === "0.149.0" &&
    installed.manifest.exports === undefined &&
    installed.manifest.main === "src-js/index.js";

  if (!pinnedShape)
    return {
      status: "unresolved",
      entryPath: null,
      source: "pinned-main",
      reason:
        "nearest parser package metadata differs from the reviewed OXC 0.149.0 main-only shape",
    };

  const candidatePath = join(installed.root, "src-js/index.js");

  try {
    const entryPath = await realpath(candidatePath);
    const entryRelative = relative(installed.root, entryPath);

    if (entryRelative === ".." || entryRelative.startsWith(".." + sep) || isAbsolute(entryRelative))
      return {
        status: "unresolved",
        entryPath: null,
        source: "pinned-main",
        reason: "canonical parser entry escapes its package root",
      };

    if (!(await stat(entryPath)).isFile())
      return {
        status: "unresolved",
        entryPath: null,
        source: "pinned-main",
        reason: "declared parser main is not a file",
      };

    return { status: "unique", entryPath, source: "pinned-main", reason: null };
  } catch (cause) {
    return {
      status: "unresolved",
      entryPath: null,
      source: "pinned-main",
      reason: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/** @param {readonly string[]} execArguments */
function customConditionsFromExecArgv(execArguments) {
  const conditions = [];

  for (let index = 0; index < execArguments.length; index++) {
    const argument = execArguments[index];

    if (argument.startsWith("--conditions="))
      conditions.push(argument.slice("--conditions=".length));
    else if (argument === "--conditions" && typeof execArguments[index + 1] === "string") {
      conditions.push(execArguments[index + 1]);
      index++;
    }
  }

  return conditions.flatMap((value) => value.split(",").filter(Boolean));
}

function runtimeConditions() {
  return {
    classification: "observed-runtime-condition-inputs",
    processVersion: process.version,
    processVersions: { bun: process.versions.bun ?? null, node: process.versions.node ?? null },
    execArgv: process.execArgv,
    customConditionsFromExecArgv: customConditionsFromExecArgv(process.execArgv),
    loaderInputs: {
      NODE_OPTIONS: process.env.NODE_OPTIONS ? "present" : "absent",
      BUN_OPTIONS: process.env.BUN_OPTIONS ? "present" : "absent",
    },
    applicability: {
      package: "oxc-parser",
      entry: "main-only-no-exports",
      effect: "conditions-do-not-select-parser-entry",
    },
    status: "observed-inputs-active-set-not-derived",
  };
}

/** @param {string} specifier @param {string} key */
function matchesConditionAlias(specifier, key) {
  const wildcard = key.indexOf("*");

  if (wildcard < 0) return key === specifier;
  return (
    specifier.startsWith(key.slice(0, wildcard)) && specifier.endsWith(key.slice(wildcard + 1))
  );
}

/** @param {unknown} value */
function configBaseUrlMayAffectBareResolution(value) {
  if (!isJsonObject(value) || !isJsonObject(value.compilerOptions)) return false;
  return value.compilerOptions.baseUrl !== undefined && value.compilerOptions.baseUrl !== null;
}

/** @param {unknown} value @param {string} specifier */
function pathAliasMayMatch(value, specifier) {
  if (!isJsonObject(value)) return false;
  const compilerOptions = value.compilerOptions;

  if (!isJsonObject(compilerOptions) || !isJsonObject(compilerOptions.paths)) return false;
  return Object.keys(compilerOptions.paths).some((key) => matchesConditionAlias(specifier, key));
}

/** @param {string} path @param {string} kind @param {unknown[]} observerErrors */
async function readResolverConfig(path, kind, observerErrors) {
  try {
    const canonicalPath = await realpath(path);
    const bytes = await readFile(canonicalPath);
    const text = bytes.toString("utf8");
    const bunRuntime = typeof process.versions.bun === "string";
    let parseStatus = "raw-only";
    let exactNeutralBytes = false;
    /** @type {Record<string, unknown>} */
    let relevantFields = {};
    /** @type {Record<string, unknown> | null} */
    let parsedValue = null;

    if (kind === "package.json") {
      try {
        const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

        if (isJsonObject(value)) {
          parsedValue = value;
          parseStatus = "parsed-json";
          relevantFields = {};

          for (const key of [
            "name",
            "version",
            "type",
            "main",
            "module",
            "exports",
            "imports",
            "conditions",
            "browser",
          ])
            if (Object.hasOwn(value, key)) relevantFields[key] = value[key];
        } else parseStatus = "unparsed-json";
      } catch (cause) {
        parseStatus = "unparsed-json";
        observerErrors.push(
          observerErrorRow("resolver-configuration", "parse-package-config", cause),
        );
      }
    } else if (kind === "tsconfig.json" || kind === "jsconfig.json") {
      if (!bunRuntime) {
        parseStatus = "not-applicable";
        relevantFields = { resolverEffect: "not-applied-to-node-esm" };
      } else {
        try {
          const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

          if (isJsonObject(value)) {
            parsedValue = value;
            parseStatus = "parsed-json";
            const compilerOptions = isJsonObject(value.compilerOptions)
              ? value.compilerOptions
              : {};

            relevantFields = {
              extends: value.extends ?? null,
              compilerOptions: {
                baseUrl: compilerOptions.baseUrl ?? null,
                paths: compilerOptions.paths ?? null,
                customConditions: compilerOptions.customConditions ?? null,
                moduleResolution: compilerOptions.moduleResolution ?? null,
              },
            };
          } else parseStatus = "unparsed-json";
        } catch {
          parseStatus = "unparsed-json";
        }
      }
    } else {
      parseStatus = "observed-relevant-lines";
      const relevantLines = text
        .split(/\r?\n/)
        .map((line) => (line.split("#", 1)[0] ?? "").trim())
        .filter((line) => /conditions|preload|loader|external|paths/i.test(line));
      const preloadLines = relevantLines.filter((line) => /^preload\s*=/i.test(line));
      const resolverDirectiveNames = [];

      for (const name of ["conditions", "loader", "external", "paths"])
        if (relevantLines.some((line) => new RegExp("\\b" + name + "\\b", "i").test(line)))
          resolverDirectiveNames.push(name);

      relevantFields = {
        preloadState:
          preloadLines.length === 0
            ? "absent"
            : preloadLines.length === 1 && /^preload\s*=\s*\[\s*\]$/i.test(preloadLines[0])
              ? "empty-array"
              : "nonempty-or-unknown",
        resolverDirectiveNames,
      };
      const neutralText =
        "preload = []\n[install]\nauto = " +
        String.fromCharCode(39) +
        "disable" +
        String.fromCharCode(39) +
        "\n";

      exactNeutralBytes = bytes.equals(Buffer.from(neutralText, "utf8"));
    }

    const isTsConfig = kind === "tsconfig.json" || kind === "jsconfig.json";
    const extendsChain = isTsConfig
      ? bunRuntime
        ? await readConfigExtendsChain(canonicalPath, parsedValue, observerErrors)
        : { status: "not-applicable", entries: [] }
      : { status: "none", entries: [] };
    const nodeEffect =
      kind === "package.json" ? "applies-to-package-resolution" : "not-applied-to-node-esm";
    const bunEffect =
      kind === "package.json"
        ? "applies-to-package-resolution"
        : kind === "bunfig.toml"
          ? "bun-config-raw-hash-and-relevant-lines"
          : "checked-for-bun-path-aliases-and-baseUrl";

    return {
      path: canonicalPath,
      kind,
      bytes: bytes.length,
      sha256: sha256Upper(bytes),
      parseStatus,
      relevantFields,
      exactNeutralBytes,
      extendsChain,
      effect: { node: nodeEffect, bun: bunEffect },
      parsedValue,
    };
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return null;
    observerErrors.push(observerErrorRow("resolver-configuration", "read-config-file", cause));
    return {
      path,
      kind,
      bytes: null,
      sha256: null,
      parseStatus: "error",
      relevantFields: {},
      exactNeutralBytes: false,
      extendsChain: { status: "unresolved", entries: [] },
      effect: { node: "unknown", bun: "unknown" },
      parsedValue: null,
    };
  }
}

/** @param {string} fromPath @param {string} literal @param {unknown[]} observerErrors */
async function resolveConfigExtendsPath(fromPath, literal, observerErrors) {
  let classification;
  let candidatePaths = [];

  if (isAbsolute(literal)) {
    classification = "absolute";
    candidatePaths = [
      literal,
      literal.endsWith(".json") ? literal : literal + ".json",
      join(literal, "tsconfig.json"),
    ];
  } else if (literal.startsWith(".") || literal.startsWith("/")) {
    classification = "relative";
    const base = resolve(dirname(fromPath), literal);

    candidatePaths = [
      base,
      base.endsWith(".json") ? base : base + ".json",
      join(base, "tsconfig.json"),
    ];
  } else {
    classification = "package";

    for (const directory of ancestorDirectories(fromPath)) {
      const base = join(directory, "node_modules", literal);

      candidatePaths.push(
        base,
        base.endsWith(".json") ? base : base + ".json",
        join(base, "tsconfig.json"),
      );
    }
  }

  const found = [];
  const seen = new Set();

  for (const candidatePath of candidatePaths) {
    try {
      const canonicalPath = await realpath(candidatePath);

      if (seen.has(canonicalPath)) continue;
      if (!(await stat(canonicalPath)).isFile()) continue;
      seen.add(canonicalPath);
      found.push(canonicalPath);
    } catch (cause) {
      if (!hasErrorCode(cause, "ENOENT") && !hasErrorCode(cause, "ENOTDIR"))
        observerErrors.push(
          observerErrorRow("resolver-configuration", "resolve-config-extends", cause),
        );
    }
  }

  return { classification, paths: found };
}

/** @param {string} rootPath @param {unknown} rootValue @param {unknown[]} observerErrors */
async function readConfigExtendsChain(rootPath, rootValue, observerErrors) {
  if (!isJsonObject(rootValue)) return { status: "unresolved", entries: [] };
  const initial = rootValue.extends;

  if (initial === undefined) return { status: "none", entries: [] };
  const queue = [];

  if (typeof initial === "string") queue.push({ fromPath: rootPath, literal: initial });
  else if (Array.isArray(initial) && initial.every((item) => typeof item === "string")) {
    for (const literal of initial) queue.push({ fromPath: rootPath, literal });
  } else return { status: "unresolved", entries: [] };

  const entries = [];
  const visited = new Set([rootPath]);
  let status = "resolved";

  while (queue.length) {
    const item = queue.shift();

    if (!item || entries.length > 32) {
      status = "unresolved";
      break;
    }

    const resolution = await resolveConfigExtendsPath(item.fromPath, item.literal, observerErrors);

    if (resolution.paths.length === 0) {
      entries.push({
        literal: item.literal,
        classification: resolution.classification,
        path: null,
        bytes: null,
        sha256: null,
        relevantFields: {},
        parseStatus: "unresolved",
      });
      status = "unresolved";
      continue;
    }

    if (resolution.paths.length > 1) status = "ambiguous";
    const selectedPath = resolution.paths[0];

    if (visited.has(selectedPath)) {
      entries.push({
        literal: item.literal,
        classification: resolution.classification,
        path: selectedPath,
        bytes: null,
        sha256: null,
        relevantFields: {},
        parseStatus: "cycle",
      });
      status = "ambiguous";
      continue;
    }

    visited.add(selectedPath);
    let bytes;

    try {
      bytes = await readFile(selectedPath);
    } catch (cause) {
      entries.push({
        literal: item.literal,
        classification: resolution.classification,
        path: selectedPath,
        bytes: null,
        sha256: null,
        relevantFields: {},
        parseStatus: "error",
      });
      observerErrors.push(observerErrorRow("resolver-configuration", "read-config-extends", cause));
      status = "unresolved";
      continue;
    }

    let parsed;

    try {
      parsed = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      entries.push({
        literal: item.literal,
        classification: resolution.classification,
        path: selectedPath,
        bytes: bytes.length,
        sha256: sha256Upper(bytes),
        relevantFields: {},
        parseStatus: "unparsed-json",
      });
      status = "unresolved";
      continue;
    }

    if (!isJsonObject(parsed)) {
      entries.push({
        literal: item.literal,
        classification: resolution.classification,
        path: selectedPath,
        bytes: bytes.length,
        sha256: sha256Upper(bytes),
        relevantFields: {},
        parseStatus: "unparsed-json",
      });
      status = "unresolved";
      continue;
    }

    const compilerOptions = isJsonObject(parsed.compilerOptions) ? parsed.compilerOptions : {};
    const relevantFields = {
      extends: parsed.extends ?? null,
      compilerOptions: {
        baseUrl: compilerOptions.baseUrl ?? null,
        paths: compilerOptions.paths ?? null,
        customConditions: compilerOptions.customConditions ?? null,
        moduleResolution: compilerOptions.moduleResolution ?? null,
      },
    };

    entries.push({
      literal: item.literal,
      classification: resolution.classification,
      path: selectedPath,
      bytes: bytes.length,
      sha256: sha256Upper(bytes),
      relevantFields,
      parseStatus: "parsed-json",
    });
    const next = parsed.extends;

    if (typeof next === "string") queue.push({ fromPath: selectedPath, literal: next });
    else if (Array.isArray(next) && next.every((child) => typeof child === "string")) {
      for (const literal of next) queue.push({ fromPath: selectedPath, literal });
    } else if (next !== undefined) status = "unresolved";
  }

  return { status, entries };
}

/** @param {readonly { readonly role: string; readonly path: string; readonly classification: string }[]} anchors @param {unknown[]} observerErrors */
async function collectResolverConfiguration(anchors, observerErrors) {
  const directoryMap = new Map();
  const checkedToFilesystemRoot = true;

  for (const anchor of anchors) {
    for (const directory of ancestorDirectories(anchor.path)) {
      const key = process.platform === "win32" ? directory.toLowerCase() : directory;
      let row = directoryMap.get(key);

      if (!row) {
        row = { path: directory, anchorRoles: [], present: [], absent: [] };
        directoryMap.set(key, row);
      }

      if (!row.anchorRoles.includes(anchor.role)) row.anchorRoles.push(anchor.role);
    }
  }

  const directories = [...directoryMap.values()];

  for (const directory of directories) {
    for (const kind of hostParserConfigNames) {
      const config = await readResolverConfig(join(directory.path, kind), kind, observerErrors);

      if (config) {
        const { parsedValue, ...publicConfig } = config;

        void parsedValue;
        directory.present.push(publicConfig);
      } else directory.absent.push(kind);
    }
  }

  const argumentsFound = [];

  for (let index = 0; index < process.execArgv.length; index++) {
    const argument = process.execArgv[index];

    if (argument === "--config") {
      const next = process.execArgv[index + 1];
      const pathValue = typeof next === "string" && !next.startsWith("--") ? next : null;

      argumentsFound.push({
        optionIndex: index,
        valueIndex: pathValue === null ? null : index + 1,
        form: "separate",
        argvValue: pathValue,
        pathValue,
      });
      if (pathValue !== null) index++;
    } else if (argument.startsWith("--config=")) {
      const value = argument.slice("--config=".length);

      argumentsFound.push({
        optionIndex: index,
        valueIndex: index,
        form: "equals",
        argvValue: argument,
        pathValue: value.length > 0 ? value : null,
      });
    }
  }

  const firstArgument = argumentsFound[0] ?? null;
  let selectedBunConfig = {
    selectionSource: "process.execArgv",
    status:
      argumentsFound.length === 0
        ? "no-explicit-config"
        : argumentsFound.length > 1
          ? "explicit-ambiguous"
          : firstArgument === null || firstArgument.pathValue === null
            ? "explicit-missing-value"
            : "explicit-unresolved",
    arguments: argumentsFound,
    requestedPath: null,
    path: null,
    bytes: null,
    sha256: null,
    parseStatus: null,
    exactNeutralBytes: false,
    neutralEffect: argumentsFound.length === 0 ? "not-selected" : "unresolved",
  };

  if (
    argumentsFound.length === 1 &&
    firstArgument !== null &&
    typeof firstArgument.pathValue === "string"
  ) {
    const requestedPath = isAbsolute(firstArgument.pathValue)
      ? resolve(firstArgument.pathValue)
      : resolve(process.cwd(), firstArgument.pathValue);
    const config = await readResolverConfig(requestedPath, "bunfig.toml", observerErrors);

    if (!config)
      selectedBunConfig = { ...selectedBunConfig, status: "explicit-missing-file", requestedPath };
    else {
      const neutralEffect = config.exactNeutralBytes
        ? "selected-neutral"
        : config.parseStatus === "error"
          ? "unresolved"
          : "selected-relevant";

      selectedBunConfig = {
        ...selectedBunConfig,
        status: config.parseStatus === "error" ? "explicit-read-error" : "explicit-unique",
        requestedPath,
        path: config.path,
        bytes: config.bytes,
        sha256: config.sha256,
        parseStatus: config.parseStatus,
        exactNeutralBytes: config.exactNeutralBytes,
        neutralEffect,
      };
    }
  }

  return {
    anchors,
    checkedConfigNames: hostParserConfigNames,
    checkedToFilesystemRoot,
    directories,
    selectedBunConfig,
    loaderEnvironment: {
      NODE_OPTIONS: process.env.NODE_OPTIONS ? "present" : "absent",
      NODE_PATH: process.env.NODE_PATH ? "present" : "absent",
      BUN_OPTIONS: process.env.BUN_OPTIONS ? "present" : "absent",
    },
  };
}

/** @param {unknown} value */
function configScalar(value) {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : null;
}

/** @param {string} platform @param {string} architecture @param {unknown} shlibSuffix @param {unknown} nodeTargetType */
function expectedNativeBindingPackages(platform, architecture, shlibSuffix, nodeTargetType) {
  if (platform === "win32" && architecture === "x64")
    return [
      shlibSuffix === "dll.a" || nodeTargetType === "shared_library"
        ? "@oxc-parser/binding-win32-x64-gnu"
        : "@oxc-parser/binding-win32-x64-msvc",
    ];

  if (platform === "win32" && architecture === "ia32")
    return ["@oxc-parser/binding-win32-ia32-msvc"];

  if (platform === "win32" && architecture === "arm64")
    return ["@oxc-parser/binding-win32-arm64-msvc"];

  if (platform === "darwin" && architecture === "x64")
    return ["@oxc-parser/binding-darwin-universal", "@oxc-parser/binding-darwin-x64"];

  if (platform === "darwin" && architecture === "arm64")
    return ["@oxc-parser/binding-darwin-universal", "@oxc-parser/binding-darwin-arm64"];

  if (platform === "linux" && architecture === "x64")
    return ["@oxc-parser/binding-linux-x64-gnu", "@oxc-parser/binding-linux-x64-musl"];

  if (platform === "linux" && architecture === "arm64")
    return ["@oxc-parser/binding-linux-arm64-gnu", "@oxc-parser/binding-linux-arm64-musl"];

  if (platform === "linux" && architecture === "arm")
    return ["@oxc-parser/binding-linux-arm-gnueabihf", "@oxc-parser/binding-linux-arm-musleabihf"];

  if (platform === "linux" && architecture === "ppc64")
    return ["@oxc-parser/binding-linux-ppc64-gnu"];

  if (platform === "linux" && architecture === "riscv64")
    return ["@oxc-parser/binding-linux-riscv64-gnu", "@oxc-parser/binding-linux-riscv64-musl"];

  if (platform === "linux" && architecture === "s390x")
    return ["@oxc-parser/binding-linux-s390x-gnu"];

  if (platform === "android" && architecture === "arm64")
    return ["@oxc-parser/binding-android-arm64"];

  if (platform === "android" && architecture === "arm")
    return ["@oxc-parser/binding-android-arm-eabi"];

  if (platform === "freebsd" && architecture === "x64") return ["@oxc-parser/binding-freebsd-x64"];

  if (platform === "openharmony" && architecture === "arm64")
    return ["@oxc-parser/binding-openharmony-arm64"];

  return [];
}

/** @param {readonly string[]} packageNames @param {string} loaderSource */
function expectedLocalNativeFileNames(packageNames, loaderSource) {
  const names = packageNames.map((packageName) => {
    const suffix = packageName.replace("@oxc-parser/binding-", "");

    return "parser." + suffix + ".node";
  });

  return [...new Set(names)].filter((name) => loaderSource.includes("./" + name));
}

/** @param {string} directory @param {readonly string[]} nativeNames @param {boolean} includeWasiFile @param {unknown[]} observerErrors @returns {Promise<LocalNativeFilesObservation>} */
async function directNativeFiles(directory, nativeNames, includeWasiFile, observerErrors) {
  const candidateNames = [
    ...new Set([...nativeNames, ...(includeWasiFile ? ["parser.wasi.cjs"] : [])]),
  ];
  /** @type {Array<Record<string, unknown>>} */
  const entries = [];
  let enumerationComplete = true;
  let names;

  try {
    names = await readdir(directory);
  } catch (cause) {
    observerErrors.push(
      observerErrorRow(
        "bindings-loader-selection",
        "enumerate-loader-relative-native-files",
        cause,
      ),
    );
    return {
      status: "error",
      enumerationComplete: false,
      directoryPath: directory,
      candidateNames,
      entries,
    };
  }

  for (const name of candidateNames) {
    const candidate = join(directory, name);
    const kind = name === "parser.wasi.cjs" ? "wasi-fallback" : "native-addon";

    if (!names.includes(name)) {
      entries.push({
        name,
        kind,
        path: candidate,
        canonicalPath: null,
        bytes: null,
        sha256: null,
        status: "absent",
      });
      continue;
    }

    try {
      const canonicalPath = await realpath(candidate);
      const bytes = await readFile(canonicalPath);

      entries.push({
        name,
        kind,
        path: candidate,
        canonicalPath,
        bytes: bytes.length,
        sha256: sha256Upper(bytes),
        status: "observed",
      });
    } catch (cause) {
      enumerationComplete = false;
      observerErrors.push(
        observerErrorRow("bindings-loader-selection", "read-loader-relative-native-file", cause),
      );
      entries.push({
        name,
        kind,
        path: candidate,
        canonicalPath: null,
        bytes: null,
        sha256: null,
        status: "error",
      });
    }
  }

  return {
    status: enumerationComplete ? "observed" : "partial",
    enumerationComplete,
    directoryPath: directory,
    candidateNames,
    entries,
  };
}

/** @param {unknown[]} observerErrors @param {readonly string[]} wasiPackageRoots @param {string | null} localWasiPath */
async function collectNativeAddonCache(observerErrors, wasiPackageRoots, localWasiPath) {
  let cache;

  try {
    cache = hostParserRequire.cache;
  } catch (cause) {
    observerErrors.push(observerErrorRow("native-addon-cache", "read-require-cache", cause));
    return {
      api: "createRequire(import.meta.url).cache",
      status: "error",
      enumerationComplete: false,
      entries: [],
      wasiBindingCacheKeys: [],
    };
  }

  if (!cache || typeof cache !== "object")
    return {
      api: "createRequire(import.meta.url).cache",
      status: "unavailable",
      enumerationComplete: false,
      entries: [],
      wasiBindingCacheKeys: [],
    };

  const keys = Object.keys(cache);
  const nativeKeys = keys.filter((key) => {
    const pathBeforeQuery = key.split("?")[0] ?? key;

    return pathBeforeQuery.toLowerCase().endsWith(".node");
  });
  const wasiBindingCacheKeys = keys.filter((key) => {
    if (localWasiPath && (key === localWasiPath || key.startsWith(localWasiPath + "?")))
      return true;

    return (
      key.includes("binding-wasm32-wasi") &&
      wasiPackageRoots.some(
        (root) => key === root || key.startsWith(root + sep) || key.startsWith(root + "?"),
      )
    );
  });
  const entries = [];
  let enumerationComplete = true;

  for (const cacheKey of nativeKeys) {
    const moduleRecord = cache[cacheKey];

    if (!moduleRecord) {
      enumerationComplete = false;
      observerErrors.push(
        observerErrorRow(
          "native-addon-cache",
          "dereference-native-cache-record",
          new TypeError("Native-looking cache key has no module record: " + cacheKey),
        ),
      );
      continue;
    }

    const moduleFilename = typeof moduleRecord.filename === "string" ? moduleRecord.filename : null;
    const moduleId = typeof moduleRecord.id === "string" ? moduleRecord.id : null;
    let canonicalFilePath = null;
    let fileBytes = null;
    let fileSha256 = null;
    let installed = null;

    if (moduleFilename && isAbsolute(moduleFilename)) {
      try {
        canonicalFilePath = await realpath(moduleFilename);
        const bytes = await readFile(canonicalFilePath);

        fileBytes = bytes.length;
        fileSha256 = sha256Upper(bytes);
        let directory = dirname(canonicalFilePath);

        while (true) {
          try {
            installed = await readManifestAtRoot(directory);
            break;
          } catch (cause) {
            if (!hasErrorCode(cause, "ENOENT") && !hasErrorCode(cause, "ENOTDIR")) throw cause;
          }

          const parent = dirname(directory);

          if (parent === directory) break;
          directory = parent;
        }

        if (!installed)
          throw new TypeError(
            "Native addon has no enclosing package manifest: " + canonicalFilePath,
          );
      } catch (cause) {
        enumerationComplete = false;
        observerErrors.push(
          observerErrorRow("native-addon-cache", "identify-native-addon-file", cause),
        );
      }
    } else {
      enumerationComplete = false;
      observerErrors.push(
        observerErrorRow(
          "native-addon-cache",
          "canonicalize-native-addon-file",
          new TypeError("Native module filename is missing, non-absolute, or non-canonicalizable"),
        ),
      );
    }

    let exportNames = [];

    try {
      if (
        moduleRecord.exports !== null &&
        (typeof moduleRecord.exports === "object" || typeof moduleRecord.exports === "function")
      )
        exportNames = Object.getOwnPropertyNames(moduleRecord.exports);
    } catch (cause) {
      enumerationComplete = false;
      observerErrors.push(
        observerErrorRow("native-addon-cache", "inspect-native-addon-export-names", cause),
      );
    }

    entries.push({
      cacheKey,
      moduleId,
      moduleFilename,
      loaded: moduleRecord.loaded === true,
      exportsType: typeof moduleRecord.exports,
      exportNames,
      canonicalFilePath,
      fileBytes,
      fileSha256,
      package: installed ? packageIdentity(installed) : null,
    });
  }

  return {
    api: "createRequire(import.meta.url).cache",
    status: "observed",
    enumerationComplete,
    entries,
    wasiBindingCacheKeys,
    wasiPackageRoots,
    localWasiPath,
  };
}

/** @param {string} specifier @param {"static"|"dynamic"} kind @param {string} emittedText */
function edgePresent(specifier, kind, emittedText) {
  if (kind === "static")
    return (
      emittedText.includes('from "' + specifier + '"') ||
      emittedText.includes("from '" + specifier + "'")
    );

  return (
    emittedText.includes('import("' + specifier + '")') ||
    emittedText.includes("import('" + specifier + "')")
  );
}

/** @param {InstalledManifest} hostingPackage @param {string} publicRootEntry @param {unknown[]} observerErrors */
async function collectHostParsePath(hostingPackage, publicRootEntry, observerErrors) {
  const steps = [];
  let complete = true;

  for (const pin of hostParserSourcePins) {
    const sourceReference = {
      relativePath: pin.sourceRelativePath,
      expectedBytes: pin.bytes,
      expectedSha256: pin.sha256,
      classification: "selected-source-reference",
    };
    const emittedCandidate = join(hostingPackage.root, pin.emittedRelativePath);
    let emittedPath = emittedCandidate;
    let emittedBytes = null;
    let emittedStatus = "missing";
    let emittedSha256 = null;
    let emittedText = "";

    try {
      emittedPath = await realpath(emittedCandidate);
      const bytes = await readFile(emittedPath);

      emittedBytes = bytes.length;
      emittedStatus = "observed";
      emittedSha256 = sha256Upper(bytes);
      emittedText = bytes.toString("utf8");
      const relativeToPackage = relative(hostingPackage.root, emittedPath);

      if (
        relativeToPackage === ".." ||
        relativeToPackage.startsWith(".." + sep) ||
        isAbsolute(relativeToPackage)
      )
        complete = false;
    } catch (cause) {
      complete = false;
      emittedStatus = hasErrorCode(cause, "ENOENT") ? "missing" : "error";
      observerErrors.push(observerErrorRow("host-parse-path", "read-emitted-host-file", cause));
    }

    const relativeEdges = [];
    const bareImports = [];
    const controlFacts = [];

    if (pin.role === "public-api") {
      relativeEdges.push({
        kind: "static",
        specifier: "./targeted-host.js",
        present: edgePresent("./targeted-host.js", "static", emittedText),
      });
      controlFacts.push({
        fact: "public index re-exports createTargetedHost",
        present: emittedText.includes('export { createTargetedHost } from "./targeted-host.js";'),
      });
    } else if (pin.role === "targeted-host") {
      relativeEdges.push({
        kind: "dynamic",
        specifier: "./native-target-host.js",
        present: edgePresent("./native-target-host.js", "dynamic", emittedText),
      });
      controlFacts.push({
        fact: "Node production branch calls createNativeTargetedHost",
        present:
          emittedText.includes("createNativeTargetedHost(") &&
          emittedText.includes("./native-target-host.js"),
      });
    } else if (pin.role === "native-target-host") {
      relativeEdges.push({
        kind: "static",
        specifier: "./application-host.js",
        present: edgePresent("./application-host.js", "static", emittedText),
      });
      relativeEdges.push({
        kind: "dynamic",
        specifier: "./native-module-closure.js",
        present: edgePresent("./native-module-closure.js", "dynamic", emittedText),
      });
      controlFacts.push({
        fact: "server resource executor awaits loadNativeEntry",
        present: emittedText.includes("loaded = await loadNativeEntry("),
      });
      controlFacts.push({
        fact: "admit callback invokes validateNativeModuleClosure before staged entry import",
        present: emittedText.includes("validateNativeModuleClosure(input.entry.path"),
      });
    } else if (pin.role === "application-host") {
      controlFacts.push({
        fact: "createServerHost awaits executor over verifiedServerFiles",
        present:
          emittedText.includes("const entry = await executor({") &&
          emittedText.includes("verifiedServerFiles,"),
      });
    } else if (pin.role === "native-module-closure") {
      bareImports.push({
        specifier: "oxc-parser",
        present:
          emittedText.includes('from "oxc-parser"') || emittedText.includes("from 'oxc-parser'"),
      });
      controlFacts.push({
        fact: "nativeModuleSpecifiers delegates to inspectNativeModule",
        present: emittedText.includes("return inspectNativeModule(filename, source).specifiers;"),
      });
      controlFacts.push({
        fact: "inspectNativeModule calls parseSync",
        present: emittedText.includes("parseSync(filename, source, {"),
      });
    }

    if (
      !relativeEdges.every((edge) => edge.present) ||
      !bareImports.every((edge) => edge.present) ||
      !controlFacts.every((fact) => fact.present)
    )
      complete = false;

    if (pin.role === "public-api" && emittedPath !== publicRootEntry) complete = false;
    if (emittedStatus !== "observed") complete = false;
    steps.push({
      role: pin.role,
      sourceReference,
      emittedPath,
      emittedBytes,
      emittedSha256,
      emittedStatus,
      relation: pin.relation,
      relativeEdges,
      bareImports,
      controlFacts,
    });
  }

  return {
    classification: "derived-from-emitted-source",
    status: complete ? "complete" : "incomplete",
    sourceVerification: "parent-source-root-required",
    steps,
  };
}

/** @param {{ readonly caseId: string; readonly mode: string; readonly hostingPackage: InstalledManifest; readonly expressPackage: InstalledManifest; readonly publicEntries: readonly { readonly specifier: string; readonly resolvedPath: string; readonly importPath?: string }[]; readonly expressEntry: string; readonly resourceKind: string }} input */
async function observeHostParser(input) {
  const observerErrors = [];
  const hostParsePath = await collectHostParsePath(
    input.hostingPackage,
    input.publicEntries[0].resolvedPath,
    observerErrors,
  );
  const closureStep = hostParsePath.steps.find((step) => step.role === "native-module-closure");
  const parserIssuerPath = closureStep
    ? closureStep.emittedPath
    : join(input.hostingPackage.root, "dist/native-module-closure.js");
  const hostingImportPath =
    input.publicEntries[0].importPath ?? input.publicEntries[0].resolvedPath;
  const parserIssuerAliasPath = resolve(
    dirname(hostingImportPath),
    relative(dirname(input.publicEntries[0].resolvedPath), parserIssuerPath),
  );
  const conditions = runtimeConditions();
  const parserCandidates = await findPackageCandidates(
    parserIssuerPath,
    "oxc-parser",
    observerErrors,
    "parser-selection",
  );
  const parserRows = [];
  /** @type {{ readonly candidate: PackageSearchCandidate; readonly entry: Awaited<ReturnType<typeof packageEntry>> } | null} */
  let selectedParser = null;
  let parserStatus = "unresolved";

  for (let index = 0; index < parserCandidates.length; index++) {
    const candidate = parserCandidates[index];
    let entry = {
      status: "unresolved",
      entryPath: null,
      source: "unknown",
      reason: candidate.error ?? "package metadata unavailable",
    };

    if (candidate.installed) entry = await packageEntry(candidate.installed);
    const isNearest = index === 0;
    const disposition =
      isNearest && entry.status === "unique" ? "selected" : isNearest ? "unusable" : "shadowed";

    parserRows.push({
      searchRank: candidate.searchRank,
      searchPath: candidate.searchPath,
      packageRootPath: candidate.packageRootPath,
      entryPath: entry.entryPath,
      package: candidate.installed ? packageIdentity(candidate.installed) : null,
      disposition,
      reason: entry.reason,
      entrySource: entry.source,
    });

    if (isNearest && entry.status === "unique" && candidate.installed) {
      selectedParser = { candidate, entry };
      parserStatus = "unique";
    } else if (isNearest) {
      parserStatus = "unresolved";
    }
  }

  const parserSelection = {
    classification: "derived-from-sealed-graph",
    status: parserStatus,
    issuerPath: parserIssuerPath,
    issuerAliasPath: parserIssuerAliasPath,
    candidates: parserRows,
    entryPath: selectedParser ? selectedParser.entry.entryPath : null,
    conditions,
  };

  const processConfigVariables = process.config?.variables ?? {};
  const nativePackageNames = expectedNativeBindingPackages(
    process.platform,
    process.arch,
    processConfigVariables.shlib_suffix,
    processConfigVariables.node_target_type,
  );
  const bindingPackageNames = [...nativePackageNames, "@oxc-parser/binding-wasm32-wasi"];
  /** @type {Record<string, unknown>} */
  let bindingsLoaderSelection = {
    classification: "derived-from-sealed-graph",
    status: "unresolved",
    issuerPath: parserSelection.entryPath,
    entryPath: null,
    package: null,
    candidates: [],
    nativePackageCandidates: [],
    loaderFiles: [],
    branchMarkers: {},
    conditions,
  };
  let selectedLoaderPath = null;
  /** @type {ReturnType<typeof packageIdentity> | null} */
  let parserPackageIdentity = null;
  /** @type {string | null} */
  let parserVersion = null;
  let loaderSource = "";
  /** @type {NativePackageMainCandidate[]} */
  const nativePackageMainPaths = [];
  /** @type {string[]} */
  const wasiPackageRoots = [];
  /** @type {string | null} */
  let localWasiPath = null;
  /** @type {LocalNativeFilesObservation | null} */
  let localNativeFilesObservation = null;
  /** @type {string[]} */
  let eligibleLocalNativeNames = [];

  if (selectedParser) {
    const parserInstalled = selectedParser.candidate.installed;

    parserPackageIdentity = packageIdentity(parserInstalled);
    parserVersion =
      typeof parserInstalled.manifest.version === "string"
        ? parserInstalled.manifest.version
        : null;

    if (typeof selectedParser.entry.entryPath !== "string")
      throw new TypeError("Selected OXC package main has no canonical entry path");

    const parserEntryPath = selectedParser.entry.entryPath;
    let parserEntryText = "";
    let parserEntryBytes = null;
    let parserEntrySha256 = null;

    try {
      const parserEntryBuffer = await readFile(parserEntryPath);

      parserEntryBytes = parserEntryBuffer.length;
      parserEntrySha256 = sha256Upper(parserEntryBuffer);
      parserEntryText = parserEntryBuffer.toString("utf8");
    } catch (cause) {
      observerErrors.push(
        observerErrorRow("bindings-loader-selection", "read-parser-entry", cause),
      );
    }

    const exactBindingImport =
      parserEntryText.includes('from "./bindings.js"') ||
      parserEntryText.includes("from './bindings.js'");
    const loaderCandidate = join(dirname(parserEntryPath), "bindings.js");
    let loaderPath = null;
    let loaderBytes = null;
    let loaderSha256 = null;

    try {
      loaderPath = await realpath(loaderCandidate);
      const loaderBytesRaw = await readFile(loaderPath);

      loaderBytes = loaderBytesRaw.length;
      loaderSha256 = sha256Upper(loaderBytesRaw);
      loaderSource = loaderBytesRaw.toString("utf8");
      selectedLoaderPath = loaderPath;
    } catch (cause) {
      observerErrors.push(
        observerErrorRow("bindings-loader-selection", "read-adjacent-bindings-loader", cause),
      );
    }

    const loaderUsable =
      exactBindingImport && typeof loaderPath === "string" && loaderSource.length > 0;
    const branchMarkers = {
      nativeOverride: loaderSource.includes("NAPI_RS_NATIVE_LIBRARY_PATH"),
      forceWasi: loaderSource.includes("NAPI_RS_FORCE_WASI"),
      wasiFlavor: loaderSource.includes("NAPI_RS_WASI_FLAVOR"),
      versionCheck: loaderSource.includes("NAPI_RS_ENFORCE_VERSION_CHECK"),
      versionCheckUsesParserVersion:
        typeof parserVersion === "string" &&
        loaderSource.includes("bindingPackageVersion !== '" + parserVersion + "'"),
      wasiBinding: loaderSource.includes("@oxc-parser/binding-wasm32-wasi"),
      webcontainerFallback:
        loaderSource.includes("webcontainer-fallback.cjs") && loaderSource.includes("webcontainer"),
      parseSyncBinding: parserEntryText.includes("parseSyncBinding"),
    };
    /** @type {Array<Record<string, unknown>>} */
    const nativePackageCandidates = [];

    for (const packageName of bindingPackageNames) {
      const candidates = await findPackageCandidates(
        selectedLoaderPath ?? parserEntryPath,
        packageName,
        observerErrors,
        "bindings-loader-selection",
      );
      /** @type {Array<Record<string, unknown>>} */
      const candidateRows = [];

      for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        const nearest = index === 0;
        let entryPath = null;
        const manifestMain = candidate.installed ? candidate.installed.manifest.main : null;
        let reason = candidate.error;

        if (candidate.installed) {
          if (candidate.installed.manifest.exports !== undefined)
            reason = "binding package exports are not covered by exact manifest-main selection";
          else if (typeof manifestMain !== "string")
            reason = "nearest binding package has no string manifest main";
          else {
            const mainCandidate = resolve(candidate.installed.root, manifestMain);
            const mainRelative = relative(candidate.installed.root, mainCandidate);

            if (
              mainRelative === ".." ||
              mainRelative.startsWith(".." + sep) ||
              isAbsolute(mainRelative)
            )
              reason = "binding package main escapes its package root";
            else {
              try {
                const canonicalMain = await realpath(mainCandidate);
                const canonicalRelative = relative(candidate.installed.root, canonicalMain);

                if (
                  canonicalRelative === ".." ||
                  canonicalRelative.startsWith(".." + sep) ||
                  isAbsolute(canonicalRelative)
                )
                  reason = "canonical binding package main escapes its package root";
                else if (!(await stat(canonicalMain)).isFile())
                  reason = "binding package main is not a file";
                else {
                  entryPath = canonicalMain;
                  reason = null;
                }
              } catch (cause) {
                reason = cause instanceof Error ? cause.message : String(cause);

                if (!hasErrorCode(cause, "ENOENT") && !hasErrorCode(cause, "ENOTDIR"))
                  observerErrors.push(
                    observerErrorRow(
                      "bindings-loader-selection",
                      "read-binding-package-main",
                      cause,
                    ),
                  );
              }
            }
          }
        }

        const disposition = nearest ? (entryPath ? "selected" : "unusable") : "shadowed";

        if (
          nearest &&
          candidate.packageRootPath &&
          packageName === "@oxc-parser/binding-wasm32-wasi"
        )
          wasiPackageRoots.push(candidate.packageRootPath, candidate.searchPath);

        if (
          nearest &&
          entryPath &&
          candidate.installed &&
          packageName !== "@oxc-parser/binding-wasm32-wasi"
        )
          nativePackageMainPaths.push({
            kind: "optional-package-main",
            packageName,
            path: entryPath,
            packageRootPath: candidate.installed.root,
            package: packageIdentity(candidate.installed),
            searchRank: candidate.searchRank,
            manifestMain,
          });

        candidateRows.push({
          searchRank: candidate.searchRank,
          searchPath: candidate.searchPath,
          packageRootPath: candidate.packageRootPath,
          manifestMain,
          entryPath,
          package: candidate.installed ? packageIdentity(candidate.installed) : null,
          disposition,
          reason,
        });
      }

      nativePackageCandidates.push({
        packageName,
        nearestDisposition: candidateRows[0]?.disposition ?? "absent",
        candidates: candidateRows,
      });
    }

    eligibleLocalNativeNames = expectedLocalNativeFileNames(nativePackageNames, loaderSource);
    const localWasiFileApplicable = loaderSource.includes("parser.wasi.cjs");
    const loaderDirectory = dirname(selectedLoaderPath ?? parserEntryPath);

    localNativeFilesObservation = await directNativeFiles(
      loaderDirectory,
      eligibleLocalNativeNames,
      localWasiFileApplicable,
      observerErrors,
    );
    localWasiPath = localWasiFileApplicable ? join(loaderDirectory, "parser.wasi.cjs") : null;
    const localNativePaths = localNativeFilesObservation.entries
      .filter((entry) => entry.kind === "native-addon" && entry.status === "observed")
      .map((entry) => ({
        kind: "loader-relative-local",
        candidateName: entry.name,
        path: entry.canonicalPath,
        packageRootPath: parserInstalled.root,
        package: parserPackageIdentity,
      }));
    const nativeSelectionCandidates = [...nativePackageMainPaths, ...localNativePaths];

    const parserEntryPin = hostParserOxcLoaderPins[0];
    const parserEntryMatchesReviewedSource =
      parserEntryBytes === parserEntryPin.bytes && parserEntrySha256 === parserEntryPin.sha256;
    const parserEntryRecord = {
      role: "parser-entry",
      path: parserEntryPath,
      bytes: parserEntryBytes,
      sha256: parserEntrySha256,
      status: parserEntryBytes === null ? "error" : "observed",
      sourceReference: {
        relativePath: parserEntryPin.relativePath,
        expectedBytes: parserEntryPin.bytes,
        expectedSha256: parserEntryPin.sha256,
        classification: "reviewed-source-reference",
      },
      matchesReviewedSource: parserEntryMatchesReviewedSource,
    };
    const loaderPin = hostParserOxcLoaderPins[1];
    const loaderMatchesReviewedSource =
      loaderBytes === loaderPin.bytes && loaderSha256 === loaderPin.sha256;
    const loaderRecord = {
      role: "bindings-loader",
      path: loaderPath,
      bytes: loaderBytes,
      sha256: loaderSha256,
      status: loaderPath ? "observed" : "error",
      sourceReference: {
        relativePath: loaderPin.relativePath,
        expectedBytes: loaderPin.bytes,
        expectedSha256: loaderPin.sha256,
        classification: "reviewed-source-reference",
      },
      matchesReviewedSource: loaderMatchesReviewedSource,
    };

    bindingsLoaderSelection = {
      classification: "derived-from-sealed-graph",
      status:
        loaderUsable &&
        parserEntryMatchesReviewedSource &&
        loaderMatchesReviewedSource &&
        Object.values(branchMarkers).every(Boolean)
          ? "unique"
          : "unresolved",
      issuerPath: parserEntryPath,
      entryPath: loaderPath,
      package: parserPackageIdentity,
      candidates: [
        {
          searchRank: 0,
          searchPath: "./bindings.js",
          packageRootPath: parserInstalled.root,
          entryPath: loaderPath,
          package: parserPackageIdentity,
          disposition: loaderUsable ? "selected" : "unusable",
          reason: loaderUsable
            ? null
            : "parser entry does not establish the adjacent bindings.js loader",
        },
      ],
      nativePackageCandidates,
      nativePackageMainPaths,
      wasiPackageRoots,
      loaderFiles: [parserEntryRecord, loaderRecord],
      localNativeFiles: localNativeFilesObservation,
      eligibleLocalNativeNames,
      nativeSelectionCandidates,
      localWasiPath,
      branchMarkers,
      conditions,
    };
  }

  const runtimeIsBun = typeof process.versions.bun === "string";
  const loaderInputs = {
    NAPI_RS_FORCE_WASI: process.env.NAPI_RS_FORCE_WASI ?? null,
    NAPI_RS_WASI_FLAVOR: process.env.NAPI_RS_WASI_FLAVOR ?? null,
    NAPI_RS_ENFORCE_VERSION_CHECK: process.env.NAPI_RS_ENFORCE_VERSION_CHECK ?? null,
    NAPI_RS_NATIVE_LIBRARY_PATH: process.env.NAPI_RS_NATIVE_LIBRARY_PATH ? "present" : "absent",
    NODE_OPTIONS: process.env.NODE_OPTIONS ? "present" : "absent",
    NODE_PATH: process.env.NODE_PATH ? "present" : "absent",
    BUN_OPTIONS: process.env.BUN_OPTIONS ? "present" : "absent",
  };
  const cacheObservation = await collectNativeAddonCache(
    observerErrors,
    wasiPackageRoots,
    localWasiPath,
  );
  const localNativeEntries =
    localNativeFilesObservation && Array.isArray(localNativeFilesObservation.entries)
      ? localNativeFilesObservation.entries
      : [];
  const nativeSelectionCandidates =
    bindingsLoaderSelection.status === "unresolved"
      ? []
      : [
          ...nativePackageMainPaths,
          ...localNativeEntries
            .filter(
              (candidate) => candidate.kind === "native-addon" && candidate.status === "observed",
            )
            .map((candidate) => ({
              kind: "loader-relative-local",
              candidateName: candidate.name,
              path: candidate.canonicalPath,
              packageRootPath: parserPackageIdentity ? parserPackageIdentity.rootPath : null,
              package: parserPackageIdentity,
            })),
        ];
  const nativeRows = cacheObservation.entries.filter((entry) => {
    if (!entry.loaded || !entry.canonicalFilePath || !entry.package) return false;
    return nativeSelectionCandidates.some(
      (candidate) =>
        candidate.path === entry.canonicalFilePath &&
        candidate.packageRootPath === entry.package.rootPath &&
        candidate.package.manifestSha256 === entry.package.manifestSha256,
    );
  });
  const selectedNative = nativeRows.length === 1 ? (nativeRows[0] ?? null) : null;
  const selectedNativeCandidate = selectedNative
    ? (nativeSelectionCandidates.find(
        (candidate) => candidate.path === selectedNative.canonicalFilePath,
      ) ?? null)
    : null;
  const bindingVersion =
    selectedNative && selectedNative.package ? selectedNative.package.manifestVersion : null;
  const versionCheck =
    typeof parserVersion === "string" && typeof bindingVersion === "string"
      ? parserVersion === bindingVersion
        ? "match"
        : "mismatch"
      : "unknown";
  const enforceVersion = Boolean(
    loaderInputs.NAPI_RS_ENFORCE_VERSION_CHECK &&
    loaderInputs.NAPI_RS_ENFORCE_VERSION_CHECK !== "0",
  );
  const forceWasi =
    loaderInputs.NAPI_RS_FORCE_WASI === "true" ||
    loaderInputs.NAPI_RS_FORCE_WASI === "error" ||
    Boolean(loaderInputs.NAPI_RS_WASI_FLAVOR);
  const wasiLoaded = cacheObservation.wasiBindingCacheKeys.length > 0;
  const nativeOverridePresent = loaderInputs.NAPI_RS_NATIVE_LIBRARY_PATH === "present";
  const platformBranchStatus =
    nativePackageNames.length === 1
      ? "single-platform-variant"
      : nativePackageNames.length > 1
        ? "multiple-platform-variants-unobserved"
        : "unresolved-platform-variant";
  const localNativeInventoryComplete = Boolean(
    localNativeFilesObservation && localNativeFilesObservation.enumerationComplete === true,
  );
  let fallbackDisposition = "unknown";

  if (bindingsLoaderSelection.status === "unique" && !nativeOverridePresent) {
    if (forceWasi || wasiLoaded) fallbackDisposition = "possible";
    else if (
      selectedNative &&
      versionCheck === "match" &&
      platformBranchStatus === "single-platform-variant" &&
      localNativeInventoryComplete
    )
      fallbackDisposition = "excluded";
    else if (selectedNative && versionCheck === "mismatch" && enforceVersion)
      fallbackDisposition = "possible";
    else if (
      selectedNative &&
      versionCheck === "mismatch" &&
      !enforceVersion &&
      platformBranchStatus === "single-platform-variant" &&
      localNativeInventoryComplete
    )
      fallbackDisposition = "excluded";
    else fallbackDisposition = "possible";
  }

  const nativeBindingStatus =
    bindingsLoaderSelection.status === "unique" &&
    selectedNative &&
    selectedNativeCandidate &&
    fallbackDisposition === "excluded" &&
    cacheObservation.enumerationComplete &&
    localNativeInventoryComplete
      ? "unique"
      : fallbackDisposition === "possible" && (nativeRows.length > 0 || wasiLoaded)
        ? "ambiguous"
        : "unproved";
  const nativePremises = [];

  if (input.resourceKind === "server")
    nativePremises.push("actual createTargetedHost fulfilled with a server resource");

  if (hostParsePath.status === "complete")
    nativePremises.push("observed installed emitted Host chain includes parseSync call/path facts");

  if (parserSelection.status === "unique")
    nativePremises.push("nearest parser issuer candidate selected by package search precedence");

  if (bindingsLoaderSelection.status === "unique")
    nativePremises.push("installed index.js and bindings.js match reviewed source pins");

  if (selectedNativeCandidate)
    nativePremises.push(
      "same-child cache file equals an exact loader-relative local file or nearest package manifest main",
    );

  if (!nativeOverridePresent) nativePremises.push("NAPI_RS_NATIVE_LIBRARY_PATH is absent");

  if (!forceWasi)
    nativePremises.push("NAPI_RS_FORCE_WASI and NAPI_RS_WASI_FLAVOR do not request WASI");

  if (versionCheck === "match")
    nativePremises.push("parser and selected native package versions match");

  const nativeBindingUse = {
    classification: "derived-from-loader-branch-and-sealed-graph",
    status: nativeBindingStatus,
    cacheRecordKey: selectedNative ? selectedNative.cacheKey : null,
    canonicalNativePath: selectedNative ? selectedNative.canonicalFilePath : null,
    package: selectedNative ? selectedNative.package : null,
    selectionBasis: selectedNativeCandidate,
    platformBranchStatus,
    localNativeInventoryComplete,
    parserVersion,
    bindingVersion,
    versionCheck,
    fallbackDisposition,
    premises: nativePremises,
  };

  if (loaderInputs.NODE_OPTIONS === "present" || loaderInputs.BUN_OPTIONS === "present") {
    parserSelection.status = "unresolved";
    parserSelection.conditions.status = "partial";
    bindingsLoaderSelection.status = "unresolved";
    nativeBindingUse.status = "unproved";
    nativeBindingUse.fallbackDisposition = "unknown";
    nativeBindingUse.premises.push(
      "runtime option environment may alter conditions or loaded graph",
    );
  } else if (loaderInputs.NODE_PATH === "present") {
    bindingsLoaderSelection.status = "unresolved";
    nativeBindingUse.status = "unproved";
    nativeBindingUse.fallbackDisposition = "unknown";
    nativeBindingUse.premises.push("NODE_PATH may alter CommonJS binding package resolution");
  }

  const anchors = [
    { role: "fixture", path: fileURLToPath(import.meta.url), classification: "observed" },
    {
      role: "hosting-public-root-entry",
      path: input.publicEntries[0].resolvedPath,
      classification: "observed",
    },
    {
      role: "hosting-public-root-import-path",
      path: input.publicEntries[0].importPath ?? input.publicEntries[0].resolvedPath,
      classification: "observed",
    },
    {
      role: "hosting-express-node-entry",
      path: input.publicEntries[1].resolvedPath,
      classification: "observed",
    },
    {
      role: "hosting-express-node-import-path",
      path: input.publicEntries[1].importPath ?? input.publicEntries[1].resolvedPath,
      classification: "observed",
    },
    {
      role: "hosting-node-entry",
      path: input.publicEntries[2].resolvedPath,
      classification: "observed",
    },
    {
      role: "hosting-node-import-path",
      path: input.publicEntries[2].importPath ?? input.publicEntries[2].resolvedPath,
      classification: "observed",
    },
    { role: "express-entry", path: input.expressEntry, classification: "observed" },
    { role: "parser-issuer", path: parserIssuerPath, classification: "derived" },
    { role: "parser-issuer-import-alias", path: parserIssuerAliasPath, classification: "derived" },
    ...(selectedLoaderPath
      ? [{ role: "bindings-loader", path: selectedLoaderPath, classification: "derived" }]
      : []),
  ];
  const resolverConfiguration = await collectResolverConfiguration(anchors, observerErrors);
  let bunAliasMayMatch = runtimeIsBun && parserIssuerAliasPath !== parserIssuerPath;

  if (
    !runtimeIsBun &&
    process.execArgv.some(
      (argument) => argument === "--preserve-symlinks" || argument === "--preserve-symlinks-main",
    ) &&
    parserIssuerAliasPath !== parserIssuerPath
  )
    bunAliasMayMatch = true;

  if (runtimeIsBun) {
    for (const directory of resolverConfiguration.directories) {
      for (const config of directory.present) {
        if (config.kind !== "tsconfig.json" && config.kind !== "jsconfig.json") continue;

        if (
          pathAliasMayMatch(config.relevantFields, "oxc-parser") ||
          configBaseUrlMayAffectBareResolution(config.relevantFields)
        )
          bunAliasMayMatch = true;

        if (config.parseStatus !== "parsed-json") bunAliasMayMatch = true;

        for (const extended of config.extendsChain.entries) {
          if (
            pathAliasMayMatch(extended.relevantFields, "oxc-parser") ||
            configBaseUrlMayAffectBareResolution(extended.relevantFields) ||
            extended.parseStatus !== "parsed-json"
          )
            bunAliasMayMatch = true;
        }
      }
    }

    const selectedConfig = resolverConfiguration.selectedBunConfig;

    if (selectedConfig.status === "explicit-unique") {
      if (selectedConfig.neutralEffect !== "selected-neutral") bunAliasMayMatch = true;
    } else if (selectedConfig.status !== "no-explicit-config") bunAliasMayMatch = true;
    else if (
      resolverConfiguration.directories.some((directory) =>
        directory.present.some((config) => config.kind === "bunfig.toml"),
      )
    )
      bunAliasMayMatch = true;
  }

  if (bunAliasMayMatch) {
    parserSelection.status = "unresolved";
    parserSelection.conditions.status = "partial";
    bindingsLoaderSelection.status = "unresolved";
    nativeBindingUse.status = "unproved";
    nativeBindingUse.fallbackDisposition = "unknown";
    nativeBindingUse.premises.push("Bun resolver configuration could alter the bare parser import");
  }

  return {
    schema: "hesperia-host-parser-passive-observation-v1",
    caseId: input.caseId,
    mode: input.mode,
    observed: {
      child: {
        caseId: input.caseId,
        mode: input.mode,
        pid: process.pid,
        cwd: process.cwd(),
        executablePath: await realpath(process.execPath).catch((cause) => {
          observerErrors.push(observerErrorRow("child-identity", "canonicalize-executable", cause));
          return process.execPath;
        }),
        processVersion: process.version,
        processVersions: {
          bun: process.versions.bun ?? null,
          node: process.versions.node ?? null,
          napi: process.versions.napi ?? null,
          modules: process.versions.modules ?? null,
          webcontainer: process.versions["webcontainer"] ? "present" : "absent",
        },
        platform: process.platform,
        architecture: process.arch,
        execArgv: process.execArgv,
        processConfig: {
          variables: {
            shlib_suffix: configScalar(processConfigVariables.shlib_suffix),
            node_target_type: configScalar(processConfigVariables.node_target_type),
          },
        },
        loaderInputs,
      },
      hostBoundary: {
        operation: "createTargetedHost",
        outcome: "fulfilled",
        resourceKind: input.resourceKind,
      },
      publicImports: {
        hosting: { package: packageIdentity(input.hostingPackage), entries: input.publicEntries },
        express: {
          package: packageIdentity(input.expressPackage),
          resolvedPath: input.expressEntry,
        },
      },
      emittedHostFiles: hostParsePath.steps.map((step) => ({
        role: step.role,
        path: step.emittedPath,
        bytes: step.emittedBytes,
        sha256: step.emittedSha256,
        status: step.emittedStatus,
      })),
      nativeAddonCache: cacheObservation,
      resolverConfiguration,
      wasiBindingCacheKeys: cacheObservation.wasiBindingCacheKeys,
    },
    derived: {
      hostParsePath,
      parserSelection,
      bindingsLoaderSelection,
      nativeBindingUse,
    },
    observerErrors,
  };
}

/** @typedef {import("node:http").Server} NodeServer */
/** @typedef {import("express").Request} ExpressRequest */
/** @typedef {import("express").Response} ExpressResponse */
/** @typedef {{ readonly method: string; readonly path: string; readonly contentLength: string | null; readonly complete: boolean; readonly readableEnded: boolean; readonly readableLength: number; readonly readableHighWaterMark: number; readonly readZeroReturnedNull: boolean }} UnreadPostRouteSnapshot */
/** @typedef {{ readonly complete: boolean; readonly readableEnded: boolean; readonly readableLength: number; readonly aborted: boolean }} UnreadPostEofSnapshot */
/** @typedef {{ readonly incomingEndObserved: boolean; readonly incomingClosed: boolean; readonly incomingSocketClosed: boolean; readonly serverClosed: boolean }} UnreadPostCloseSnapshot */

/** @returns {{ readonly promise: Promise<void>; readonly resolve: () => void }} */
function deferred() {
  /** @type {() => void} */
  let resolvePromise = () => undefined;
  /** @type {Promise<void>} */
  const promise = new Promise((resolvePromiseValue) => {
    resolvePromise = () => resolvePromiseValue();
  });

  return { promise, resolve: resolvePromise };
}

/** @param {unknown} cause @param {Set<unknown>} seen @returns {string[]} */
function collectErrorMessages(cause, seen = new Set()) {
  if (cause instanceof Error) {
    if (seen.has(cause)) return [];

    seen.add(cause);
    const messages = [cause.message];

    if (cause instanceof AggregateError)
      for (const nested of cause.errors) messages.push(...collectErrorMessages(nested, seen));

    if ("cause" in cause && cause.cause !== undefined)
      messages.push(...collectErrorMessages(cause.cause, seen));

    return messages;
  }

  return [String(cause)];
}

/** @param {unknown} cause */
function serializeError(cause) {
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      messages: collectErrorMessages(cause),
      tree: serializeFailureTree(cause),
    };
  }

  return {
    name: typeof cause,
    message: String(cause),
    messages: collectErrorMessages(cause),
    tree: serializeFailureTree(cause),
  };
}

/**
 * @param {"backend-post" | "backend-error" | "hosting-supplier-error"} probe
 * @param {Response} response
 */
async function readFixtureJson(probe, response) {
  try {
    return await response.json();
  } catch (cause) {
    try {
      process.stderr.write(
        JSON.stringify({
          responseJsonFailure: {
            probe,
            status: response.status,
            contentType: response.headers.get("content-type")?.slice(0, 160) ?? null,
            redirected: response.redirected,
          },
        }) + "\n",
      );
    } catch {
      // Keep the original body decoding failure if the observation cannot be emitted.
    }

    throw cause;
  }
}

/** @template Value @param {Promise<Value>} promise */
async function settle(promise) {
  try {
    await promise;

    return { status: "fulfilled" };
  } catch (cause) {
    return { status: "rejected", error: serializeError(cause) };
  }
}

/** @template Value @param {Promise<Value>} promise @param {number} timeoutMs @param {string} label @returns {Promise<Value>} */
async function waitWithin(promise, timeoutMs, label) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  try {
    /** @type {Promise<never>} */
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} did not settle within ${timeoutMs} ms`)),
        timeoutMs,
      );
    });

    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** @param {string} specifier @param {string} expectedName @returns {Promise<InstalledManifest>} */
async function readInstalledManifest(specifier, expectedName) {
  const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));
  let directory = dirname(entry);

  while (true) {
    try {
      const manifestPath = await realpath(join(directory, "package.json"));
      const bytes = await readFile(manifestPath);
      const manifestValue = JSON.parse(bytes.toString("utf8"));

      if (!isJsonObject(manifestValue))
        throw new TypeError("Installed package manifest is not a JSON object");
      /** @type {PackageManifest} */

      const manifest = manifestValue;

      if (manifest.name === expectedName)
        return {
          root: directory,
          manifest,
          manifestPath,
          manifestBytes: bytes.length,
          manifestSha256: sha256Upper(bytes),
        };
    } catch (cause) {
      if (!hasErrorCode(cause, "ENOENT")) throw cause;
    }

    const parent = dirname(directory);

    if (parent === directory) break;

    directory = parent;
  }

  throw new TypeError("Could not find the installed " + expectedName + " package manifest");
}

/** @param {string} origin @param {string} pathname */
function urlFor(origin, pathname) {
  if (!pathname.startsWith("/")) throw new TypeError("Request paths must begin with /");

  return new URL(pathname, origin);
}

/** @param {string} source */
function createChunkedJsonBody(source) {
  const split = Math.max(1, Math.floor(source.length / 2));
  const chunks = [source.slice(0, split), source.slice(split)];
  let nextChunk = 0;
  const encoder = new TextEncoder();

  return new ReadableStream({
    pull(controller) {
      if (nextChunk === chunks.length) {
        controller.close();
        return;
      }

      controller.enqueue(encoder.encode(chunks[nextChunk]));
      nextChunk++;
    },
  });
}

/** @param {string} origin @param {string} pathname */
function nodeRequestAfterClose(origin, pathname) {
  return new Promise((resolveOutcome) => {
    /** @type {import("node:http").ClientRequest | undefined} */
    let request;

    try {
      request = http.get(urlFor(origin, pathname), { agent: false }, (response) => {
        response.resume();
        response.once("end", () => resolveOutcome("accepted"));
      });
    } catch {
      resolveOutcome("refused");
      return;
    }

    request.once("error", () => resolveOutcome("refused"));
  });
}

/** @param {NodeServer} server */
function closeServerWithCallback(server) {
  return new Promise((resolvePromise, rejectPromise) => {
    try {
      server.close((cause) => {
        if (cause) rejectPromise(cause);
        else resolvePromise();
      });
    } catch (cause) {
      rejectPromise(cause);
    }
  });
}

/**
 * @typedef {object} IncompleteUploadRecord
 * @property {string} method
 * @property {string} path
 * @property {string | null} contentLength
 * @property {boolean} completeAtAdmission
 * @property {boolean} aborted
 * @property {boolean} closed
 * @property {boolean | null} completeAtClose
 * @property {unknown[]} errors
 */

/**
 * @typedef {{ readonly status: "fulfilled" } | {
 *   readonly status: "rejected";
 *   readonly cause: unknown;
 *   readonly error: ReturnType<typeof serializeError>;
 * }} NativeCloseOutcome
 */

/**
 * @typedef {object} IncompleteUploadResult
 * @property {string} method
 * @property {string} path
 * @property {string | null} contentLength
 * @property {number} clientBytesSubmitted
 * @property {boolean} completeAtAdmission
 * @property {boolean} clientDestroyedAfterAdmission
 * @property {boolean} aborted
 * @property {boolean} incomingClosed
 * @property {boolean | null} completeAtClose
 * @property {boolean} clientClosed
 * @property {boolean} clientSocketClosed
 * @property {boolean} clientSocketCloseHadError
 * @property {boolean} closeSettledBeforeIncomingClose
 * @property {boolean} closeSettledBeforeIncomingSocketClose
 * @property {boolean} closeSettledBeforeServerClose
 * @property {number | null} responseStatus
 * @property {"fulfilled" | "rejected"} closeStatus
 * @property {boolean} closeCauseRetained
 * @property {string[]} closeMessages
 * @property {unknown[]} clientErrors
 * @property {unknown[]} incomingErrors
 * @property {boolean} incomingSocketClosed
 * @property {boolean} incomingSocketCloseHadError
 * @property {unknown[]} incomingSocketErrors
 * @property {boolean} serverClosed
 */

/** @template Value @param {Promise<Value>} promise @returns {Promise<NativeCloseOutcome>} */
function observeNativeClose(promise) {
  return promise.then(
    () => ({ status: "fulfilled" }),
    (cause) => ({ status: "rejected", cause, error: serializeError(cause) }),
  );
}

/** @template Value @param {Promise<Value>} promise */
function observeOutcome(promise) {
  return promise.then(
    (value) => ({ status: "fulfilled", value }),
    (cause) => ({ status: "rejected", cause }),
  );
}

/** @param {unknown} cause @param {Set<Error>} ancestors */
function serializeFailureTree(cause, ancestors = new Set()) {
  if (!(cause instanceof Error)) return { name: typeof cause, message: String(cause) };

  if (ancestors.has(cause)) return { name: cause.name, message: cause.message, circular: true };

  const nextAncestors = new Set(ancestors);

  nextAncestors.add(cause);

  const result = { name: cause.name, message: cause.message };

  if (cause instanceof AggregateError)
    Object.assign(result, {
      errors: Array.from(cause.errors, (nested) => serializeFailureTree(nested, nextAncestors)),
    });

  if ("cause" in cause && cause.cause !== undefined)
    Object.assign(result, { cause: serializeFailureTree(cause.cause, nextAncestors) });

  return result;
}

/**
 * @param {unknown} cause
 * @param {Set<Error>} ancestors
 * @returns {{ original: unknown, name: string, message: string, circular?: true }[]}
 */
function collectFailureNodes(cause, ancestors = new Set()) {
  if (!(cause instanceof Error))
    return [{ original: cause, name: typeof cause, message: String(cause) }];

  if (ancestors.has(cause))
    return [{ original: cause, name: cause.name, message: cause.message, circular: true }];

  const nextAncestors = new Set(ancestors);

  nextAncestors.add(cause);

  if (cause instanceof AggregateError) {
    const nested = Array.from(cause.errors);

    if ("cause" in cause && cause.cause !== undefined) nested.push(cause.cause);

    return nested.length > 0
      ? nested.flatMap((value) => collectFailureNodes(value, nextAncestors))
      : [{ original: cause, name: cause.name, message: cause.message }];
  }

  return [
    { original: cause, name: cause.name, message: cause.message },
    ...("cause" in cause && cause.cause !== undefined
      ? collectFailureNodes(cause.cause, nextAncestors)
      : []),
  ];
}

/** @param {NativeCloseOutcome} outcome */
function assertSupplierRetirementClose(outcome) {
  if (outcome.status !== "rejected")
    throw new TypeError(
      "The public supplier-retirement close must retain the current native ownership failures",
      {
        cause: outcome,
      },
    );

  const missingDelivery = {
    name: "TypeError",
    message: "Ordinary Host.handle has no observed native delivery operation",
  };
  const expectedFailures = [
    missingDelivery,
    {
      name: "NativeModuleLifetimeError",
      message: "Captured native module ownership is incomplete; staging is retained",
    },
  ];
  const originals = new Map();
  const failureNodes = [];
  let deliveryReferences = 0;

  for (const { original, ...failure } of collectFailureNodes(outcome.cause)) {
    const expected = expectedFailures.find(
      ({ name, message }) => name === failure.name && message === failure.message,
    );

    if (!expected || failure.circular)
      throw new TypeError(
        `The public supplier-retirement close retained an unexpected cause: ${JSON.stringify(failure)}`,
        { cause: outcome.cause },
      );

    if (expected === missingDelivery) deliveryReferences++;

    if (originals.has(expected)) {
      // The request drain and the module drain each report the same ledger error.
      if (expected !== missingDelivery || originals.get(expected) !== original)
        throw new TypeError(
          `The public supplier-retirement close retained a second cause: ${JSON.stringify(failure)}`,
          { cause: outcome.cause },
        );

      continue;
    }

    originals.set(expected, original);
    failureNodes.push(failure);
  }

  for (const expected of expectedFailures)
    if (!originals.has(expected))
      throw new TypeError(
        `The public supplier-retirement close omitted a known cause: ${JSON.stringify(expected)}`,
        { cause: outcome.cause },
      );

  if (deliveryReferences !== 2)
    throw new TypeError("Expected one delivery failure from each of the two drains", {
      cause: outcome.cause,
    });

  return { errorTree: serializeFailureTree(outcome.cause), failureNodes, deliveryReferences };
}

/** @param {unknown} cause */
function hasIncompleteTransportFailureLeaf(cause) {
  if (cause instanceof AggregateError) {
    const nested = Array.from(cause.errors);

    return (
      nested.length > 0 && nested.every((failure) => hasIncompleteTransportFailureLeaf(failure))
    );
  }

  if (cause instanceof Error) {
    if ("cause" in cause && cause.cause !== undefined)
      return hasIncompleteTransportFailureLeaf(cause.cause);

    if (
      [
        "HTTP response transport closed before an empty response was written",
        "HTTP response transport closed before its response finished",
      ].includes(cause.message)
    )
      return true;

    if ("code" in cause && cause.code === "ECONNRESET") return true;
  }

  return cause === "ECONNRESET";
}

/**
 * @param {Awaited<ReturnType<typeof readTargetedBuild>>} captured
 * @returns {Promise<IncompleteUploadResult>}
 */
async function runIncompleteUploadProbe(captured) {
  /** @type {Awaited<ReturnType<typeof createTargetedHost>> | undefined} */
  let resource;
  /** @type {ReturnType<typeof createNodeHostServer> | undefined} */
  let host;
  /** @type {import("node:http").ClientRequest | undefined} */
  let client;
  /** @type {import("node:net").Socket | undefined} */
  let clientSocket;
  /** @type {import("node:http").IncomingMessage | undefined} */
  let incoming;
  /** @type {import("node:net").Socket | undefined} */
  let incomingSocket;
  /** @type {IncompleteUploadRecord | undefined} */
  let requestRecord;
  /** @type {Promise<void> | undefined} */
  let closePromise;
  /** @type {(() => void) | undefined} */
  let removeRequestObserver;
  /** @type {Promise<NativeCloseOutcome> | undefined} */
  let closeOutcomePromise;
  /** @type {NativeCloseOutcome | undefined} */
  let closeOutcome;
  /** @type {unknown} */
  let primaryFailure;
  let primaryFailed = false;
  let closeOutcomeValidated = false;
  let clientDestroyedAfterAdmission = false;
  let closeSettledBeforeIncomingClose = false;
  let closeSettledBeforeIncomingSocketClose = false;
  let closeSettledBeforeServerClose = false;
  let incomingCloseObserved = false;
  let incomingSocketCloseObserved = false;
  let incomingSocketCloseHadError = false;
  let clientSocketCloseObserved = false;
  let clientSocketCloseHadError = false;
  let serverCloseObserved = false;
  let serverStarted = false;
  /** @type {number | undefined} */
  let responseStatus;
  /** @type {unknown[]} */
  const clientErrors = [];
  /** @type {unknown[]} */
  const incomingErrors = [];
  /** @type {unknown[]} */
  const incomingSocketErrors = [];
  /** @type {unknown[]} */
  const serverErrors = [];
  /** @type {unknown[]} */
  const cleanupFailures = [];

  const incomingClosed = deferred();
  const clientClosed = deferred();
  const clientSocketClosed = deferred();
  const incomingSocketClosed = deferred();
  const serverClosed = deferred();
  /** @type {() => void} */
  let resolveAdmission = () => undefined;
  /** @type {(cause: unknown) => void} */
  let rejectAdmission = () => undefined;
  /** @type {Promise<void>} */
  const requestAdmitted = new Promise((resolve, reject) => {
    resolveAdmission = () => resolve(undefined);
    rejectAdmission = (cause) => reject(cause);
  });

  /** @type {IncompleteUploadResult | undefined} */
  let result;

  try {
    resource = await createTargetedHost(captured);

    if (resource.kind !== "server")
      throw new TypeError("The incomplete-upload capture did not create a server resource");

    const nodeHost = createNodeHostServer(resource);

    host = nodeHost;

    assert(nodeHost.server instanceof http.Server);
    assert.equal(nodeHost.server.listening, false);
    nodeHost.server.once("close", () => {
      serverCloseObserved = true;
      serverClosed.resolve();
    });
    nodeHost.server.on("error", (cause) => serverErrors.push(serializeError(cause)));

    const listening = once(nodeHost.server, "listening");

    nodeHost.server.listen(0, "127.0.0.1");
    await listening;
    serverStarted = true;

    const address = nodeHost.server.address();

    if (!address || typeof address === "string")
      throw new TypeError("The incomplete-upload Node host did not bind an IPv4 TCP listener");

    const requestClient = http.request({
      host: "127.0.0.1",
      port: address.port,
      method: "POST",
      path: "/app/",
      headers: { "content-length": "4096", connection: "close" },
    });

    client = requestClient;
    requestClient.once("close", clientClosed.resolve);
    requestClient.on("error", (cause) => clientErrors.push(serializeError(cause)));
    requestClient.once("socket", (socket) => {
      clientSocket = socket;
      socket.once("close", (hadError) => {
        clientSocketCloseObserved = true;
        clientSocketCloseHadError = hadError;
        clientSocketClosed.resolve();
      });
      socket.on("error", (cause) => clientErrors.push(serializeError(cause)));
    });
    requestClient.on("response", (response) => {
      responseStatus = response.statusCode;
      response.on("error", (cause) => clientErrors.push(serializeError(cause)));
      response.resume();
    });

    /** @param {import("node:http").IncomingMessage} message */
    const onRequest = (message) => {
      if (message.method !== "POST" || message.url !== "/app/" || requestRecord) return;

      try {
        incoming = message;
        incomingSocket = message.socket;
        requestRecord = {
          method: message.method,
          path: message.url,
          contentLength: message.headers["content-length"] ?? null,
          completeAtAdmission: message.complete,
          aborted: false,
          closed: false,
          completeAtClose: null,
          errors: incomingErrors,
        };

        message.once("aborted", () => {
          if (requestRecord) requestRecord.aborted = true;
        });
        message.on("error", (cause) => incomingErrors.push(serializeError(cause)));
        message.once("close", () => {
          if (requestRecord) {
            requestRecord.closed = true;
            requestRecord.completeAtClose = message.complete;
          }

          incomingCloseObserved = true;
          incomingClosed.resolve();
        });
        incomingSocket.once("close", (hadError) => {
          incomingSocketCloseObserved = true;
          incomingSocketCloseHadError = hadError;
          incomingSocketClosed.resolve();
        });
        incomingSocket.on("error", (cause) => incomingSocketErrors.push(serializeError(cause)));

        closePromise = nodeHost.close();
        closeOutcomePromise = observeNativeClose(closePromise).then((outcome) => {
          if (!incomingCloseObserved) closeSettledBeforeIncomingClose = true;
          if (!incomingSocketCloseObserved) closeSettledBeforeIncomingSocketClose = true;
          if (!serverCloseObserved) closeSettledBeforeServerClose = true;

          return outcome;
        });

        requestClient.destroy();
        clientDestroyedAfterAdmission = requestClient.destroyed;
        resolveAdmission();
      } catch (cause) {
        rejectAdmission(cause);

        try {
          requestClient.destroy();
        } catch (cleanupFailure) {
          cleanupFailures.push(cleanupFailure);
        }
      }
    };

    removeRequestObserver = () => nodeHost.server.off("request", onRequest);
    nodeHost.server.on("request", onRequest);

    requestClient.flushHeaders();
    const partialUpload = Buffer.from("partial-upload-before-disconnect");

    requestClient.write(partialUpload);

    await waitWithin(requestAdmitted, 10_000, "The real Node host request admission");

    if (!requestRecord)
      throw new TypeError("The Node host admission did not retain its request record");

    assert.equal(requestRecord.method, "POST");
    assert.equal(requestRecord.path, "/app/");
    assert.equal(requestRecord.contentLength, "4096");
    assert(Number(requestRecord.contentLength) > partialUpload.byteLength);
    assert.equal(requestRecord.completeAtAdmission, false);
    assert.equal(clientDestroyedAfterAdmission, true);

    await waitWithin(
      Promise.all([
        incomingClosed.promise,
        clientClosed.promise,
        clientSocketClosed.promise,
        incomingSocketClosed.promise,
        serverClosed.promise,
      ]),
      10_000,
      "The incomplete HTTP transport close events",
    );

    if (!closeOutcomePromise)
      throw new TypeError("The admitted incomplete request did not start Host close");

    closeOutcome = await waitWithin(
      closeOutcomePromise,
      10_000,
      "The public Node host close operation",
    );

    assert.equal(requestRecord.aborted, true);
    assert.equal(requestRecord.closed, true);
    assert.equal(requestRecord.completeAtClose, false);
    assert.equal(clientSocketCloseObserved, true);
    assert.equal(incomingSocketCloseObserved, true);
    assert.equal(closeSettledBeforeIncomingClose, false);
    assert.equal(closeSettledBeforeIncomingSocketClose, false);
    assert.equal(closeSettledBeforeServerClose, false);
    assert.equal(nodeHost.server.listening, false);
    assert.deepEqual(serverErrors, []);

    if (closeOutcome.status === "rejected") {
      assert.equal(
        hasIncompleteTransportFailureLeaf(closeOutcome.cause),
        true,
        `The close rejection must retain a concrete incomplete-transport failure: ${JSON.stringify(closeOutcome.error)}`,
      );
    }

    closeOutcomeValidated = true;
    result = {
      method: requestRecord.method,
      path: requestRecord.path,
      contentLength: requestRecord.contentLength,
      clientBytesSubmitted: partialUpload.byteLength,
      completeAtAdmission: requestRecord.completeAtAdmission,
      clientDestroyedAfterAdmission,
      aborted: requestRecord.aborted,
      incomingClosed: requestRecord.closed,
      completeAtClose: requestRecord.completeAtClose,
      clientClosed: true,
      clientSocketClosed: clientSocketCloseObserved,
      clientSocketCloseHadError,
      closeSettledBeforeIncomingClose,
      closeSettledBeforeIncomingSocketClose,
      closeSettledBeforeServerClose,
      responseStatus: responseStatus ?? null,
      closeStatus: closeOutcome.status,
      closeCauseRetained: closeOutcome.status === "rejected",
      closeMessages: closeOutcome.status === "rejected" ? closeOutcome.error.messages : [],
      clientErrors,
      incomingErrors,
      incomingSocketClosed: incomingSocketCloseObserved,
      incomingSocketCloseHadError,
      incomingSocketErrors,
      serverClosed: serverCloseObserved,
    };
  } catch (cause) {
    primaryFailed = true;
    primaryFailure = cause;
  }

  if (client && !client.destroyed) {
    try {
      client.destroy();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (clientSocket && !clientSocket.destroyed) {
    try {
      clientSocket.destroy();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (incomingSocket && !incomingSocket.destroyed) {
    try {
      incomingSocket.destroy();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (host) {
    if (removeRequestObserver) {
      try {
        removeRequestObserver();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    let actualClosePromise = closePromise;

    if (!actualClosePromise) {
      try {
        actualClosePromise = host.close();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      host.server.closeAllConnections();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (actualClosePromise) {
      try {
        const outcome = await waitWithin(
          observeNativeClose(actualClosePromise),
          10_000,
          "The incomplete Node host cleanup close",
        );

        if (outcome.status === "rejected" && !closeOutcomeValidated)
          cleanupFailures.push(outcome.cause);
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }
  } else if (resource) {
    try {
      const outcome = await waitWithin(
        observeNativeClose(resource.close()),
        10_000,
        "The incomplete Node resource cleanup close",
      );

      if (outcome.status === "rejected") cleanupFailures.push(outcome.cause);
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  const closeWaits = [
    incoming ? incomingClosed.promise : undefined,
    client ? clientClosed.promise : undefined,
    clientSocket ? clientSocketClosed.promise : undefined,
    incoming ? incomingSocketClosed.promise : undefined,
    serverStarted ? serverClosed.promise : undefined,
  ].filter((promise) => promise !== undefined);

  if (closeWaits.length > 0) {
    try {
      await waitWithin(
        Promise.all(closeWaits),
        5_000,
        "Incomplete HTTP transport cleanup close events",
      );
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (serverErrors.length > 0)
    cleanupFailures.push(
      new AggregateError(serverErrors, "The incomplete Node server emitted errors"),
    );

  if (primaryFailed) {
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures],
        "Incomplete-upload probe and cleanup failed",
      );

    throw primaryFailure;
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, "Incomplete-upload probe cleanup failed");

  if (!result) throw new TypeError("The incomplete-upload probe returned no result");

  return result;
}

/** @param {Awaited<ReturnType<typeof createTargetedHost>>} resource */
async function runSupplierRetirementProbe(resource) {
  if (resource.kind !== "server")
    throw new TypeError("The supplier-retirement capture did not create a server resource");

  const serverResource = resource;

  /** @type {NodeServer | undefined} */
  let controlServer;
  /** @type {import("node:http").ServerResponse | undefined} */
  let heldResponse;
  /** @type {AbortController | undefined} */
  let requestController;
  /**
   * @type {Promise<
   *   | { readonly status: "fulfilled"; readonly value: Response }
   *   | { readonly status: "rejected"; readonly cause: unknown }
   * > | undefined
   */
  let hostOutcomePromise;
  /** @type {Promise<void> | undefined} */
  let closePromise;
  /** @type {Promise<NativeCloseOutcome> | undefined} */
  let closeOutcomePromise;
  /** @type {NativeCloseOutcome | undefined} */
  let closeOutcome;
  /**
   * @type {{
   *   readonly method: string;
   *   readonly path: string;
   *   readonly originalMethod: string | null;
   *   readonly originalUrl: string | null;
   * } | undefined}
   */
  let supplierEntry;
  /**
   * @type {{
   *   readonly method: string;
   *   readonly path: string;
   *   readonly originalMethod: string | null;
   *   readonly originalUrl: string | null;
   *   readonly release: string | null;
   * } | undefined}
   */
  let supplierReturn;
  /** @type {unknown} */
  let primaryFailure;
  let primaryFailed = false;
  let requestStarted = false;
  let controlServerStarted = false;
  let controlServerListenRequested = false;
  let controlServerCloseRequested = false;
  let controlServerClosed = false;
  let controlCloseStarted = false;
  let releaseRequested = false;
  let heldResponseReleased = false;
  let closeSettled = false;
  let closeSettledBeforeRelease = false;
  let closeOutcomeValidated = false;
  /** @type {Promise<void> | undefined} */
  let controlServerListeningPromise;
  /** @type {Promise<void> | undefined} */
  let controlClosePromise;
  /** @type {Set<import("node:net").Socket>} */
  const controlSockets = new Set();
  /** @type {Promise<void>[]} */
  const controlSocketClosures = [];
  /** @type {unknown[]} */
  const controlFailures = [];
  /** @type {unknown[]} */
  const cleanupFailures = [];
  const supplierEntered = deferred();
  const supplierReturned = deferred();

  /** @param {unknown} cause */
  function recordControlFailure(cause) {
    controlFailures.push(cause);

    if (!supplierEntry) supplierEntered.resolve();
    if (!supplierReturn) supplierReturned.resolve();
  }

  function releaseHeldResponse() {
    releaseRequested = true;

    if (!heldResponse || heldResponse.writableEnded || heldResponse.destroyed) return;

    try {
      heldResponse.statusCode = 200;
      heldResponse.setHeader("content-type", "text/plain; charset=utf-8");
      heldResponse.end(supplierReleaseBody);
      heldResponseReleased = true;
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  function startResourceClose() {
    if (closePromise) return;

    closePromise = serverResource.close();
    closeOutcomePromise = observeNativeClose(closePromise).then((outcome) => {
      closeOutcome = outcome;
      closeSettled = true;

      if (!heldResponseReleased) closeSettledBeforeRelease = true;

      return outcome;
    });
    void closeOutcomePromise.catch(() => undefined);
  }

  function beginControlServerClose() {
    if (!controlServer || !controlServerStarted || controlCloseStarted || !controlServer.listening)
      return;

    const server = controlServer;

    controlCloseStarted = true;

    try {
      controlClosePromise = closeServerWithCallback(server);
      void controlClosePromise.catch(() => undefined);
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      server.closeAllConnections();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  function startControlServerClose() {
    if (!controlServer || controlClosePromise) return;

    controlServerCloseRequested = true;

    if (controlServer.listening) {
      controlServerStarted = true;
      beginControlServerClose();
      return;
    }

    if (controlServerListenRequested && controlServerListeningPromise) {
      const lateClose = controlServerListeningPromise.then(
        () => beginControlServerClose(),
        () => undefined,
      );

      void lateClose.catch((cause) => cleanupFailures.push(cause));
    }
  }

  async function waitForControlServerClose() {
    if (
      controlServerListenRequested &&
      !controlServerStarted &&
      !controlServerClosed &&
      controlServerListeningPromise
    ) {
      try {
        await waitWithin(
          controlServerListeningPromise,
          5_000,
          "The supplier control server listener cleanup",
        );
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (controlServerCloseRequested && controlServer?.listening) {
      controlServerStarted = true;
      beginControlServerClose();
    }

    if (controlClosePromise) {
      try {
        await waitWithin(controlClosePromise, 5_000, "The supplier control server close");
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (controlSocketClosures.length > 0) {
      try {
        await waitWithin(
          Promise.all(controlSocketClosures),
          5_000,
          "The supplier control server socket closes",
        );
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }
  }

  /** @param {import("node:http").IncomingMessage} incoming */
  function originalRequestRecord(incoming) {
    const method = incoming.headers[supplierOriginalMethodHeader];
    const url = incoming.headers[supplierOriginalUrlHeader];

    return {
      method: incoming.method ?? "",
      path: incoming.url ?? "",
      originalMethod: typeof method === "string" ? method : null,
      originalUrl: typeof url === "string" ? url : null,
    };
  }

  try {
    const supplierControlServer = http.createServer((incoming, response) => {
      incoming.on("error", recordControlFailure);
      response.on("error", recordControlFailure);

      if (incoming.url === "/supplier/hold" && incoming.method === "POST") {
        try {
          if (supplierEntry) throw new TypeError("The supplier made more than one hold request");

          supplierEntry = originalRequestRecord(incoming);
          heldResponse = response;
          response.statusCode = 200;
          response.setHeader("content-type", "text/plain; charset=utf-8");
          response.once("close", () => {
            if (!response.writableEnded)
              recordControlFailure(
                new Error("The held supplier response closed before it was released"),
              );
          });
          supplierEntered.resolve();

          if (releaseRequested) releaseHeldResponse();
        } catch (cause) {
          recordControlFailure(cause);
          response.statusCode = 500;
          response.end("supplier hold failed");
        }

        return;
      }

      if (incoming.url === "/supplier/returned" && incoming.method === "POST") {
        try {
          if (supplierReturn)
            throw new TypeError("The supplier made more than one progress request");

          const record = {
            ...originalRequestRecord(incoming),
            release:
              typeof incoming.headers[supplierReleaseHeader] === "string"
                ? incoming.headers[supplierReleaseHeader]
                : null,
          };

          supplierReturn = record;
          response.statusCode = 200;
          response.setHeader("content-type", "text/plain; charset=utf-8");
          response.end(supplierProgressBody);
          supplierReturned.resolve();
        } catch (cause) {
          recordControlFailure(cause);
          response.statusCode = 500;
          response.end("supplier progress failed");
        }

        return;
      }

      recordControlFailure(
        new TypeError(`Unexpected supplier control request: ${incoming.method} ${incoming.url}`),
      );
      response.statusCode = 404;
      response.end("unexpected supplier control request");
    });

    controlServer = supplierControlServer;

    supplierControlServer.once("close", () => {
      controlServerClosed = true;
    });
    supplierControlServer.on("error", recordControlFailure);
    supplierControlServer.on("clientError", recordControlFailure);
    supplierControlServer.on("connection", (socket) => {
      controlSockets.add(socket);
      const socketClosed = deferred();

      controlSocketClosures.push(socketClosed.promise);
      socket.on("error", recordControlFailure);
      socket.once("close", () => {
        controlSockets.delete(socket);
        socketClosed.resolve();
      });
    });

    controlServerListeningPromise = once(supplierControlServer, "listening").then(() => {
      controlServerStarted = true;
      if (controlServerCloseRequested) beginControlServerClose();
    });
    void controlServerListeningPromise.catch(() => undefined);
    controlServerListenRequested = true;

    try {
      supplierControlServer.listen(0, "127.0.0.1");
    } catch (cause) {
      controlServerListenRequested = false;
      throw cause;
    }

    await waitWithin(controlServerListeningPromise, 5_000, "The supplier control server listener");

    const address = supplierControlServer.address();

    if (!address || typeof address === "string")
      throw new TypeError("The supplier control server did not bind an IPv4 TCP listener");

    const controlOrigin = `http://127.0.0.1:${address.port}`;
    const originalUrl = "http://hesperia.test/app/";
    const abortController = new AbortController();
    const abortReason = new Error("The supplier-retirement Host request was aborted");

    requestController = abortController;

    const request = new Request(originalUrl, {
      method: "GET",
      headers: {
        accept: "text/html",
        [supplierControlHeader]: controlOrigin,
      },
      signal: abortController.signal,
    });

    requestStarted = true;
    const hostRequest = serverResource.host.handle(request);
    const observedHostOutcomePromise = observeOutcome(hostRequest);

    hostOutcomePromise = observedHostOutcomePromise;

    await waitWithin(supplierEntered.promise, 10_000, "The configured supplier hold request");

    if (!supplierEntry)
      throw new TypeError("The configured supplier did not reach the real hold endpoint");

    const actualSupplierEntry = supplierEntry;

    if (
      actualSupplierEntry.method !== "POST" ||
      actualSupplierEntry.path !== "/supplier/hold" ||
      actualSupplierEntry.originalMethod !== "GET" ||
      actualSupplierEntry.originalUrl !== originalUrl
    )
      throw new TypeError("The hold endpoint did not receive the original supplier Request fields");

    startResourceClose();

    if (!closePromise || !closeOutcomePromise)
      throw new TypeError("The supplier-retirement probe did not start the public close operation");

    assert.strictEqual(serverResource.close(), closePromise);
    abortController.abort(abortReason);

    const hostOutcome = await waitWithin(
      observedHostOutcomePromise,
      10_000,
      "The aborted public Host request",
    );

    if (hostOutcome.status !== "rejected" || hostOutcome.cause !== abortReason)
      throw new TypeError(
        "The public Host request did not reject with the exact caller abort reason",
      );

    // Node's check phase runs after the Promise continuations in the control path.
    await new Promise((resolve) => setImmediate(resolve));

    if (
      heldResponseReleased ||
      !heldResponse ||
      heldResponse.writableEnded ||
      heldResponse.destroyed ||
      supplierReturn !== undefined ||
      controlFailures.length > 0
    )
      throw new TypeError(
        "The configured supplier did not remain held and error-free before release",
      );

    if (closeSettled)
      throw new Error(
        "The public Host close settled before supplier release while the configured supplier was held",
      );

    releaseHeldResponse();

    if (!heldResponseReleased)
      throw new TypeError("The actual supplier response could not be released");

    await waitWithin(supplierReturned.promise, 10_000, "The supplier's post-body progress request");

    if (!supplierReturn)
      throw new TypeError(
        "The supplier did not report actual progress after consuming the held response",
      );

    const actualSupplierReturn = supplierReturn;

    if (
      actualSupplierReturn.method !== "POST" ||
      actualSupplierReturn.path !== "/supplier/returned" ||
      actualSupplierReturn.originalMethod !== "GET" ||
      actualSupplierReturn.originalUrl !== originalUrl ||
      actualSupplierReturn.release !== supplierReleaseBody
    )
      throw new TypeError(
        "The supplier progress request did not preserve its original Request and consumed body",
      );

    const actualCloseOutcome = await waitWithin(
      closeOutcomePromise,
      10_000,
      "The public supplier-retirement close",
    );

    closeOutcome = actualCloseOutcome;
    const closeFailure = assertSupplierRetirementClose(actualCloseOutcome);

    closeOutcomeValidated = true;

    startControlServerClose();
    await waitForControlServerClose();

    if (cleanupFailures.length > 0)
      throw new AggregateError(cleanupFailures, "The supplier control server cleanup failed");

    if (controlFailures.length > 0)
      throw new AggregateError(controlFailures, "The supplier control service reported failures");

    if (!controlServerClosed || controlSockets.size !== 0)
      throw new TypeError("The supplier control server and all of its sockets did not close");

    return {
      originalRequest: { method: "GET", url: originalUrl, accept: "text/html" },
      supplierEntry: actualSupplierEntry,
      hostAbort: { status: hostOutcome.status, sameReason: hostOutcome.cause === abortReason },
      close: {
        cachedPromise: true,
        settledBeforeRelease: closeSettledBeforeRelease,
        status: actualCloseOutcome.status,
        errorTree: closeFailure.errorTree,
        failureNodes: closeFailure.failureNodes,
        deliveryReferences: closeFailure.deliveryReferences,
      },
      supplierReturn: actualSupplierReturn,
      controlService: {
        errors: [],
        closed: controlServerClosed,
        openSockets: controlSockets.size,
      },
    };
  } catch (cause) {
    primaryFailed = true;
    primaryFailure = cause;
  }

  if (requestController && !requestController.signal.aborted) {
    try {
      requestController.abort(
        new Error("The supplier-retirement probe cleanup aborted its Request"),
      );
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (!closePromise) {
    try {
      startResourceClose();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  releaseHeldResponse();

  if (requestStarted && !supplierEntry) {
    try {
      await waitWithin(supplierEntered.promise, 5_000, "The supplier cleanup entry");
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (requestStarted && supplierEntry && !supplierReturn) {
    try {
      await waitWithin(supplierReturned.promise, 5_000, "The supplier cleanup progress");
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (hostOutcomePromise) {
    try {
      const outcome = await waitWithin(
        hostOutcomePromise,
        5_000,
        "The public Host request cleanup outcome",
      );

      if (outcome.status !== "rejected")
        cleanupFailures.push(
          new TypeError("The supplier cleanup did not observe the expected aborted Host request"),
        );

      if (outcome.status === "fulfilled" && outcome.value.body) {
        try {
          const cancellation = outcome.value.body.cancel(
            new Error("The supplier-retirement probe cleanup canceled an unexpected response"),
          );

          await waitWithin(
            cancellation,
            5_000,
            "The unexpected public Host response body cancellation",
          );
        } catch (cause) {
          cleanupFailures.push(cause);
        }
      }
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (closeOutcomePromise && !closeOutcomeValidated) {
    try {
      closeOutcome = await waitWithin(
        closeOutcomePromise,
        5_000,
        "The public Host cleanup close outcome",
      );
      assertSupplierRetirementClose(closeOutcome);
      closeOutcomeValidated = true;
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  startControlServerClose();
  await waitForControlServerClose();

  if (controlFailures.length > 0)
    cleanupFailures.push(
      new AggregateError(controlFailures, "The supplier control service reported failures"),
    );

  if (primaryFailed) {
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures],
        "Supplier-retirement probe and cleanup failed",
      );

    throw primaryFailure;
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, "Supplier-retirement probe cleanup failed");

  throw new TypeError("The supplier-retirement probe returned no result");
}

async function run() {
  const [
    buildDirectoryArgument,
    expectedHostingVersion,
    mode = "express",
    executorCaseId = "NODE-BASELINE",
  ] = process.argv.slice(2);

  if (!buildDirectoryArgument || !expectedHostingVersion)
    throw new TypeError("Expected a completed build directory and installed Hosting version");

  if (mode !== "express" && mode !== "supplier-retirement")
    throw new TypeError("Unsupported installed Hosting fixture mode: " + mode);

  if (!["NODE-BASELINE", "BUN-NODE-PRODUCTION", "N22-DRIFT"].includes(executorCaseId))
    throw new TypeError("Unsupported installed executor case: " + executorCaseId);

  if (executorCaseId === "NODE-BASELINE") {
    if (typeof process.versions.bun === "string")
      throw new TypeError("Expected Node v22.23.2, found Bun " + process.versions.bun);

    if (process.version !== "v22.23.2")
      throw new TypeError(`Expected Node v22.23.2, found ${process.version}`);
  }

  const buildDirectory = await realpath(buildDirectoryArgument);

  if (!(await stat(buildDirectory)).isDirectory())
    throw new TypeError("Completed build path must be a directory");

  const [hostingPackage, expressPackage] = await Promise.all([
    readInstalledManifest("@hesperia/hosting", "@hesperia/hosting"),
    readInstalledManifest("express", "express"),
  ]);

  assert.equal(hostingPackage.manifest.version, expectedHostingVersion);
  assert.equal(expressPackage.manifest.version, "5.2.1");

  const hostingRootImportEntry = fileURLToPath(import.meta.resolve("@hesperia/hosting"));
  const hostingExpressImportEntry = fileURLToPath(
    import.meta.resolve("@hesperia/hosting/express/node"),
  );
  const hostingNodeImportEntry = fileURLToPath(import.meta.resolve("@hesperia/hosting/node"));
  const expressImportEntry = fileURLToPath(import.meta.resolve("express"));
  const hostingRootEntry = await realpath(hostingRootImportEntry);
  const hostingExpressEntry = await realpath(hostingExpressImportEntry);
  const hostingNodeEntry = await realpath(hostingNodeImportEntry);
  const expressEntry = await realpath(expressImportEntry);

  for (const entry of [hostingRootEntry, hostingExpressEntry, hostingNodeEntry]) {
    const fromPackage = relative(hostingPackage.root, entry);

    if (fromPackage === ".." || fromPackage.startsWith(`..${sep}`) || isAbsolute(fromPackage))
      throw new TypeError("The installed Hosting public imports resolved outside one package root");
  }

  const expressFromPackage = relative(expressPackage.root, expressEntry);

  if (
    expressFromPackage === ".." ||
    expressFromPackage.startsWith(`..${sep}`) ||
    isAbsolute(expressFromPackage)
  )
    throw new TypeError("The installed Express import resolved outside its package root");

  // Bun's version is separate from process.version, which reports Node compatibility.
  const bunVersion = process.versions.bun ?? null;
  const executorObservation = {
    caseId: executorCaseId,
    kind: bunVersion === null ? "node" : "bun",
    executablePath: await realpath(process.execPath),
    version: bunVersion ?? process.versions.node,
    bunVersion,
    processVersion: process.version,
    nodeCompatibilityVersion: process.versions.node,
    platform: process.platform,
    architecture: process.arch,
    execArgv: process.execArgv,
    napiRsForceWasi: process.env.NAPI_RS_FORCE_WASI ?? null,
  };
  const packageResolution = {
    hosting: {
      root: hostingPackage.root,
      version: hostingPackage.manifest.version,
      rootEntry: hostingRootEntry,
      expressNodeEntry: hostingExpressEntry,
      nodeEntry: hostingNodeEntry,
    },
    express: {
      root: expressPackage.root,
      version: expressPackage.manifest.version,
      entry: expressEntry,
    },
  };

  const captured = await readTargetedBuild(buildDirectory);

  if (!("control" in captured) || captured.control.kind !== "server")
    throw new TypeError("The completed capture must contain a targeted server build");

  const target = captured.control.productionTarget.declaration;

  if (target.runtime !== "node" || target.profile !== "fetch")
    throw new TypeError("The completed capture must select the Node/fetch profile");

  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The captured Node/fetch build did not create a server resource");

  const publicEntries = [
    {
      specifier: "@hesperia/hosting",
      resolvedPath: hostingRootEntry,
      importPath: hostingRootImportEntry,
    },
    {
      specifier: "@hesperia/hosting/express/node",
      resolvedPath: hostingExpressEntry,
      importPath: hostingExpressImportEntry,
    },
    {
      specifier: "@hesperia/hosting/node",
      resolvedPath: hostingNodeEntry,
      importPath: hostingNodeImportEntry,
    },
  ];
  /** @type {Record<string, unknown>} */
  let hostParserObservation;

  /** @type {ReturnType<typeof createExpressHostServer> | undefined} */
  let expressHost;
  /** @type {ReturnType<typeof createTargetedHost> | undefined} */
  let hostErrorResource;
  /** @type {ReturnType<typeof createExpressHostServer> | undefined} */
  let hostErrorHost;
  /** @type {NodeServer | undefined} */
  let postCloseControlServer;
  /** @type {(() => void) | undefined} */
  let releaseHeldResponse;
  let heldResponseReleased = false;
  let closeSettledBeforeHeldResponseRelease = false;
  let supplierResourceCloseHandled = false;
  /** @type {import("node:http").ClientRequest | undefined} */
  let unreadPostClientRequest;
  /** @type {import("node:net").Socket | undefined} */
  let unreadPostClientSocket;
  /** @type {import("node:http").IncomingMessage | undefined} */
  let unreadPostServerRequest;
  /** @type {UnreadPostRouteSnapshot | undefined} */
  let unreadPostRouteSnapshot;
  /** @type {UnreadPostEofSnapshot | undefined} */
  let unreadPostEofSnapshot;
  let unreadPostIncomingEndObserved = false;
  let unreadPostIncomingClosed = false;
  let unreadPostIncomingAborted = false;
  let unreadPostIncomingSocketClosed = false;
  let unreadPostIncomingSocketCloseHadError = false;
  let unreadPostClientClosed = false;
  let unreadPostClientSocketClosed = false;
  let unreadPostClientSocketCloseHadError = false;
  let unreadPostContinueObserved = false;
  let unreadPostResponseArrivedBeforeRelease = false;
  /** @type {UnreadPostCloseSnapshot | undefined} */
  let unreadPostCloseSnapshot;
  let unreadPostServerClosed = false;
  let unreadPostResponseReleased = false;
  let unreadPostLifecycleStarted = false;
  let unreadPostLifecycleCompleted = false;
  /** @type {Promise<unknown> | undefined} */
  let unreadPostServerClosedPromise;
  /** @type {(() => void) | undefined} */
  let removeUnreadPostReadableObserver;
  /** @type {ReturnType<typeof serializeError>[]} */
  const unreadPostObserverErrors = [];
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostRouteReady = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostBodyEofOffered = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostResponseRelease = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostIncomingEnded = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostIncomingClosedEvent = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostIncomingSocketClosedEvent = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostClientClosedEvent = deferred();
  /** @type {ReturnType<typeof deferred>} */
  const unreadPostClientSocketClosedEvent = deferred();

  try {
    try {
      hostParserObservation = await observeHostParser({
        caseId: executorCaseId,
        mode,
        hostingPackage,
        expressPackage,
        publicEntries,
        expressEntry,
        resourceKind: resource.kind,
      });
    } catch (cause) {
      hostParserObservation = {
        schema: "hesperia-host-parser-passive-observation-v1",
        caseId: executorCaseId,
        mode,
        observed: {
          hostBoundary: {
            operation: "createTargetedHost",
            outcome: "fulfilled",
            resourceKind: resource.kind,
          },
        },
        derived: {},
        observerErrors: [observerErrorRow("host-parser-observer", "collect-observation", cause)],
      };
    }

    if (mode === "supplier-retirement") {
      supplierResourceCloseHandled = true;
      const supplierRetirement = await runSupplierRetirementProbe(resource);

      return {
        nodeVersion: process.version,
        executor: executorObservation,
        packageResolution,
        hostParserObservation,
        hostingVersion: hostingPackage.manifest.version,
        expressVersion: expressPackage.manifest.version,
        target,
        supplierRetirement,
      };
    }

    const app = express();
    /** @type {WeakMap<ExpressRequest, { readonly request: ExpressRequest; readonly response: ExpressResponse }>} */
    const originalRequestPairs = new WeakMap();
    const heldResponseStarted = deferred();
    const heldResponseRelease = deferred();

    releaseHeldResponse = heldResponseRelease.resolve;

    app.use((request, response, next) => {
      originalRequestPairs.set(request, { request, response });
      next();
    });

    expressHost = createExpressHostServer(resource, app);

    assert(expressHost.server instanceof http.Server);
    assert.equal(expressHost.server.listening, false);

    const unreadPostBody = Buffer.from("unread-request-body-remains-buffered");

    expressHost.server.on("request", (incoming) => {
      if (incoming.method !== "POST" || incoming.url !== unreadPostPath) return;

      if (unreadPostServerRequest) {
        unreadPostObserverErrors.push(
          serializeError(new TypeError("The unread POST reached the Node host more than once")),
        );
        return;
      }

      unreadPostServerRequest = incoming;
      incoming.once("end", () => {
        unreadPostIncomingEndObserved = true;
        unreadPostIncomingEnded.resolve();
      });
      incoming.once("aborted", () => {
        unreadPostIncomingAborted = true;
      });
      incoming.once("close", () => {
        unreadPostIncomingClosed = true;
        unreadPostIncomingClosedEvent.resolve();
      });
      incoming.on("error", (cause) => unreadPostObserverErrors.push(serializeError(cause)));
      incoming.socket.once("close", (hadError) => {
        unreadPostIncomingSocketClosed = true;
        unreadPostIncomingSocketCloseHadError = hadError;
        unreadPostIncomingSocketClosedEvent.resolve();
      });
      incoming.socket.on("error", (cause) => unreadPostObserverErrors.push(serializeError(cause)));

      const observeReadable = () => {
        if (
          unreadPostEofSnapshot ||
          !incoming.complete ||
          incoming.readableEnded ||
          incoming.readableLength !== unreadPostBody.byteLength
        )
          return;

        unreadPostEofSnapshot = {
          complete: incoming.complete,
          readableEnded: incoming.readableEnded,
          readableLength: incoming.readableLength,
          aborted: incoming.aborted,
        };
        incoming.off("readable", observeReadable);
        removeUnreadPostReadableObserver = undefined;
        unreadPostBodyEofOffered.resolve();
      };

      incoming.on("readable", observeReadable);
      removeUnreadPostReadableObserver = () => incoming.off("readable", observeReadable);
    });

    app.post(unreadPostPath, async (request, response) => {
      const readZeroResult = request.read(0);

      unreadPostRouteSnapshot = {
        method: request.method,
        path: request.url,
        contentLength: request.get("content-length") ?? null,
        complete: request.complete,
        readableEnded: request.readableEnded,
        readableLength: request.readableLength,
        readableHighWaterMark: request.readableHighWaterMark,
        readZeroReturnedNull: readZeroResult === null,
      };
      unreadPostRouteReady.resolve();
      await unreadPostResponseRelease.promise;
      response.status(200).type("text/plain").end(unreadPostResponseBody);
    });

    app.use(express.json());
    app.post(backendPath, (request, response) => {
      const pair = originalRequestPairs.get(request);

      response.json({
        body: request.body,
        sameRequest: pair?.request === request,
        sameResponse: pair?.response === response,
        transferEncoding: request.headers["transfer-encoding"] ?? null,
      });
    });
    app.get(backendErrorPath, (_request, _response, next) => {
      next(new Error(backendErrorMessage));
    });
    app.get(heldBackendPath, async (_request, response) => {
      heldResponseStarted.resolve();
      await heldResponseRelease.promise;
      response.status(200).type("text/plain").end("held backend response completed");
    });
    let faultHandlerObserved = false;

    app.use((cause, request, response, next) => {
      if (request.originalUrl === "/app/fault") faultHandlerObserved = true;

      if (response.headersSent) {
        next(cause);
        return;
      }

      response.status(500).json({
        handledBy: "express-error-middleware",
        message: cause instanceof Error ? cause.message : String(cause),
        messages: collectErrorMessages(cause),
      });
    });

    expressHost.server.once("close", () => {
      unreadPostServerClosed = true;
    });
    const serverClosedPromise = once(expressHost.server, "close");

    unreadPostServerClosedPromise = serverClosedPromise;
    void serverClosedPromise.catch(() => undefined);
    const listeningPromise = once(expressHost.server, "listening");

    expressHost.server.listen(0, "127.0.0.1");
    await listeningPromise;

    const address = expressHost.server.address();

    if (!address || typeof address === "string")
      throw new TypeError("The Express host did not bind an IPv4 TCP listener");

    const origin = `http://127.0.0.1:${address.port}`;
    const frontendResponse = await fetch(urlFor(origin, "/app/"), {
      headers: { accept: "text/html" },
    });
    const frontendBody = await frontendResponse.text();

    assert.equal(frontendResponse.status, 200);
    assert(frontendBody.includes("EXPRESS_INSTALLED_HOST_MARKER"));

    const faultResponse = await fetch(urlFor(origin, "/app/fault"), {
      headers: { accept: "text/html" },
    });
    const faultBytes = new Uint8Array(await faultResponse.arrayBuffer());

    const faultDocument = {
      status: faultResponse.status,
      contentType: faultResponse.headers.get("content-type"),
      bodySha256: createHash("sha256").update(faultBytes).digest("hex"),
      nativeHandlerObserved: faultHandlerObserved,
      redirected: faultResponse.redirected,
    };

    const binaryGet = await fetch(urlFor(origin, "/app/native-response.bin"));
    const binaryGetBytes = Array.from(new Uint8Array(await binaryGet.arrayBuffer()));

    assert.equal(binaryGet.status, 200);
    assert.deepEqual(binaryGetBytes, binaryBytes);

    const binaryHead = await fetch(urlFor(origin, "/app/native-response.bin"), { method: "HEAD" });

    assert.equal(binaryHead.status, 200);
    assert.equal(binaryHead.headers.get("content-length"), String(binaryBytes.length));
    assert.equal((await binaryHead.arrayBuffer()).byteLength, 0);

    const expectedBody = { source: bodyMarker, count: 7 };
    const backendResponse = await fetch(urlFor(origin, backendPath), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: createChunkedJsonBody(JSON.stringify(expectedBody)),
      duplex: "half",
    });
    const backendBody = await readFixtureJson("backend-post", backendResponse);

    assert.equal(backendResponse.status, 200);
    assert.deepEqual(backendBody.body, expectedBody);
    assert.equal(backendBody.sameRequest, true);
    assert.equal(backendBody.sameResponse, true);
    assert.equal(String(backendBody.transferEncoding).toLowerCase(), "chunked");

    const backendErrorResponse = await fetch(urlFor(origin, backendErrorPath));
    const backendErrorBody = await readFixtureJson("backend-error", backendErrorResponse);

    assert.equal(backendErrorResponse.status, 500);
    assert.equal(backendErrorBody.handledBy, "express-error-middleware");
    assert.equal(backendErrorBody.message, backendErrorMessage);

    unreadPostLifecycleStarted = true;
    const unreadPostRequest = http.request(urlFor(origin, unreadPostPath), {
      method: "POST",
      agent: false,
      headers: {
        expect: "100-continue",
        "content-type": "application/octet-stream",
        "content-length": String(unreadPostBody.byteLength),
      },
    });

    unreadPostClientRequest = unreadPostRequest;
    unreadPostRequest.once("close", () => {
      unreadPostClientClosed = true;
      unreadPostClientClosedEvent.resolve();
    });
    unreadPostRequest.on("error", (cause) => unreadPostObserverErrors.push(serializeError(cause)));
    unreadPostRequest.once("socket", (socket) => {
      unreadPostClientSocket = socket;
      socket.once("close", (hadError) => {
        unreadPostClientSocketClosed = true;
        unreadPostClientSocketCloseHadError = hadError;
        unreadPostClientSocketClosedEvent.resolve();
      });
      socket.on("error", (cause) => unreadPostObserverErrors.push(serializeError(cause)));
    });

    const unreadPostContinuePromise = once(unreadPostRequest, "continue").then(() => {
      unreadPostContinueObserved = true;
    });

    void unreadPostContinuePromise.catch(() => undefined);
    const unreadPostClientFinishedPromise = once(unreadPostRequest, "finish");

    void unreadPostClientFinishedPromise.catch(() => undefined);
    /** @type {Promise<{ readonly status: number; readonly body: string }>} */
    const unreadPostResponsePromise = new Promise((resolvePromise, rejectPromise) => {
      unreadPostRequest.once("response", (response) => {
        if (!unreadPostResponseReleased) unreadPostResponseArrivedBeforeRelease = true;
        /** @type {Buffer[]} */
        const chunks = [];

        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.once("error", rejectPromise);
        response.once("end", () => {
          resolvePromise({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      });
      unreadPostRequest.once("error", rejectPromise);
    });

    void unreadPostResponsePromise.catch(() => undefined);
    unreadPostRequest.flushHeaders();

    await waitWithin(
      Promise.all([unreadPostContinuePromise, unreadPostRouteReady.promise]),
      10_000,
      "The unread POST route and 100-continue gate",
    );

    if (!unreadPostRouteSnapshot)
      throw new TypeError("The unread POST did not reach its real Express route");

    const { readableHighWaterMark: unreadPostReadableHighWaterMark, ...unreadPostRouteAtEntry } =
      unreadPostRouteSnapshot;

    assert.deepEqual(unreadPostRouteAtEntry, {
      method: "POST",
      path: unreadPostPath,
      contentLength: String(unreadPostBody.byteLength),
      complete: false,
      readableEnded: false,
      readableLength: 0,
      readZeroReturnedNull: true,
    });
    assert(
      unreadPostReadableHighWaterMark > unreadPostBody.byteLength,
      "The unread POST payload must fit below the actual native readable high-water mark",
    );

    unreadPostRequest.end(unreadPostBody);
    await waitWithin(
      Promise.all([unreadPostClientFinishedPromise, unreadPostBodyEofOffered.promise]),
      10_000,
      "The complete unread POST parser frontier",
    );

    if (!unreadPostEofSnapshot || !unreadPostServerRequest)
      throw new TypeError("The native request did not expose its complete buffered frontier");

    assert.deepEqual(unreadPostEofSnapshot, {
      complete: true,
      readableEnded: false,
      readableLength: unreadPostBody.byteLength,
      aborted: false,
    });
    assert.equal(unreadPostResponseArrivedBeforeRelease, false);
    assert.equal(unreadPostObserverErrors.length, 0);
    removeUnreadPostReadableObserver?.();
    removeUnreadPostReadableObserver = undefined;

    const heldResponsePromise = fetch(urlFor(origin, heldBackendPath)).then(async (response) => ({
      status: response.status,
      body: await response.text(),
    }));

    void heldResponsePromise.catch(() => undefined);

    await heldResponseStarted.promise;

    const closePromise = expressHost.close();
    /** @param {Awaited<ReturnType<typeof settle>>} outcome */
    const rememberCloseOutcome = (outcome) => {
      if (!heldResponseReleased) closeSettledBeforeHeldResponseRelease = true;
      unreadPostCloseSnapshot = {
        incomingEndObserved: unreadPostIncomingEndObserved,
        incomingClosed: unreadPostIncomingClosed,
        incomingSocketClosed: unreadPostIncomingSocketClosed,
        serverClosed: unreadPostServerClosed,
      };

      return outcome;
    };
    const closeOutcome = closePromise.then(
      () => rememberCloseOutcome({ status: "fulfilled" }),
      (cause) => rememberCloseOutcome({ status: "rejected", error: serializeError(cause) }),
    );
    const closeOutcomeAfterRetirement = closeOutcome.then((outcome) => {
      if (outcome.status === "rejected")
        throw new Error(
          `The cached Hosting close rejected after the unread POST: ${JSON.stringify(outcome.error)}`,
        );

      if (
        !unreadPostCloseSnapshot ||
        !unreadPostCloseSnapshot.incomingEndObserved ||
        !unreadPostCloseSnapshot.incomingClosed ||
        !unreadPostCloseSnapshot.incomingSocketClosed ||
        !unreadPostCloseSnapshot.serverClosed
      )
        throw new Error(
          `The cached Hosting close settled before unread POST transport retirement: ${JSON.stringify(
            unreadPostCloseSnapshot,
          )}`,
        );

      return outcome;
    });

    void closeOutcomeAfterRetirement.catch(() => undefined);
    const repeatedClosePromise = expressHost.close();

    assert.strictEqual(repeatedClosePromise, closePromise);
    assert.equal(expressHost.server.listening, false);

    const probeResult = nodeRequestAfterClose(origin, backendPath);
    const firstCloseObservation = await Promise.race([
      closeOutcome.then((outcome) => `close-settled-before-backend:${JSON.stringify(outcome)}`),
      probeResult.then((result) => `new-request-${result}`),
    ]);

    assert.equal(firstCloseObservation, "new-request-refused");

    heldResponseReleased = true;
    releaseHeldResponse();

    const heldResponse = await heldResponsePromise;

    removeUnreadPostReadableObserver?.();
    removeUnreadPostReadableObserver = undefined;
    unreadPostResponseReleased = true;
    unreadPostResponseRelease.resolve();

    await waitWithin(
      Promise.all([
        unreadPostResponsePromise,
        unreadPostIncomingEnded.promise,
        unreadPostIncomingClosedEvent.promise,
        unreadPostIncomingSocketClosedEvent.promise,
        unreadPostClientClosedEvent.promise,
        unreadPostClientSocketClosedEvent.promise,
        serverClosedPromise,
        closeOutcomeAfterRetirement,
      ]),
      10_000,
      "The complete unread POST body and transport retirement",
    );
    const unreadPostResponse = await unreadPostResponsePromise;
    const closeResult = await closeOutcome;

    if (!unreadPostCloseSnapshot)
      throw new TypeError("The Host close settlement did not retain its native transport frontier");

    const unreadPostClose = unreadPostCloseSnapshot;

    assert.deepEqual(unreadPostClose, {
      incomingEndObserved: true,
      incomingClosed: true,
      incomingSocketClosed: true,
      serverClosed: true,
    });

    if (!unreadPostServerRequest || !unreadPostRouteSnapshot || !unreadPostEofSnapshot)
      throw new TypeError("The unread POST lifecycle observations were not retained");

    const unreadPostIncoming = unreadPostServerRequest;
    const unreadPostRoute = unreadPostRouteSnapshot;
    const unreadPostEof = unreadPostEofSnapshot;

    assert.equal(heldResponse.status, 200);
    assert.equal(heldResponse.body, "held backend response completed");

    if (closeResult.status !== "fulfilled")
      throw new Error(
        `The native listener closed, but Hosting resource retirement rejected: ${JSON.stringify(
          closeResult,
        )}`,
      );

    assert.equal(closeSettledBeforeHeldResponseRelease, false);
    assert.equal(unreadPostIncomingEndObserved, true);
    assert.equal(unreadPostIncomingClosed, true);
    assert.equal(unreadPostIncomingAborted, false);
    assert.equal(unreadPostIncomingSocketClosed, true);
    assert.equal(unreadPostIncomingSocketCloseHadError, false);
    assert.equal(unreadPostClientClosed, true);
    assert.equal(unreadPostClientSocketClosed, true);
    assert.equal(unreadPostClientSocketCloseHadError, false);
    assert.equal(unreadPostIncoming.readableEnded, true);
    assert.equal(unreadPostIncoming.readableLength, 0);
    assert.equal(unreadPostIncoming.aborted, false);
    assert.equal(unreadPostObserverErrors.length, 0);
    assert.equal(unreadPostResponse.status, 200);
    assert.equal(unreadPostResponse.body, unreadPostResponseBody);
    unreadPostLifecycleCompleted = true;

    const postCloseApp = express();

    assert.throws(() => createExpressHostServer(resource, postCloseApp), TypeError);

    postCloseApp.get(postCloseBackendPath, (_request, response) => {
      response.status(200).type("text/plain").end(postCloseMarker);
    });

    postCloseControlServer = http.createServer(postCloseApp);
    const postCloseListeningPromise = once(postCloseControlServer, "listening");

    postCloseControlServer.listen(0, "127.0.0.1");
    await postCloseListeningPromise;

    const postCloseAddress = postCloseControlServer.address();

    if (!postCloseAddress || typeof postCloseAddress === "string")
      throw new TypeError("The post-close Express control did not bind an IPv4 TCP listener");

    const postCloseResponse = await fetch(
      urlFor(`http://127.0.0.1:${postCloseAddress.port}`, postCloseBackendPath),
    );
    const postCloseResponseBody = await postCloseResponse.text();

    assert.equal(postCloseResponse.status, 200);
    assert.equal(postCloseResponseBody, postCloseMarker);

    await closeServerWithCallback(postCloseControlServer);
    assert.equal(postCloseControlServer.listening, false);
    postCloseControlServer = undefined;

    hostErrorResource = await createTargetedHost(captured);

    if (hostErrorResource.kind !== "server")
      throw new TypeError("The second Node/fetch capture did not create a server resource");

    const hostErrorApp = express();
    /** @type {unknown} */
    let dispatchError;

    hostErrorHost = createExpressHostServer(hostErrorResource, hostErrorApp);
    hostErrorApp.use((cause, _request, response, next) => {
      dispatchError = cause;

      if (response.headersSent) {
        next(cause);
        return;
      }

      response.status(500).json({
        handledBy: "express-error-middleware",
        message: cause instanceof Error ? cause.message : String(cause),
        messages: collectErrorMessages(cause),
      });
    });

    const hostErrorServerClosedPromise = once(hostErrorHost.server, "close");

    void hostErrorServerClosedPromise.catch(() => undefined);
    const hostErrorListeningPromise = once(hostErrorHost.server, "listening");

    hostErrorHost.server.listen(0, "127.0.0.1");
    await hostErrorListeningPromise;

    const hostErrorAddress = hostErrorHost.server.address();

    if (!hostErrorAddress || typeof hostErrorAddress === "string")
      throw new TypeError("The Host-error Express server did not bind an IPv4 TCP listener");

    // A missing explicit port rejects the request supplier before it performs any fetch.
    const hostErrorResponse = await fetch(
      urlFor(`http://127.0.0.1:${hostErrorAddress.port}`, "/app/"),
      { headers: { accept: "text/html", [supplierControlHeader]: "http://127.0.0.1" } },
    );
    const hostErrorBody = await readFixtureJson("hosting-supplier-error", hostErrorResponse);

    assert.equal(hostErrorResponse.status, 500);
    assert.equal(hostErrorBody.handledBy, "express-error-middleware");
    assert(
      Array.isArray(hostErrorBody.messages) &&
        hostErrorBody.messages.includes(
          "The supplier control must use an exact loopback HTTP origin",
        ),
      "The Hosting supplier rejection must reach Express error middleware",
    );

    assert(dispatchError instanceof Error);
    const hostErrorClosePromise = hostErrorHost.close();

    assert.equal(hostErrorHost.close(), hostErrorClosePromise);
    const sameDispatchError = await hostErrorClosePromise.then(
      () => false,
      (cause) => cause === dispatchError,
    );

    assert.equal(sameDispatchError, true);
    const hostErrorCloseOutcome = await settle(hostErrorClosePromise);

    if (hostErrorCloseOutcome.status !== "rejected")
      throw new TypeError("The failed Host request did not retain its resource-close failure");

    assert.equal(hostErrorHost.server.listening, false);
    await hostErrorServerClosedPromise;
    assert(
      hostErrorCloseOutcome.error.messages.includes(
        "The supplier control must use an exact loopback HTTP origin",
      ),
      "Resource close must retain the original Host supplier rejection",
    );

    hostErrorHost = undefined;
    hostErrorResource = undefined;

    const incompleteUpload = await runIncompleteUploadProbe(captured);

    return {
      nodeVersion: process.version,
      executor: executorObservation,
      packageResolution,
      hostParserObservation,
      hostingVersion: hostingPackage.manifest.version,
      expressVersion: expressPackage.manifest.version,
      target,
      frontend: { status: frontendResponse.status, includesMarker: true },
      faultDocument,
      binary: {
        getStatus: binaryGet.status,
        getBytes: binaryGetBytes,
        headStatus: binaryHead.status,
        headContentLength: binaryHead.headers.get("content-length"),
        headBytes: 0,
      },
      backendBody: {
        status: backendResponse.status,
        body: backendBody.body,
        sameRequest: backendBody.sameRequest,
        sameResponse: backendBody.sameResponse,
        transferEncoding: backendBody.transferEncoding,
      },
      unreadPost: {
        method: unreadPostRoute.method,
        path: unreadPostRoute.path,
        contentLength: unreadPostRoute.contentLength,
        completeAtRouteEntry: unreadPostRoute.complete,
        readableEndedAtRouteEntry: unreadPostRoute.readableEnded,
        readableLengthAtRouteEntry: unreadPostRoute.readableLength,
        readableHighWaterMark: unreadPostRoute.readableHighWaterMark,
        readZeroReturnedNull: unreadPostRoute.readZeroReturnedNull,
        continueObserved: unreadPostContinueObserved,
        completeAtEofOffer: unreadPostEof.complete,
        readableEndedAtEofOffer: unreadPostEof.readableEnded,
        readableLengthAtEofOffer: unreadPostEof.readableLength,
        abortedAtEofOffer: unreadPostEof.aborted,
        expectedBodyLength: unreadPostBody.byteLength,
        responseStatus: unreadPostResponse.status,
        responseBody: unreadPostResponse.body,
        incomingEndObserved: unreadPostIncomingEndObserved,
        readableEndedAfterClose: unreadPostIncoming.readableEnded,
        readableLengthAfterClose: unreadPostIncoming.readableLength,
        abortedAfterClose: unreadPostIncoming.aborted,
        incomingClosed: unreadPostIncomingClosed,
        incomingAborted: unreadPostIncomingAborted,
        incomingSocketClosed: unreadPostIncomingSocketClosed,
        incomingSocketCloseHadError: unreadPostIncomingSocketCloseHadError,
        clientClosed: unreadPostClientClosed,
        clientSocketClosed: unreadPostClientSocketClosed,
        clientSocketCloseHadError: unreadPostClientSocketCloseHadError,
        serverClosed: unreadPostServerClosed,
        closeSnapshot: unreadPostClose,
        responseArrivedBeforeRelease: unreadPostResponseArrivedBeforeRelease,
        hostCloseStatus: closeResult.status,
      },
      backendError: {
        status: backendErrorResponse.status,
        handledBy: backendErrorBody.handledBy,
        message: backendErrorBody.message,
      },
      hostError: {
        sameDispatchError,
        status: hostErrorResponse.status,
        handledBy: hostErrorBody.handledBy,
        message: hostErrorBody.message,
        messages: hostErrorBody.messages,
        closeStatus: hostErrorCloseOutcome.status,
        closeMessages:
          hostErrorCloseOutcome.status === "rejected" ? hostErrorCloseOutcome.error.messages : [],
        nativeServerClosed: true,
      },
      close: {
        heldStatus: heldResponse.status,
        cachedClosePromise: repeatedClosePromise === closePromise,
        settledBeforeRelease: closeSettledBeforeHeldResponseRelease,
        status: closeResult.status,
        nativeServerClosed: true,
      },
      incompleteUpload,
      postClose: {
        rejectedResource: true,
        status: postCloseResponse.status,
        body: postCloseResponseBody,
      },
    };
  } finally {
    removeUnreadPostReadableObserver?.();
    unreadPostResponseReleased = true;
    unreadPostResponseRelease.resolve();
    releaseHeldResponse?.();

    if (
      unreadPostClientRequest &&
      !unreadPostClientRequest.writableFinished &&
      !unreadPostClientRequest.destroyed
    )
      unreadPostClientRequest.destroy();

    if (
      unreadPostLifecycleStarted &&
      !unreadPostLifecycleCompleted &&
      unreadPostServerRequest &&
      !unreadPostServerRequest.destroyed
    ) {
      try {
        unreadPostServerRequest.destroy();
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ unreadPostIncomingCleanup: serializeError(cause) })}\n`,
        );
      }
    }

    if (
      unreadPostLifecycleStarted &&
      !unreadPostLifecycleCompleted &&
      unreadPostClientSocket &&
      !unreadPostClientSocket.destroyed
    )
      unreadPostClientSocket.destroy();

    if (unreadPostLifecycleStarted && !unreadPostLifecycleCompleted) {
      /** @type {Promise<void>[]} */
      const unreadPostPhysicalCleanup = [];

      if (unreadPostClientRequest)
        unreadPostPhysicalCleanup.push(unreadPostClientClosedEvent.promise);

      if (unreadPostClientSocket)
        unreadPostPhysicalCleanup.push(unreadPostClientSocketClosedEvent.promise);

      if (unreadPostServerRequest) {
        unreadPostPhysicalCleanup.push(
          unreadPostIncomingClosedEvent.promise,
          unreadPostIncomingSocketClosedEvent.promise,
        );
      }

      if (unreadPostPhysicalCleanup.length > 0) {
        try {
          await waitWithin(
            Promise.all(unreadPostPhysicalCleanup),
            5_000,
            "Unread POST physical failure cleanup",
          );
        } catch (cause) {
          process.stderr.write(
            `${JSON.stringify({ unreadPostPhysicalCleanup: serializeError(cause) })}\n`,
          );
        }
      }
    }

    if (unreadPostLifecycleStarted && !unreadPostLifecycleCompleted && expressHost) {
      try {
        await waitWithin(expressHost.close(), 10_000, "Unread POST Host failure cleanup");
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ unreadPostHostCleanup: serializeError(cause) })}\n`,
        );

        try {
          expressHost.server.closeAllConnections();
        } catch (forcedCloseFailure) {
          process.stderr.write(
            `${JSON.stringify({ unreadPostForcedSocketCleanup: serializeError(forcedCloseFailure) })}\n`,
          );
        }

        try {
          await waitWithin(expressHost.close(), 5_000, "Unread POST forced Host cleanup");
        } catch (forcedCloseFailure) {
          process.stderr.write(
            `${JSON.stringify({ unreadPostForcedHostCleanup: serializeError(forcedCloseFailure) })}\n`,
          );
        }
      }
    }

    if (postCloseControlServer) {
      try {
        await closeServerWithCallback(postCloseControlServer);
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ postCloseControlCleanup: serializeError(cause) })}\n`,
        );
      }
    }

    if (hostErrorHost) {
      try {
        await hostErrorHost.close();
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ hostErrorCleanupClose: serializeError(cause) })}\n`,
        );
      }
    } else if (hostErrorResource) {
      try {
        await hostErrorResource.close();
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ hostErrorCleanupClose: serializeError(cause) })}\n`,
        );
      }
    }

    if (
      unreadPostLifecycleStarted &&
      !unreadPostLifecycleCompleted &&
      unreadPostServerClosedPromise
    ) {
      try {
        await waitWithin(
          unreadPostServerClosedPromise,
          5_000,
          "Unread POST server failure cleanup",
        );
      } catch (cause) {
        process.stderr.write(
          `${JSON.stringify({ unreadPostServerCleanup: serializeError(cause) })}\n`,
        );
      }
    }

    if (!supplierResourceCloseHandled) {
      try {
        const close = resource.close();

        if (unreadPostLifecycleStarted && !unreadPostLifecycleCompleted)
          await waitWithin(close, 5_000, "Unread POST resource failure cleanup");
        else await close;
      } catch (cause) {
        process.stderr.write(`${JSON.stringify({ cleanupClose: serializeError(cause) })}\n`);
      }
    }
  }
}

run()
  .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
  .catch((cause) => {
    process.stderr.write(`${JSON.stringify({ fixtureFailure: serializeError(cause) }, null, 2)}\n`);
    process.exitCode = 1;
  });
