import { isDeepStrictEqual } from "node:util";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  captureNativeHostSealV1,
  createServerFetchHost,
  sealNativeHostValueV1,
  type FetchHostAsset,
} from "./fetch-host.ts";
import {
  verifyDevelopmentSsrCapture,
  type DevelopmentSsrSelectionSnapshotV1,
  type DevelopmentSsrFrameworkReferencesV1,
  type DevelopmentSsrNamespaceReferenceV1,
  type VerifiedDevelopmentSsrCaptureV1,
  type VerifyDevelopmentSsrCaptureInputV1,
} from "./development-ssr-capture.ts";
import {
  createNativeHttpHostResource,
  isNativeLoadHolderClosing,
  loadNativeEntryCore,
  settleUnclaimedNativeLoadHolder,
  type NativeLoadHolder,
} from "./native-target-host.ts";
import type {
  NativeConfiguredProviderBindingV1,
  NativeConfiguredProviderInputV1,
} from "./native-target-host.ts";
import {
  assertNativeBridgeProgramMatches,
  matchesBunRuntimeImport,
  nativeModuleSpecifiers,
} from "./native-module-closure.ts";
import { assertGeneratedAssetPublication } from "./generated-asset-publication.ts";
import { assertSafeServerArtifactPath } from "./hosting-record.ts";
import { snapshotDeploymentV1 } from "./deployment.ts";
import * as activeServerRequest from "./server-request.ts";
import { resolveDevelopmentNativeTargetPolicy } from "./native-target-policy.ts";
import { assertDevelopmentRuntimeReference } from "./development-runtime-reference.ts";
import type { TargetedHostResource } from "./targeted-host.ts";
import type { HostingAssetRecord, HostingPublicFileRecord, ServerRequestEntry } from "./index.ts";

const frameworkBridgeExport = "__hesperia_development_framework_v1";
const developmentBridgeExports = Object.freeze([
  "__hesperia_native_owner_v1",
  "version",
  "buildIdentity",
  "entryCapability",
  "moduleCustody",
  "admitRequestScope",
  "admitClosureBindings",
  "failEntryBootstrap",
  "acquireGraphConstruction",
  "runRequestSessionLifetime",
  "createEntry",
  "ownerForEntry",
  frameworkBridgeExport,
  "__hesperiaResumeDescriptors",
]);
const bridgeRuntimeOperations = Object.freeze([
  "consumeEntryCapability",
  "beginEntryImport",
  "acquireHttpRequestUse",
  "acquireUnacknowledgedHttpRequestUse",
  "claimHttpRequestUse",
  "beginStaticBuildExecution",
  "acquireExecutionServerRenderSessionLifetime",
  "beginIndependentServerExecution",
  "runServerExecution",
  "actualExecutionContextFor",
  "closeExecutionAdmission",
  "beginExecutionClose",
  "finishExecutionAdmission",
  "beginClose",
  "drain",
  "ownerForEntry",
]);
const bridgeFacadeOperations = Object.freeze([
  "admitRequestScope",
  "admitClosureBindings",
  "failEntryBootstrap",
  "acquireGraphConstruction",
  "runRequestSessionLifetime",
  "createEntry",
  "ownerForEntry",
]);

/** A validated development server host with the same native request and module retirement owner. */
export interface DevelopmentSsrHost {
  /** Gated server resource; closing it joins native HTTP work and the original Runtime owner. */
  readonly resource: Extract<TargetedHostResource, { readonly kind: "server" }>;
  /** Owned capture produced by the strict main-selection join. */
  readonly verifiedCapture: VerifiedDevelopmentSsrCaptureV1;
}

/** Development SSR view carrying the binding issued by its admitted entry Runtime. @internal */
export interface ConfiguredDevelopmentSsrHost extends DevelopmentSsrHost {
  /** Exact entry admitted by the shared staged loader. */
  readonly entry: ServerRequestEntry;
  /** Exact Runtime view exported by the captured native-owner bridge. */
  readonly nativeRuntime: import("hesperia/runtime").NativeModuleRuntimeV1;
  /** Original configuration supplied to native Runtime installation. */
  readonly providerConfiguration: NativeConfiguredProviderBindingV1["providerConfiguration"];
  /** Exact binding returned by the entry's original Runtime. */
  readonly binding: NativeConfiguredProviderBindingV1["binding"];
}

/**
 * Admit a completed development SSR capture against the exact main-issued input cut and framework
 * references, then compose its private server host with the retained deployment object.
 *
 * @param input - Original main-issued selection, final capture and same resolved deployment object.
 * @returns The gated resource and immutable capture that supplied its entry and assets.
 * @throws Rejection for changed capture inputs, runtime mismatch, unauthenticated modules or
 * entry construction/retirement failure; post-evaluation cleanup failures retain the staged files.
 * @internal
 */
export function createDevelopmentSsrHost(
  input: VerifyDevelopmentSsrCaptureInputV1,
): Promise<DevelopmentSsrHost>;
/**
 * Admit a development SSR capture and bind its retained provider through the original Runtime.
 *
 * @param input - Original main-issued selection, final capture and same resolved deployment object.
 * @param configuredProvider - Original configuration and driver retained before capture validation.
 * @returns The frozen host, capture and exact entry Runtime binding.
 * @throws Rejection for changed capture inputs, Runtime binding failure, or host retirement failure.
 * @internal
 */
export function createDevelopmentSsrHost(
  input: VerifyDevelopmentSsrCaptureInputV1,
  configuredProvider: NativeConfiguredProviderInputV1,
): Promise<ConfiguredDevelopmentSsrHost>;
/**
 * Admit a development SSR capture while retaining the caller's lazy native load holder.
 * @param input - Original main-issued selection, final capture and same resolved deployment object.
 * @param configuredProvider - Optional original configuration and driver retained before validation.
 * @param holder - Caller-owned close and retirement handle for this exact load attempt.
 * @returns The gated Host resource, capture and exact Runtime binding when configured.
 * @internal
 */
export function createDevelopmentSsrHost(
  input: VerifyDevelopmentSsrCaptureInputV1,
  configuredProvider: undefined,
  holder: NativeLoadHolder,
): Promise<DevelopmentSsrHost>;
export function createDevelopmentSsrHost(
  input: VerifyDevelopmentSsrCaptureInputV1,
  configuredProvider: NativeConfiguredProviderInputV1,
  holder: NativeLoadHolder,
): Promise<ConfiguredDevelopmentSsrHost>;
export async function createDevelopmentSsrHost(
  input: VerifyDevelopmentSsrCaptureInputV1,
  configuredProvider?: NativeConfiguredProviderInputV1,
  holder?: NativeLoadHolder,
): Promise<DevelopmentSsrHost | ConfiguredDevelopmentSsrHost> {
  try {
    return await createDevelopmentSsrHostWithHolder(input, configuredProvider, holder);
  } catch (cause) {
    if (holder) settleUnclaimedNativeLoadHolder(holder);

    throw cause;
  }
}

async function createDevelopmentSsrHostWithHolder(
  input: VerifyDevelopmentSsrCaptureInputV1,
  configuredProvider?: NativeConfiguredProviderInputV1,
  holder?: NativeLoadHolder,
): Promise<DevelopmentSsrHost | ConfiguredDevelopmentSsrHost> {
  const capturedHostSeal = captureNativeHostSealV1();
  const configuredProviderInput = configuredProvider
    ? Object.freeze({
        configuration: configuredProvider.configuration,
        driver: configuredProvider.driver,
      })
    : undefined;
  const { issuedSelection, capture, deployment } = snapshotDevelopmentSsrHostInput(input);
  const verifiedCapture = await verifyDevelopmentSsrCapture({
    issuedSelection,
    capture,
    deployment,
  });
  const selection = verifiedCapture.selectionSnapshot;

  if (!Object.isFrozen(selection))
    throw new TypeError("Development SSR selection snapshot is not frozen");

  const inputSelectionIdentity = selection.inputSelectionIdentity;
  const framework = selection.framework;
  const frameworkSources = selection.frameworkSources;
  const policy = selection.nativePolicy;
  const validatedDeployment = deployment;
  const mountPathname = validatedDeployment.mountPathname;
  const generatedAssets = validatedDeployment.generatedAssets;

  if (
    verifiedCapture.issuedSelection !== issuedSelection ||
    selection.deployment !== validatedDeployment ||
    verifiedCapture.deployment !== validatedDeployment ||
    verifiedCapture.buildIdentity !== inputSelectionIdentity ||
    typeof inputSelectionIdentity !== "string" ||
    inputSelectionIdentity.length === 0
  )
    throw new TypeError(
      "Development SSR capture does not retain its exact issued selection and deployment snapshot",
    );

  assertDevelopmentNativePolicy(policy, selection);
  assertCurrentNativeRuntime(policy);
  assertFrameworkReferences(framework, frameworkSources);

  const firstPage = verifiedCapture.serverPages[0];

  if (!firstPage) throw new TypeError("Development SSR capture has no server entry plan");

  const entryPath = firstPage.serverEntry.path;
  const exportName = firstPage.serverEntry.exportName;
  const bridgePath = verifiedCapture.nativeOwnerBridge.artifactPath;
  const files = await captureServerBytes(verifiedCapture.serverFiles);

  assertDevelopmentServerArtifacts(verifiedCapture, files, entryPath, bridgePath);

  const assets = createFetchAssets(
    verifiedCapture.hosting.assets,
    verifiedCapture.files,
    "managed",
  );
  const publicFiles = createFetchPublicFiles(
    "publicFiles" in verifiedCapture.hosting ? verifiedCapture.hosting.publicFiles : [],
    verifiedCapture.publicFiles,
  );
  const startupAsset = verifiedCapture.hosting.startupAsset;

  if (!assets.has(startupAsset))
    throw new TypeError("Development SSR capture omits its managed startup asset");

  assertGeneratedAssetPublication(mountPathname, generatedAssets, assets, publicFiles);

  const { loaded, requestImportHostAdmission, hostSeal } = await loadNativeEntryCore({
    files,
    exportName,
    expectedBuildIdentity: verifiedCapture.buildIdentity,
    hostSeal: capturedHostSeal,
    admit: async (stagingDirectory, stagedFiles) => {
      assertDevelopmentModuleClosure(
        entryPath,
        stagingDirectory,
        stagedFiles,
        policy.externalModules,
        frameworkSources,
        verifiedCapture.bunRuntimeImport,
      );

      const bridgeBytes = stagedFiles.get(bridgePath);

      if (!bridgeBytes)
        throw new TypeError(`Development SSR capture omits its native owner bridge: ${bridgePath}`);

      const bridgeSource = new TextDecoder("utf-8", { fatal: true }).decode(bridgeBytes);
      const expectedBridgeSource = developmentBridgeProgram(
        selection,
        verifiedCapture.buildIdentity,
      );

      assertNativeBridgeProgramMatches(bridgePath, bridgeSource, expectedBridgeSource);

      return {
        bridgeUrl: stagedFileUrl(stagingDirectory, bridgePath),
        entryUrl: stagedFileUrl(stagingDirectory, entryPath),
        factoryUrl: framework.hosting.moduleURL,
        closureBindings: verifiedCapture.closureBindings,
      };
    },
    assertBridge: (namespace, requestImportWitness) =>
      assertDevelopmentBridgeNamespace(
        namespace,
        selection,
        verifiedCapture.buildIdentity,
        requestImportWitness,
      ),
    ...(configuredProviderInput ? { configuredProvider: configuredProviderInput } : {}),
    ...(holder ? { holder } : {}),
  });

  try {
    if (holder && isNativeLoadHolderClosing(holder)) {
      await holder.release();

      const cancellation = new Error(
        "Development SSR host creation closed before resource handoff",
      );

      cancellation.name = "AbortError";
      throw cancellation;
    }

    const renderRequest = loaded.entry.renderRequest;

    if (typeof renderRequest !== "function")
      throw new TypeError("Development SSR entry has no renderRequest function");

    const serverFetchHostInput = {
      mountPathname,
      generatedAssets,
      startupAsset,
      assets,
      publicFiles,
      serverPages: verifiedCapture.serverPages,
      entry: loaded.entry,
      renderRequest,
    };
    const host = hostSeal
      ? createServerFetchHost(serverFetchHostInput, hostSeal)
      : createServerFetchHost(serverFetchHostInput);

    if (configuredProviderInput) {
      const configured = loaded.configuredProvider;

      if (!configured)
        throw new TypeError("Configured development SSR did not retain its entry binding");

      const resource = createNativeHttpHostResource(
        host,
        holder
          ? {
              entry: loaded.entry,
              httpRuntime: loaded.httpRuntime,
              beginClose: () => holder.beginClose(),
              release: () => holder.release(),
            }
          : loaded,
        requestImportHostAdmission,
        mountPathname,
        hostSeal,
      );

      return sealNativeHostValueV1(
        {
          resource,
          verifiedCapture,
          entry: loaded.entry,
          nativeRuntime: loaded.httpRuntime,
          providerConfiguration: configured.providerConfiguration,
          binding: configured.binding,
        },
        hostSeal,
      );
    }

    const resource = createNativeHttpHostResource(
      host,
      holder
        ? {
            entry: loaded.entry,
            httpRuntime: loaded.httpRuntime,
            beginClose: () => holder.beginClose(),
            release: () => holder.release(),
          }
        : loaded,
      requestImportHostAdmission,
      mountPathname,
      hostSeal,
    );

    return sealNativeHostValueV1({ resource, verifiedCapture }, hostSeal);
  } catch (cause) {
    try {
      await (holder ? holder.release() : loaded.release());
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Development SSR host construction cannot retire its entry",
      );
    }

    throw cause;
  }
}

function snapshotDevelopmentSsrHostInput(
  value: VerifyDevelopmentSsrCaptureInputV1,
): VerifyDevelopmentSsrCaptureInputV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Development SSR host input must be a data record");

  const expectedKeys: readonly string[] = ["issuedSelection", "capture", "deployment"];
  const prototype = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length !== expectedKeys.length ||
    keys.some((key) => typeof key !== "string" || !expectedKeys.includes(key))
  )
    throw new TypeError("Development SSR host input must be the exact plain data record");

  const values = new Map<string, unknown>();

  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(`Development SSR host input ${key} must be an own data field`);

    values.set(key, descriptor.value);
  }

  const issuedSelection = values.get("issuedSelection");
  const capture = values.get("capture");
  const deployment = values.get("deployment");

  if (
    issuedSelection === null ||
    typeof issuedSelection !== "object" ||
    Array.isArray(issuedSelection) ||
    capture === null ||
    typeof capture !== "object" ||
    Array.isArray(capture) ||
    deployment === null ||
    typeof deployment !== "object" ||
    Array.isArray(deployment)
  )
    throw new TypeError("Development SSR host input fields must be exact issued objects");

  const checkedDeployment = snapshotDeploymentV1(deployment);
  const generatedAssets = Object.getOwnPropertyDescriptor(deployment, "generatedAssets")?.value;
  const generatedRoot =
    generatedAssets !== null && typeof generatedAssets === "object"
      ? Object.getOwnPropertyDescriptor(generatedAssets, "root")?.value
      : undefined;

  if (
    !Object.isFrozen(deployment) ||
    generatedAssets === null ||
    typeof generatedAssets !== "object" ||
    !Object.isFrozen(generatedAssets) ||
    generatedRoot === null ||
    typeof generatedRoot !== "object" ||
    !Object.isFrozen(generatedRoot) ||
    !isDeepStrictEqual(deployment, checkedDeployment)
  )
    throw new TypeError(
      "Development SSR deployment must retain its exact deeply frozen resolved binding",
    );

  return Object.freeze({
    issuedSelection: issuedSelection as VerifyDevelopmentSsrCaptureInputV1["issuedSelection"],
    capture: capture as VerifyDevelopmentSsrCaptureInputV1["capture"],
    deployment: deployment as VerifyDevelopmentSsrCaptureInputV1["deployment"],
  });
}

function assertDevelopmentNativePolicy(
  policy: DevelopmentSsrSelectionSnapshotV1["nativePolicy"],
  selection: DevelopmentSsrSelectionSnapshotV1,
): void {
  const declaration = policy.binding.declaration;
  const expected = resolveDevelopmentNativeTargetPolicy(declaration);

  if (!isDeepStrictEqual(policy, expected))
    throw new TypeError("Development SSR policy is not the owned policy for its explicit target");

  if (!isDeepStrictEqual(selection.inputCut.configuration.settings.target, declaration))
    throw new TypeError("Development SSR target does not match the retained input cut");
}

function assertCurrentNativeRuntime(
  policy: DevelopmentSsrSelectionSnapshotV1["nativePolicy"],
): void {
  const runningBun = typeof process.versions.bun === "string";
  const actualRuntime = runningBun ? "bun" : "node";
  const actualVersion = runningBun ? process.versions.bun : process.versions.node;
  const selectedRuntime = policy.binding.declaration.runtime;
  const expectedRuntime = policy.moduleABI === "node-captured-esm-v1" ? "node" : "bun";

  if (selectedRuntime !== expectedRuntime)
    throw new TypeError(
      `development-target-incompatible: ${selectedRuntime} does not match captured ${policy.moduleABI}`,
    );

  if (typeof actualVersion !== "string" || actualVersion.length === 0)
    throw new TypeError(
      `development-target-incompatible: ${selectedRuntime} capture (${policy.runtimeVersion}) requires a Node or Bun executor; observed ${actualRuntime} without a runtime version`,
    );
}

function assertFrameworkReferences(
  framework: DevelopmentSsrFrameworkReferencesV1,
  sources: DevelopmentSsrSelectionSnapshotV1["frameworkSources"],
): void {
  if (framework.hosting.namespace !== activeServerRequest)
    throw new TypeError(
      "Development SSR Hosting reference is not the active server-request module namespace",
    );

  if (framework.owner.exportName !== "Owner" || framework.scheduler.exportName !== "Scheduler")
    throw new TypeError("Development SSR constructor references have mismatched export roles");

  if (
    typeof framework.owner.constructorValue !== "function" ||
    typeof framework.scheduler.constructorValue !== "function" ||
    typeof framework.hosting.factory !== "function" ||
    typeof framework.hosting.filesystemServerEntryOwner !== "function"
  )
    throw new TypeError(
      "Development SSR framework references omit their exact constructors or factories",
    );

  const references: readonly (readonly [string, DevelopmentSsrNamespaceReferenceV1])[] = [
    ["runtime", framework.runtime],
    ["owner", framework.owner],
    ["native-owner", framework.nativeOwner],
    ["scheduler", framework.scheduler],
    ["aeolia", framework.aeolia],
    ["hosting", framework.hosting],
  ];
  const urls = new Set<string>();

  for (const [label, reference] of references) {
    if (
      typeof reference.filename !== "string" ||
      typeof reference.moduleURL !== "string" ||
      reference.moduleURL.length === 0 ||
      reference.namespace === null ||
      typeof reference.namespace !== "object" ||
      // The capture verifier joins both Runtime leaves to Hosting's exact live imports.
      (label !== "runtime" &&
        label !== "owner" &&
        label !== "native-owner" &&
        Object.getPrototypeOf(reference.namespace) !== null) ||
      Object.isExtensible(reference.namespace)
    )
      throw new TypeError(
        `Development SSR ${label} reference is not an exact live module namespace`,
      );

    const url = new URL(reference.moduleURL);
    const row = sources.get(reference.filename);

    if (
      url.protocol !== "file:" ||
      url.search !== "" ||
      url.hash !== "" ||
      url.href !== reference.moduleURL ||
      !row ||
      row.filename !== reference.filename ||
      row.moduleURL !== reference.moduleURL ||
      urls.has(reference.moduleURL)
    )
      throw new TypeError(
        `Development SSR ${label} reference is outside its retained canonical source map`,
      );

    if (label === "runtime") assertDevelopmentRuntimeReference(reference, row);

    urls.add(reference.moduleURL);
  }

  assertNamespaceValue(framework.owner.namespace, "Owner", framework.owner.constructorValue);
  assertNamespaceValue(
    framework.scheduler.namespace,
    "Scheduler",
    framework.scheduler.constructorValue,
  );
  assertNamespaceValue(framework.runtime.namespace, "Owner", framework.owner.constructorValue);
  const runtimeFactory = readNamespaceValue(
    framework.runtime.namespace,
    "createNativeModuleRuntime",
  );
  const ownerRuntimeFactory = readNamespaceValue(
    framework.nativeOwner.namespace,
    "createNativeModuleRuntime",
  );

  if (typeof runtimeFactory !== "function" || runtimeFactory !== ownerRuntimeFactory)
    throw new TypeError(
      "Development SSR Runtime and native-owner modules do not share their runtime factory",
    );

  assertNamespaceValue(
    framework.hosting.namespace,
    "createFilesystemServerEntry",
    framework.hosting.factory,
  );
  assertNamespaceValue(
    framework.hosting.namespace,
    "filesystemServerEntryOwner",
    framework.hosting.filesystemServerEntryOwner,
  );
  const bridgeFactory = readNamespaceValue(
    framework.nativeOwner.namespace,
    "createNativeModuleEntryBridge",
  );

  if (typeof bridgeFactory !== "function")
    throw new TypeError("Development SSR native-owner reference omits its direct bridge factory");
}

function assertNamespaceValue(namespace: object, name: string, expected: unknown): void {
  if (readNamespaceValue(namespace, name) !== expected)
    throw new TypeError(`Development SSR framework namespace has a mismatched ${name} export`);
}

function readNamespaceValue(namespace: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(namespace, name);

  if (!descriptor || !("value" in descriptor))
    throw new TypeError(`Development SSR framework namespace has no own data export ${name}`);

  return descriptor.value;
}

async function captureServerBytes(
  source: ReadonlyMap<string, Blob>,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const result = new Map<string, Uint8Array>();

  for (const [path, blob] of source) {
    if (result.has(path) || !(blob instanceof Blob))
      throw new TypeError("Development SSR server bytes are not a unique owned blob map");

    result.set(path, new Uint8Array(await blob.arrayBuffer()));
  }

  return result;
}

function assertDevelopmentServerArtifacts(
  capture: VerifiedDevelopmentSsrCaptureV1,
  files: ReadonlyMap<string, Uint8Array>,
  entryPath: string,
  bridgePath: string,
): void {
  const paths = new Set<string>();

  for (const artifact of capture.serverArtifacts) {
    assertSafeServerArtifactPath(artifact.path, "development SSR server artifact path");

    if (paths.has(artifact.path) || !files.has(artifact.path))
      throw new TypeError(
        `Development SSR server artifact is missing or duplicated: ${artifact.path}`,
      );

    paths.add(artifact.path);
  }

  if (
    paths.size !== files.size ||
    [...files.keys()].some((path) => !paths.has(path)) ||
    !paths.has(entryPath) ||
    !paths.has(bridgePath) ||
    entryPath === bridgePath
  )
    throw new TypeError(
      "Development SSR server files do not match the exact entry and bridge artifact set",
    );

  const bridge = capture.serverArtifacts.find((artifact) => artifact.path === bridgePath);

  if (!bridge || bridge.sha256 !== capture.nativeOwnerBridge.sha256)
    throw new TypeError(
      "Development SSR native-owner bridge does not match its retained artifact row",
    );
}

function createFetchAssets(
  records: readonly HostingAssetRecord[],
  files: ReadonlyMap<string, Blob>,
  label: string,
): ReadonlyMap<string, FetchHostAsset> {
  const result = new Map<string, FetchHostAsset>();

  for (const record of records) {
    const blob = files.get(record.path);

    if (!blob || result.has(record.path))
      throw new TypeError(
        `Development SSR ${label} asset is missing or duplicated: ${record.path}`,
      );

    result.set(record.path, Object.freeze({ blob, contentType: record.contentType }));
  }

  if (result.size !== files.size || [...files.keys()].some((path) => !result.has(path)))
    throw new TypeError(`Development SSR ${label} bytes do not match the captured asset inventory`);

  return result;
}

function createFetchPublicFiles(
  records: readonly HostingPublicFileRecord[],
  files: ReadonlyMap<string, Blob>,
): ReadonlyMap<string, FetchHostAsset> {
  const result = new Map<string, FetchHostAsset>();

  for (const record of records) {
    const blob = files.get(record.urlPath);

    if (!blob || result.has(record.urlPath))
      throw new TypeError(
        `Development SSR public file is missing or duplicated: ${record.urlPath}`,
      );

    result.set(record.urlPath, Object.freeze({ blob, contentType: record.contentType }));
  }

  if (result.size !== files.size || [...files.keys()].some((path) => !result.has(path)))
    throw new TypeError(
      "Development SSR public bytes do not match the captured public-file inventory",
    );

  return result;
}

function assertDevelopmentModuleClosure(
  entryPath: string,
  stagingDirectory: string,
  files: ReadonlyMap<string, Uint8Array>,
  externalModules: readonly string[],
  frameworkSources: DevelopmentSsrSelectionSnapshotV1["frameworkSources"],
  bunRuntimeImport: VerifiedDevelopmentSsrCaptureV1["bunRuntimeImport"],
): void {
  const frameworkUrls = new Set<string>();

  for (const source of frameworkSources.values()) {
    if (frameworkUrls.has(source.moduleURL))
      throw new TypeError(`Development SSR framework URL is duplicated: ${source.moduleURL}`);

    frameworkUrls.add(source.moduleURL);
  }

  const allowedExternal = new Set(externalModules);
  const pending = [entryPath];
  const visited = new Set<string>();

  while (pending.length > 0) {
    const filename = pending.pop()!;

    if (visited.has(filename)) continue;

    const bytes = files.get(filename);

    if (!bytes) throw new TypeError(`Development SSR module closure omits ${filename}`);

    if (!isJavaScriptArtifact(filename))
      throw new TypeError(
        `Development SSR executable artifact is not a JavaScript module: ${filename}`,
      );

    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    for (const specifier of nativeModuleSpecifiers(filename, source)) {
      if (allowedExternal.has(specifier)) continue;
      if (matchesBunRuntimeImport(bunRuntimeImport, filename, bytes, specifier)) continue;
      if (frameworkUrls.has(specifier)) continue;

      if (!specifier.startsWith("./") && !specifier.startsWith("../"))
        throw new TypeError(
          `Development SSR module imports outside its admitted graph: ${specifier}`,
        );

      pending.push(resolveDevelopmentSpecifier(stagingDirectory, filename, specifier));
    }

    visited.add(filename);
  }

  if (visited.size !== files.size)
    throw new TypeError(
      "Development SSR server files are not the exact selected executable closure",
    );
}

function isJavaScriptArtifact(path: string): boolean {
  return posix.extname(path) === ".js" || posix.extname(path) === ".mjs";
}

function resolveDevelopmentSpecifier(
  stagingDirectory: string,
  importer: string,
  specifier: string,
): string {
  if (!specifier.startsWith("./") && !specifier.startsWith("../"))
    throw new TypeError(`Development SSR import is not a captured relative path: ${specifier}`);

  const importerPath = join(stagingDirectory, ...importer.split("/"));
  const target = new URL(specifier, pathToFileURL(importerPath));

  if (target.protocol !== "file:" || target.search || target.hash)
    throw new TypeError(`Development SSR import is not a captured file URL: ${specifier}`);

  const path = relative(stagingDirectory, resolve(fileURLToPath(target))).replaceAll("\\", "/");

  if (!path || path === ".." || path.startsWith("../") || isAbsolute(path))
    throw new TypeError(`Development SSR import escapes its capture: ${specifier}`);

  return path;
}

function stagedFileUrl(directory: string, path: string): string {
  const segments = path.split("/");

  if (
    path.length === 0 ||
    path.includes("\\") ||
    path.startsWith("/") ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
  )
    throw new TypeError(`Development SSR staging path is not canonical: ${path}`);

  return pathToFileURL(join(directory, ...segments)).href;
}

function developmentBridgeProgram(
  selection: DevelopmentSsrSelectionSnapshotV1,
  buildIdentity: string,
  requestImports = false,
): string {
  const framework = selection.framework;
  const imports = [
    `import * as _$ from ${JSON.stringify(framework.runtime.moduleURL)};`,
    `import * as runtime from ${JSON.stringify(framework.runtime.moduleURL)};`,
    `import * as owner from ${JSON.stringify(framework.owner.moduleURL)};`,
    `import * as nativeOwner from ${JSON.stringify(framework.nativeOwner.moduleURL)};`,
    `import * as scheduler from ${JSON.stringify(framework.scheduler.moduleURL)};`,
    `import * as aeolia from ${JSON.stringify(framework.aeolia.moduleURL)};`,
    `import * as hosting from ${JSON.stringify(framework.hosting.moduleURL)};`,
  ].join("\n");
  const bridgeExports = [
    "export const __hesperia_native_owner_v1 = bridge.nativeRuntime;",
    "export const version = 3;",
    `export const buildIdentity = ${JSON.stringify(buildIdentity)};`,
    "export const entryCapability = bridge.entryCapability;",
    "export const moduleCustody = bridge.moduleCustody;",
    "export const admitRequestScope = bridge.admitRequestScope;",
    "export const admitClosureBindings = bridge.admitClosureBindings;",
    "export const failEntryBootstrap = bridge.failEntryBootstrap;",
    "export const acquireGraphConstruction = bridge.acquireGraphConstruction;",
    ...(requestImports
      ? [
          "export const isNativeRequestImportOwner = bridge.isNativeRequestImportOwner;",
          "export const requestOwnedModuleImport = bridge.requestOwnedModuleImport;",
        ]
      : []),
    "export const runRequestSessionLifetime = bridge.runRequestSessionLifetime;",
    "export const createEntry = bridge.createEntry;",
    "export const ownerForEntry = bridge.ownerForEntry;",
    `export const ${frameworkBridgeExport} = Object.freeze({ runtime, owner, nativeOwner, scheduler, aeolia, hosting });`,
    "export const __hesperiaResumeDescriptors = [];",
  ].join("\n");

  return `${imports}\nconst bridge = nativeOwner.createNativeModuleEntryBridge(${JSON.stringify(selection.inputSelectionIdentity)});\n${bridgeExports}\n`;
}

function assertDevelopmentBridgeNamespace(
  value: unknown,
  selection: DevelopmentSsrSelectionSnapshotV1,
  expectedBuildIdentity: string,
  requestImportWitness?: unknown,
): void {
  const namespace = requireObject(value, "development native owner bridge namespace");
  const keys = Reflect.ownKeys(namespace);
  const stringKeys = keys.filter((key): key is string => typeof key === "string");
  const namespaceTag = Object.getOwnPropertyDescriptor(namespace, Symbol.toStringTag);
  const expectedExports =
    requestImportWitness === undefined
      ? developmentBridgeExports
      : [...developmentBridgeExports, "isNativeRequestImportOwner", "requestOwnedModuleImport"];

  if (
    Object.getPrototypeOf(namespace) !== null ||
    Object.isExtensible(namespace) ||
    stringKeys.length !== expectedExports.length ||
    stringKeys.some((key) => !expectedExports.includes(key)) ||
    keys.length !== stringKeys.length + 1 ||
    !namespaceTag ||
    !("value" in namespaceTag) ||
    namespaceTag.value !== "Module" ||
    namespaceTag.writable !== false ||
    namespaceTag.enumerable !== false ||
    namespaceTag.configurable !== false
  )
    throw new TypeError("Development native owner bridge has an unexpected export set");

  if (
    readNamespaceValue(namespace, "version") !== 3 ||
    readNamespaceValue(namespace, "buildIdentity") !== expectedBuildIdentity
  )
    throw new TypeError(
      "Development native owner bridge has a mismatched version or build identity",
    );

  const runtime = requireObject(
    readNamespaceValue(namespace, "__hesperia_native_owner_v1"),
    "development native Runtime view",
  );

  if (
    readNamespaceValue(runtime, "buildIdentity") !== expectedBuildIdentity ||
    readNamespaceValue(namespace, "entryCapability") !==
      readNamespaceValue(runtime, "entryCapability")
  )
    throw new TypeError("Development native owner bridge has a mismatched Runtime capability");

  for (const name of bridgeRuntimeOperations)
    if (typeof readNamespaceValue(runtime, name) !== "function")
      throw new TypeError(`Development native Runtime is missing ${name}`);

  if (
    requestImportWitness !== undefined &&
    (typeof readNamespaceValue(namespace, "isNativeRequestImportOwner") !== "function" ||
      typeof readNamespaceValue(namespace, "requestOwnedModuleImport") !== "function")
  )
    throw new TypeError("Development native owner bridge has invalid request-import operations");

  for (const name of ["entryCapability", "moduleCustody"])
    if (
      readNamespaceValue(namespace, name) === null ||
      typeof readNamespaceValue(namespace, name) !== "object"
    )
      throw new TypeError(`Development native owner bridge is missing ${name}`);

  for (const name of bridgeFacadeOperations)
    if (typeof readNamespaceValue(namespace, name) !== "function")
      throw new TypeError(`Development native owner bridge is missing ${name}`);

  const live = selection.framework;
  const emitted = requireDataRecord(
    readNamespaceValue(namespace, frameworkBridgeExport),
    frameworkBridgeExport,
    ["runtime", "owner", "nativeOwner", "scheduler", "aeolia", "hosting"],
  );
  const expected: readonly (readonly [string, object])[] = [
    ["runtime", live.runtime.namespace],
    ["owner", live.owner.namespace],
    ["nativeOwner", live.nativeOwner.namespace],
    ["scheduler", live.scheduler.namespace],
    ["aeolia", live.aeolia.namespace],
    ["hosting", live.hosting.namespace],
  ];

  for (const [name, namespaceValue] of expected)
    if (emitted[name] !== namespaceValue)
      throw new TypeError(
        `Development native owner bridge selected a foreign ${name} module namespace`,
      );
}

function requireObject(value: unknown, label: string): object {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);

  return value;
}

function requireDataRecord(
  value: unknown,
  label: string,
  keys: readonly string[],
): Record<string, unknown> {
  const record = requireObject(value, label);
  const prototype = Object.getPrototypeOf(record);
  const actual = Reflect.ownKeys(record);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key)) ||
    !Object.isFrozen(record)
  )
    throw new TypeError(`${label} must be the exact frozen namespace record`);

  const values: Record<string, unknown> = Object.create(null);

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(`${label}.${key} must be an own data field`);

    values[key] = descriptor.value;
  }

  return values;
}
