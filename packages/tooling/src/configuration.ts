import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { snapshotProductionTarget, type ProductionTargetV1 } from "@hesperia/hosting";
import {
  canonicalizeMountURL,
  captureRegenerationBuildSettingsV2,
} from "@hesperia/hosting/internal";
import type { Route } from "hesperia/routing";
import {
  normalizeChannelProjectDefaults,
  type ChannelProjectDefaults,
  type FreshnessChoice,
  type ResolvedInvalidationBudgets,
} from "hesperia/runtime";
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
  /** Runtime requested by development preparation; omission defaults to `"bun"`. */
  readonly developmentRuntime?: "bun" | "deployment";
  /** Explicit deployment declaration; omission is retained for checking, editors and development. */
  readonly target?: ProductionTargetV1;
  /** Channel send fallbacks captured into compiled project policy. */
  readonly channels?: ChannelProjectConfiguration;
  /** Project-wide invalidation durations in milliseconds; omitted fields use framework defaults. */
  readonly invalidation?: Readonly<Partial<ResolvedInvalidationBudgets>>;
  /** Per-field regeneration defaults; omitted fields use the framework values. */
  readonly regeneration?: Route.RegenerationSettings;
  /** Default freshness for static output; omission uses `"revoke"`. */
  readonly freshness?: "revoke" | "retain";
  /** Positive finite retention limit in milliseconds, also available to explicit retain requests. */
  readonly staleRetentionMs?: number;
  /** Server-only module specifier exporting dataBindingForRequest; no supplier is selected by default. */
  readonly serverDataBinding?: string;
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
  /** Normalized runtime declaration; compatibility is resolved during development preparation. */
  readonly developmentRuntime: "bun" | "deployment";
  /** Fresh frozen deployment declaration when authored; absence supplies no default target. */
  readonly target?: ProductionTargetV1;
  /** Immutable resolved channel fallbacks, including built-ins for omitted settings. */
  readonly channelDefaults: ChannelProjectDefaults;
  /** Frozen invalidation durations supplied by the configuration reader. */
  readonly invalidationBudgets?: ResolvedInvalidationBudgets;
  /** Captured authored regeneration fields; missing fields have not been resolved here. */
  readonly regeneration?: Route.RegenerationSettings;
  /** Authored project freshness default, retained before a page supplies its applicable limit. */
  readonly freshness?: "revoke" | "retain";
  /** Resolved project choice when its applicable finite limit is already available. */
  readonly invalidationFreshness?: FreshnessChoice;
  /** Captured retention limit, including when the default freshness is revoke. */
  readonly staleRetentionMs?: number;
  /** Captured private supplier module specifier, resolved by the selected server producer. */
  readonly serverDataBinding?: string;
  /** Exact browser import names mapped to packages or project-config-relative modules. */
  readonly resolutionOverrides: ProjectResolutionOverrides;
  /** Configured plugin instances, kept in the project process. */
  readonly plugins?: readonly Plugin<any>[];
  /** Validated, fixed public values. */
  readonly public?: Readonly<Record<string, PublicValue>>;
  /** Validated linter choice when explicitly configured. */
  readonly lintEngine?: ProjectLintEngine;
}

interface LoadedTypeScriptConfiguration {
  readonly sourceDigest: string;
  readonly bytes: Uint8Array;
}

export interface ProjectConfigurationPathObservationV1 {
  readonly filename: string;
  readonly status: "missing" | "non-file" | "file";
  readonly realpath?: string;
}

/** Bytes and import observations retained for one exact normalized configuration object. */
export interface ProjectConfigurationSourceCaptureV1 {
  readonly version: 1;
  readonly root: string;
  readonly candidates: readonly ProjectConfigurationPathObservationV1[];
  readonly kind: "default" | "json" | "typescript";
  readonly filename?: string;
  readonly source?: string;
  readonly sourceDigest?: string;
  readonly bytesBase64?: string;
  readonly invalidationPolicy: ProjectInvalidationPolicyResolutionV1;
  /** Version of the validator that captured the author settings. */
  readonly regenerationCaptureVersion: 2;
  /** Locally captured author settings, or an unavailable source observation. */
  readonly regeneration:
    | { readonly kind: "absent" }
    | { readonly kind: "present"; readonly value: Route.RegenerationSettings }
    | { readonly kind: "unavailable" };
  readonly importObservation?: {
    readonly url: string;
    readonly firstReadByProjectGuard: boolean;
    readonly bytesUnchangedAfterImport: boolean;
    readonly evaluatedModuleBytes: "unobserved";
    readonly transitiveImportGraph: "not-captured";
  };
}

/** @internal Snapshot of the own policy data read during guarded configuration evaluation. */
export interface ProjectInvalidationPolicyResolutionV1 {
  readonly version: 1;
  readonly authored: {
    readonly invalidation: Readonly<Partial<ResolvedInvalidationBudgets>>;
    readonly freshness: "revoke" | "retain" | null;
    readonly staleRetentionMs?: number;
  };
  readonly resolved: {
    readonly invalidationBudgets: ResolvedInvalidationBudgets;
    readonly freshness?: "revoke" | "retain";
    readonly invalidationFreshness?: FreshnessChoice;
    readonly staleRetentionMs?: number;
  };
}

const invalidationBudgetDefaults: ResolvedInvalidationBudgets = Object.freeze({
  initialDeadlineMs: 30_000,
  recoveryAttemptMs: 30_000,
  recoveryAdmissionRetentionMs: 86_400_000,
  latestLookupGraceMs: 3_600_000,
});

function ownPolicyData(value: object, name: string, label = name): unknown {
  const descriptor = Reflect.getOwnPropertyDescriptor(value, name);

  if (descriptor && !("value" in descriptor))
    throw new TypeError(`${label} must be an own data property`);

  return descriptor?.value;
}

function resolveInvalidationPolicy(value: object): ProjectInvalidationPolicyResolutionV1 {
  const setting = ownPolicyData(value, "invalidation");
  const freshness = ownPolicyData(value, "freshness");
  const staleRetentionMs = ownPolicyData(value, "staleRetentionMs");
  const authored: Partial<ResolvedInvalidationBudgets> = {};

  if (freshness !== undefined && freshness !== "revoke" && freshness !== "retain")
    throw new TypeError('freshness must be "revoke" or "retain"');

  if (
    staleRetentionMs !== undefined &&
    (typeof staleRetentionMs !== "number" ||
      !Number.isSafeInteger(staleRetentionMs) ||
      staleRetentionMs < 1)
  )
    throw new TypeError("staleRetentionMs must be a positive safe integer in milliseconds");

  if (setting !== undefined) {
    if (!isNonArrayObject(setting)) throw new TypeError("invalidation must contain an object");

    for (const key of Reflect.ownKeys(setting)) {
      if (typeof key !== "string" || !Object.hasOwn(invalidationBudgetDefaults, key))
        throw new TypeError("Unknown invalidation setting: " + String(key));

      const name = key as keyof ResolvedInvalidationBudgets;
      const duration = ownPolicyData(setting, name, "invalidation." + name);

      if (duration === undefined) continue;

      const minimum = name === "latestLookupGraceMs" ? 0 : 1;

      if (typeof duration !== "number" || !Number.isSafeInteger(duration) || duration < minimum)
        throw new TypeError(
          `invalidation.${name} must be a safe integer of at least ${minimum} milliseconds`,
        );

      Object.defineProperty(authored, name, {
        value: duration === 0 ? 0 : duration,
        enumerable: true,
      });
    }
  }

  return Object.freeze({
    version: 1,
    authored: Object.freeze({
      invalidation: Object.freeze(authored),
      freshness: freshness ?? null,
      ...(staleRetentionMs === undefined ? {} : { staleRetentionMs }),
    }),
    resolved: Object.freeze({
      invalidationBudgets: Object.freeze({ ...invalidationBudgetDefaults, ...authored }),
      ...(freshness === undefined ? {} : { freshness }),
      ...(freshness === "retain" && staleRetentionMs === undefined
        ? {}
        : {
            invalidationFreshness:
              freshness === "retain"
                ? Object.freeze({
                    mode: "retain-old",
                    finiteStaleWindowMs: staleRetentionMs as number,
                  })
                : Object.freeze({ mode: "revoke" }),
          }),
      ...(staleRetentionMs === undefined ? {} : { staleRetentionMs }),
    }),
  });
}

const loadedTypeScript = new Map<string, LoadedTypeScriptConfiguration>();
const configurationSourceCaptures = new WeakMap<
  ProjectConfiguration,
  ProjectConfigurationSourceCaptureV1
>();

/** @internal Read the source bytes associated with this exact normalized object. */
export function projectConfigurationSourceCapture(
  configuration: ProjectConfiguration,
): ProjectConfigurationSourceCaptureV1 | undefined {
  return configurationSourceCaptures.get(configuration);
}

/** @internal Verify the original bytes and path observations without replacing their capture. */
export async function verifyProjectConfigurationSourceCapture(
  configuration: ProjectConfiguration,
  root: string,
): Promise<boolean> {
  const capture = configurationSourceCaptures.get(configuration);

  if (!capture || capture.root !== resolve(root)) return false;

  const currentCandidates = await Promise.all(
    capture.candidates.map((item) => observeConfigurationPath(item.filename)),
  );

  if (JSON.stringify(currentCandidates) !== JSON.stringify(capture.candidates)) return false;

  if (capture.filename === undefined) return capture.kind === "default";

  if (capture.bytesBase64 === undefined || capture.sourceDigest === undefined) return false;

  try {
    const currentBytes = await readFile(capture.filename);

    return (
      Buffer.from(currentBytes).toString("base64") === capture.bytesBase64 &&
      digestBytes(currentBytes) === capture.sourceDigest
    );
  } catch (error) {
    if (isMissingFile(error)) return false;

    throw error;
  }
}

/**
 * Read exactly one optional project file in its project-root Bun process.
 *
 * Read development runtime, target, channel and supplier settings from own data properties
 * before other setting getters run.
 * Omitted development runtime defaults to `"bun"`. An omitted target remains absent, and
 * omitted channel settings resolve to the built-in pair.
 * Recognized runtime and target declarations do not establish availability.
 *
 * @throws {TypeError} The returned promise rejects for malformed captured settings or accessors.
 */
export async function readConfiguration(root: string): Promise<ProjectConfiguration> {
  root = resolve(root);
  const jsonFile = resolve(root, "hesperia.config.json");
  const tsFile = resolve(root, "hesperia.config.ts");
  const candidates = Object.freeze(
    await Promise.all([observeConfigurationPath(jsonFile), observeConfigurationPath(tsFile)]),
  );
  const jsonPresent = candidates[0]!.status === "file";
  const tsPresent = candidates[1]!.status === "file";

  if (jsonPresent && tsPresent)
    throw new TypeError("Use either hesperia.config.ts or hesperia.config.json, not both");

  if (!jsonPresent && !tsPresent) {
    const invalidationPolicy = resolveInvalidationPolicy({});
    const regenerationCapture = captureRegenerationBuildSettingsV2({});
    const configuration = Object.freeze({
      allowUnsafeHTML: false,
      allowUnsafeEmbed: false,
      mountURL: "/",
      developmentRuntime: "bun",
      channelDefaults: normalizeChannelProjectDefaults(),
      ...invalidationPolicy.resolved,
      resolutionOverrides: { browser: {} },
    });
    configurationSourceCaptures.set(
      configuration,
      Object.freeze({
        version: 1,
        root,
        candidates,
        kind: "default",
        invalidationPolicy,
        regenerationCaptureVersion: regenerationCapture.version,
        regeneration: Object.freeze({
          kind: candidates.every((candidate) => candidate.status === "missing")
            ? ("absent" as const)
            : ("unavailable" as const),
        }),
      }),
    );

    return configuration;
  }

  let value: unknown;
  let sourceCapture: Omit<
    ProjectConfigurationSourceCaptureV1,
    "invalidationPolicy" | "regeneration" | "regenerationCaptureVersion"
  >;

  if (jsonPresent) {
    const bytes = await readFile(jsonFile);
    const source = bytes.toString("utf8");
    const candidatesAfterRead = await Promise.all(
      candidates.map((item) => observeConfigurationPath(item.filename)),
    );
    const bytesAfterRead = await readFile(jsonFile);

    if (
      JSON.stringify(candidatesAfterRead) !== JSON.stringify(candidates) ||
      !sameBytes(bytes, bytesAfterRead)
    )
      throw new Error("hesperia.config.json changed while its bytes were being captured");

    value = JSON.parse(source);
    sourceCapture = Object.freeze({
      version: 1,
      root,
      candidates,
      kind: "json",
      filename: jsonFile,
      source,
      sourceDigest: digestBytes(bytes),
      bytesBase64: Buffer.from(bytes).toString("base64"),
    });
  } else {
    if (process.cwd() !== root)
      throw new Error("hesperia.config.ts must run in a Bun process started from the project root");

    const bytes = await readFile(tsFile);
    const source = bytes.toString("utf8");
    const digest = digestBytes(bytes);
    const previous = loadedTypeScript.get(tsFile);

    if (
      previous &&
      (previous.sourceDigest !== digest ||
        previous.bytes.byteLength !== bytes.byteLength ||
        previous.bytes.some((value, index) => value !== bytes[index]))
    )
      throw new Error("hesperia.config.ts changed; restart the project Bun command to load it");

    if (!previous)
      loadedTypeScript.set(tsFile, {
        sourceDigest: digest,
        bytes: Uint8Array.from(bytes),
      });

    const url = pathToFileURL(tsFile).href;
    const module = await import(url);
    const afterImport = await readFile(tsFile);
    const bytesUnchangedAfterImport =
      bytes.byteLength === afterImport.byteLength &&
      bytes.every((value, index) => value === afterImport[index]);

    if (!bytesUnchangedAfterImport)
      throw new Error("hesperia.config.ts changed while its module was being loaded");

    const candidatesAfterImport = await Promise.all(
      candidates.map((item) => observeConfigurationPath(item.filename)),
    );

    if (JSON.stringify(candidatesAfterImport) !== JSON.stringify(candidates))
      throw new Error(
        "The project configuration paths changed while hesperia.config.ts was being loaded",
      );

    value = module.default;
    sourceCapture = Object.freeze({
      version: 1,
      root,
      candidates,
      kind: "typescript",
      filename: tsFile,
      source,
      sourceDigest: digest,
      bytesBase64: Buffer.from(bytes).toString("base64"),
      importObservation: Object.freeze({
        url,
        firstReadByProjectGuard: previous === undefined,
        bytesUnchangedAfterImport,
        evaluatedModuleBytes: "unobserved",
        transitiveImportGraph: "not-captured",
      }),
    });
  }

  if (!isNonArrayObject(value))
    throw new TypeError("Hesperia project configuration must contain an object");

  const invalidationPolicy = resolveInvalidationPolicy(value);
  const regenerationCapture = captureRegenerationBuildSettingsV2(value);
  const regeneration =
    regenerationCapture.capture.kind === "present" ? regenerationCapture.capture.value : undefined;
  const developmentRuntimeDescriptor = Reflect.getOwnPropertyDescriptor(
    value,
    "developmentRuntime",
  );
  let developmentRuntime: "bun" | "deployment" = "bun";

  if (developmentRuntimeDescriptor) {
    const filename = jsonPresent ? jsonFile : tsFile;

    if (!("value" in developmentRuntimeDescriptor))
      throw new TypeError(
        `Invalid development runtime in ${filename}: developmentRuntime must be an own data property`,
      );

    const authoredDevelopmentRuntime: unknown = developmentRuntimeDescriptor.value;

    if (authoredDevelopmentRuntime !== undefined) {
      if (authoredDevelopmentRuntime !== "bun" && authoredDevelopmentRuntime !== "deployment")
        throw new TypeError(
          `Invalid development runtime in ${filename}: developmentRuntime must be "bun" or "deployment"`,
        );

      developmentRuntime = authoredDevelopmentRuntime;
    }
  }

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

  let channelDefaults: ChannelProjectDefaults;

  try {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, "channels");

    if (descriptor && !("value" in descriptor))
      throw new TypeError("channels must be an own data property");

    channelDefaults = normalizeChannelProjectDefaults(descriptor?.value);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);

    throw new TypeError(
      `Invalid channels configuration in ${jsonPresent ? jsonFile : tsFile}: ${reason}`,
      { cause },
    );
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

  const lintEngine = readLintEngine(value, jsonPresent ? jsonFile : tsFile);
  const entries: [string, unknown][] = [];

  for (const name of Reflect.ownKeys(value)) {
    if (
      typeof name === "string" &&
      name !== "developmentRuntime" &&
      name !== "target" &&
      name !== "channels" &&
      name !== "invalidation" &&
      name !== "regeneration" &&
      name !== "freshness" &&
      name !== "staleRetentionMs" &&
      name !== "serverDataBinding" &&
      name !== "lint"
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
    developmentRuntime,
    channelDefaults,
    ...invalidationPolicy.resolved,
    ...(regeneration === undefined ? {} : { regeneration }),
    ...(serverDataBinding === undefined ? {} : { serverDataBinding }),
    ...(target ? { target } : {}),
    resolutionOverrides: { browser: Object.freeze({ ...overrides }) },
    ...(plugins ? { plugins: Object.freeze([...plugins]) } : {}),
    ...(publicValues ? { public: publicValues } : {}),
    ...(lintEngine === undefined ? {} : { lintEngine }),
  });

  configurationSourceCaptures.set(
    configuration,
    Object.freeze({
      ...sourceCapture,
      invalidationPolicy,
      regenerationCaptureVersion: regenerationCapture.version,
      regeneration: candidates.some((candidate) => candidate.status === "non-file")
        ? Object.freeze({ kind: "unavailable" as const })
        : regeneration === undefined
          ? Object.freeze({ kind: "absent" as const })
          : Object.freeze({ kind: "present" as const, value: regeneration }),
    }),
  );

  return configuration;
}

async function observeConfigurationPath(
  filename: string,
): Promise<ProjectConfigurationPathObservationV1> {
  try {
    const file = await stat(filename);

    return Object.freeze({
      filename,
      status: file.isFile() ? "file" : "non-file",
      realpath: await realpath(filename),
    });
  } catch (error) {
    if (isMissingFile(error)) return Object.freeze({ filename, status: "missing" });

    throw error;
  }
}

function digestBytes(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  );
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
