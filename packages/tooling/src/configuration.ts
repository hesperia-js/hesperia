import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { snapshotProductionTarget, type ProductionTargetV1 } from "@hesperia/hosting";
import { canonicalizeMountURL } from "@hesperia/hosting/internal";
import { normalizeChannelProjectDefaults, type ChannelProjectDefaults } from "hesperia/runtime";
import type {
  BrowserResolutionOverrides,
  ProjectResolutionOverrides,
} from "@hesperia/compiler/tooling";
import type { Plugin } from "./plugins.ts";
import { projectPublicValues, type PublicValue } from "./public-values.ts";
import { isMissingFile, isNonArrayObject } from "./utils.ts";

/** Linter selected for the CLI check command. */
export type ProjectLintEngine = "oxlint" | "eslint";

/** Optional project fallbacks for channel sends. */
export type ChannelProjectConfiguration = Readonly<Partial<ChannelProjectDefaults>>;

/** Settings authored in exactly one TypeScript or JSON project configuration file. */
export interface ProjectConfigurationInput<
  Plugins extends readonly Plugin<any>[] = readonly Plugin<any>[],
> {
  /** Permit the explicit unsafe HTML primitive. */
  readonly allowUnsafeHTML?: boolean;
  /** Permit the explicit unsafe embedded document component in this project. */
  readonly allowUnsafeEmbed?: boolean;
  /** Path-only default mount used by standalone serving; defaults to `/`. */
  readonly mountURL?: string;
  /** Explicit deployment target; omission retains the current browser build. */
  readonly target?: ProductionTargetV1;
  /** Server-only module specifier for dataBindingForRequest; absent by default. */
  readonly serverDataBinding?: string;
  /** Channel send fallbacks captured into compiled project policy. */
  readonly channels?: ChannelProjectConfiguration;
  /** Exact browser import replacements. */
  readonly resolutionOverrides?: ProjectResolutionOverrides;
  /** Plugin instances invoked in this order. TypeScript configuration only. */
  readonly plugins?: Plugins;
  /** Explicit fixed values copied into `hesperia/config/public` during a build. */
  readonly public?: Readonly<Record<string, PublicValue>>;
  /** Linter for check commands. Omit to use Oxlint. */
  readonly lint?: { readonly engine?: ProjectLintEngine };
}

/** Preserve the types of heterogeneous plugin instances in a TypeScript configuration. */
export function defineConfig<const Plugins extends readonly Plugin<any>[]>(
  configuration: ProjectConfigurationInput<Plugins>,
): ProjectConfigurationInput<Plugins> {
  return configuration;
}

/** Resolved project inputs used by checking, generation, and the build record. */
export interface ProjectConfiguration {
  /** Permit the explicit unsafe HTML primitive; browser enforcement and warnings still apply. */
  readonly allowUnsafeHTML: boolean;
  /** Permit embedded documents only for roots started from this project's compiled definitions. */
  readonly allowUnsafeEmbed?: boolean;
  /** Canonical path-only default mount used by standalone serving. */
  readonly mountURL: string;
  /** Frozen deployment declaration, when explicitly authored. */
  readonly target?: ProductionTargetV1;
  /** Captured server supplier module specifier, without loading the module. */
  readonly serverDataBinding?: string;
  /** Immutable channel fallbacks, including built-ins for omitted settings. */
  readonly channelDefaults: ChannelProjectDefaults;
  /** Exact browser import names mapped to packages or project-config-relative modules. */
  readonly resolutionOverrides: ProjectResolutionOverrides;
  /** Configured plugin instances, kept in the project process. */
  readonly plugins?: readonly Plugin<any>[];
  /** Validated, fixed public values. */
  readonly public?: Readonly<Record<string, PublicValue>>;
  /** Validated linter choice when explicitly configured. */
  readonly lintEngine?: ProjectLintEngine;
}

interface ProjectConfigurationPathObservation {
  readonly filename: string;
  readonly status: "missing" | "non-file" | "file";
  readonly realpath?: string;
}

interface CapturedProjectConfigurationText {
  readonly filename: string;
  readonly bytesBase64: string;
}

interface ProjectConfigurationSourceCapture {
  readonly root: string;
  readonly candidates: readonly ProjectConfigurationPathObservation[];
  readonly source?: CapturedProjectConfigurationText;
}

const loadedTypeScript = new Map<string, Uint8Array>();
const configurationSourceCaptures = new WeakMap<
  ProjectConfiguration,
  ProjectConfigurationSourceCapture
>();

/** @internal Verify the original configuration paths and bytes before returning a development build. */
export async function verifyProjectConfigurationSourceCapture(
  configuration: ProjectConfiguration,
  root: string,
): Promise<boolean> {
  const capture = configurationSourceCaptures.get(configuration);

  if (!capture || capture.root !== resolve(root)) return false;

  try {
    if (!(await configurationPathsMatch(capture.candidates))) return false;
    if (!capture.source) return true;

    const currentBytes = await readFile(capture.source.filename);

    return (
      currentBytes.toString("base64") === capture.source.bytesBase64 &&
      (await configurationPathsMatch(capture.candidates))
    );
  } catch (error) {
    if (isMissingFile(error)) return false;

    throw error;
  }
}

/** Read exactly one optional project file in its project-root Bun process. */
export async function readConfiguration(root: string): Promise<ProjectConfiguration> {
  root = resolve(root);
  const jsonFile = resolve(root, "hesperia.config.json");
  const tsFile = resolve(root, "hesperia.config.ts");
  const candidates = Object.freeze(
    await Promise.all([observeConfigurationPath(jsonFile), observeConfigurationPath(tsFile)]),
  );
  const jsonPresent = candidates[0].status === "file";
  const tsPresent = candidates[1].status === "file";

  if (jsonPresent && tsPresent)
    throw new TypeError("Use either hesperia.config.ts or hesperia.config.json, not both");

  if (!jsonPresent && !tsPresent) {
    const configuration = Object.freeze({
      allowUnsafeHTML: false,
      allowUnsafeEmbed: false,
      mountURL: "/",
      channelDefaults: normalizeChannelProjectDefaults(),
      resolutionOverrides: { browser: {} },
    });

    configurationSourceCaptures.set(configuration, Object.freeze({ root, candidates }));
    return configuration;
  }

  if (tsPresent && process.cwd() !== root)
    throw new Error("hesperia.config.ts must run in a Bun process started from the project root");

  const filename = jsonPresent ? jsonFile : tsFile;
  const bytes = await readFile(filename);
  const source = bytes.toString("utf8");
  let value: unknown;

  if (jsonPresent) value = JSON.parse(source);
  else {
    const previous = loadedTypeScript.get(tsFile);

    if (previous && !sameBytes(previous, bytes))
      throw new Error("hesperia.config.ts changed; restart the project Bun command to load it");

    if (!previous) loadedTypeScript.set(tsFile, Uint8Array.from(bytes));

    const module = await import(pathToFileURL(tsFile).href);
    value = module.default;
  }

  if (!(await configurationPathsMatch(candidates)) || !sameBytes(bytes, await readFile(filename)))
    throw new Error("The project configuration changed while its source was being read");

  if (!isNonArrayObject(value))
    throw new TypeError("Hesperia project configuration must contain an object");

  const targetDescriptor = Reflect.getOwnPropertyDescriptor(value, "target");
  let target: ProductionTargetV1 | undefined;

  if (targetDescriptor) {
    const filename = jsonPresent ? jsonFile : tsFile;

    if (!("value" in targetDescriptor))
      throw new TypeError(
        `Invalid production target in ${filename}: target must be an own data property`,
      );

    try {
      target = snapshotProductionTarget(targetDescriptor.value);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);

      throw new TypeError(`Invalid production target in ${filename}: ${reason}`, { cause });
    }
  }

  const supplierDescriptor = Reflect.getOwnPropertyDescriptor(value, "serverDataBinding");
  let serverDataBinding: string | undefined;

  if (supplierDescriptor) {
    const filename = jsonPresent ? jsonFile : tsFile;

    if (!("value" in supplierDescriptor))
      throw new TypeError(`serverDataBinding in ${filename} must be an own data property`);

    const specifier: unknown = supplierDescriptor.value;

    if (specifier !== undefined) {
      if (typeof specifier !== "string" || !specifier.trim() || specifier.includes("\0"))
        throw new TypeError(`serverDataBinding in ${filename} must be a nonempty module specifier`);

      serverDataBinding = specifier;
    }
  }

  const lintEngine = readLintEngine(value, filename);

  let channelDefaults: ChannelProjectDefaults;

  try {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, "channels");

    if (descriptor && !("value" in descriptor))
      throw new TypeError("channels must be an own data property");

    channelDefaults = normalizeChannelProjectDefaults(descriptor?.value);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const filename = jsonPresent ? jsonFile : tsFile;

    throw new TypeError(`Invalid channels configuration in ${filename}: ${reason}`, { cause });
  }

  const entries: [string, unknown][] = [];

  for (const name of Reflect.ownKeys(value)) {
    if (
      typeof name === "string" &&
      name !== "serverDataBinding" &&
      name !== "target" &&
      name !== "lint" &&
      name !== "channels"
    ) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, name);

      if (descriptor?.enumerable) entries.push([name, Reflect.get(value, name)]);
    }
  }
  let mountURL = "/";

  for (const [name, setting] of entries) {
    if (
      name !== "allowUnsafeHTML" &&
      name !== "allowUnsafeEmbed" &&
      name !== "mountURL" &&
      name !== "resolutionOverrides" &&
      name !== "plugins" &&
      name !== "public"
    )
      throw new TypeError(`Unknown Hesperia configuration option: ${name}`);

    if (name === "allowUnsafeHTML" || name === "allowUnsafeEmbed") {
      if (typeof setting !== "boolean") throw new TypeError(`${name} must be a boolean`);

      continue;
    }

    if (name === "mountURL") {
      if (typeof setting !== "string") throw new TypeError("mountURL must be a string");

      mountURL = canonicalizeMountURL(setting);
    } else if (name === "resolutionOverrides") validateResolutionOverrides(setting);
    else if (name === "public") projectPublicValues(setting);
    else {
      if (jsonPresent) throw new TypeError("plugins require hesperia.config.ts");

      validatePlugins(setting);
    }
  }

  const overrides =
    typeof (value as { resolutionOverrides?: unknown }).resolutionOverrides === "object" &&
    (value as { resolutionOverrides?: unknown }).resolutionOverrides !== null &&
    !Array.isArray((value as { resolutionOverrides?: unknown }).resolutionOverrides)
      ? ((value as { resolutionOverrides?: { browser?: BrowserResolutionOverrides } })
          .resolutionOverrides?.browser ?? {})
      : {};
  const plugins = (value as { plugins?: readonly Plugin<any>[] }).plugins;
  const publicValues = Object.hasOwn(value, "public")
    ? projectPublicValues((value as { public?: unknown }).public).values
    : undefined;
  const configuration = Object.freeze({
    allowUnsafeHTML: (value as { allowUnsafeHTML?: boolean }).allowUnsafeHTML ?? false,
    allowUnsafeEmbed: (value as { allowUnsafeEmbed?: boolean }).allowUnsafeEmbed ?? false,
    mountURL,
    channelDefaults,
    ...(target ? { target } : {}),
    ...(serverDataBinding === undefined ? {} : { serverDataBinding }),
    resolutionOverrides: { browser: Object.freeze({ ...overrides }) },
    ...(plugins ? { plugins: Object.freeze([...plugins]) } : {}),
    ...(publicValues ? { public: publicValues } : {}),
    ...(lintEngine === undefined ? {} : { lintEngine }),
  });

  configurationSourceCaptures.set(
    configuration,
    Object.freeze({
      root,
      candidates,
      source: Object.freeze({
        filename,
        bytesBase64: bytes.toString("base64"),
      }),
    }),
  );

  return configuration;
}

async function observeConfigurationPath(
  filename: string,
): Promise<ProjectConfigurationPathObservation> {
  try {
    const info = await stat(filename);

    return Object.freeze({
      filename,
      status: info.isFile() ? "file" : "non-file",
      realpath: await realpath(filename),
    });
  } catch (error) {
    if (isMissingFile(error)) return Object.freeze({ filename, status: "missing" });

    throw error;
  }
}

async function configurationPathsMatch(
  candidates: readonly ProjectConfigurationPathObservation[],
): Promise<boolean> {
  const current = await Promise.all(
    candidates.map((item) => observeConfigurationPath(item.filename)),
  );

  return JSON.stringify(current) === JSON.stringify(candidates);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

function readLintEngine(value: object, filename: string): ProjectLintEngine | undefined {
  const lint = Reflect.getOwnPropertyDescriptor(value, "lint");

  if (!lint) return undefined;

  if (!("value" in lint)) throw new TypeError(`lint in ${filename} must be an own data property`);

  const settings: unknown = lint.value;

  if (settings === undefined) return undefined;

  if (!isNonArrayObject(settings))
    throw new TypeError(`lint in ${filename} must be a plain object`);

  const prototype = Reflect.getPrototypeOf(settings);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError(`lint in ${filename} must be a plain object`);

  const unknownKey = Reflect.ownKeys(settings).find((key) => key !== "engine");

  if (unknownKey !== undefined)
    throw new TypeError(`Unknown lint option ${String(unknownKey)} in ${filename}`);

  const engine = Reflect.getOwnPropertyDescriptor(settings, "engine");

  if (!engine) return undefined;

  if (!("value" in engine))
    throw new TypeError(`lint.engine in ${filename} must be an own data property`);

  const selected: unknown = engine.value;

  if (selected !== undefined && selected !== "oxlint" && selected !== "eslint")
    throw new TypeError(`lint.engine in ${filename} must be "oxlint" or "eslint"`);

  return selected;
}

function validatePlugins(value: unknown): asserts value is readonly Plugin<any>[] {
  if (!Array.isArray(value)) throw new TypeError("plugins must be an array of plugin instances");

  const importTypes = new Set(["string", "json", "html", "svg", "image", "audio", "video", "css"]);

  for (const item of value) {
    if (item === null || typeof item !== "object" || typeof item.name !== "string" || !item.name)
      throw new TypeError("Each plugin must have a nonempty name");

    if (item.dependsOn !== undefined) {
      if (!Array.isArray(item.dependsOn))
        throw new TypeError(`Plugin ${item.name} dependsOn must be an array of plugin names`);

      if (item.dependsOn.some((name: unknown) => typeof name !== "string" || !name))
        throw new TypeError(`Plugin ${item.name} dependsOn must contain nonempty plugin names`);
    }

    for (const hook of [
      "transformSource",
      "generateStyles",
      "transformCss",
      "analyzeProject",
    ] as const)
      if (item[hook] !== undefined && typeof item[hook] !== "function")
        throw new TypeError(`Plugin ${item.name} ${hook} must be a function`);

    if (item.projectSources !== undefined) {
      if (!Array.isArray(item.projectSources))
        throw new TypeError(`Plugin ${item.name} projectSources must be an array of filenames`);

      if (
        item.projectSources.some((filename: unknown) => typeof filename !== "string" || !filename)
      )
        throw new TypeError(`Plugin ${item.name} projectSources must contain nonempty filenames`);
    }

    if (item.projectDeclarations !== undefined) {
      if (!Array.isArray(item.projectDeclarations))
        throw new TypeError(`Plugin ${item.name} projectDeclarations must be an array`);

      for (const declaration of item.projectDeclarations) {
        if (
          !declaration ||
          typeof declaration !== "object" ||
          typeof declaration.id !== "string" ||
          !declaration.id ||
          !(
            (typeof declaration.code === "string" && declaration.resolveCode === undefined) ||
            (declaration.code === undefined && typeof declaration.resolveCode === "function")
          )
        )
          throw new TypeError(
            `Plugin ${item.name} projectDeclarations must contain IDs and exactly one of code or resolveCode`,
          );
      }
    }

    if (item.importTypes !== undefined) {
      if (
        item.importTypes === null ||
        typeof item.importTypes !== "object" ||
        Array.isArray(item.importTypes)
      )
        throw new TypeError(`Plugin ${item.name} importTypes must be an object`);

      for (const [name, handler] of Object.entries(item.importTypes)) {
        if (!name || importTypes.has(name) || name.includes("/"))
          throw new TypeError(`Duplicate or built-in import type: ${name}`);

        if (typeof handler !== "function")
          throw new TypeError(`Plugin ${item.name} import type ${name} must be a function`);

        importTypes.add(name);
      }
    }
  }
}

function validateResolutionOverrides(value: unknown): void {
  if (!isNonArrayObject(value)) throw new TypeError("resolutionOverrides must contain an object");

  const browser = (value as { browser?: unknown }).browser;

  if (browser === undefined) throw new TypeError("resolutionOverrides.browser is required");

  if (!isNonArrayObject(browser))
    throw new TypeError("resolutionOverrides.browser must contain an object");

  for (const [specifier, target] of Object.entries(browser)) {
    if (
      !specifier ||
      specifier.startsWith("/") ||
      specifier.includes("\\") ||
      specifier.includes("*")
    )
      throw new TypeError(`Invalid browser resolution override import name: ${specifier}`);

    if (
      typeof target !== "string" ||
      !target ||
      target.includes("\\") ||
      (target.startsWith(".") && !target.startsWith("./") && !target.startsWith("../")) ||
      target.startsWith("/")
    )
      throw new TypeError(
        `Browser resolution override target for ${specifier} must name a module specifier`,
      );

    if (target.startsWith("./") || target.startsWith("../")) {
      let decoded: string;

      try {
        decoded = decodeURIComponent(target);
      } catch {
        throw new TypeError(`Invalid browser resolution override target for ${specifier}`);
      }

      if (/%2f|%5c/iu.test(target) || decoded.includes("\\"))
        throw new TypeError(`Invalid browser resolution override target for ${specifier}`);
    }
  }
}
