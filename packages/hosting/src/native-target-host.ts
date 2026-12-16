import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  validateTargetedCapturedBuild,
  validateTargetedStaticCapturedBuild,
} from "./captured-build.ts";
import type { TargetedStaticCapturedBuildV1 } from "./build-control.ts";
import { snapshotHostSelection } from "./host-selection.ts";
import {
  type AsyncServerApplicationHost,
  type HostSelection,
  type HostingAssetRecord,
  type HostingPublicFileRecord,
  type HostingRecordV3,
  type ServerEntryExecutor,
  type ServerRequestEntry,
} from "./index.ts";
import {
  captureNativeHostSealV1,
  sealNativeHostValueV1,
  type NativeHostSealV1,
} from "./fetch-host.ts";
import type {
  FilesystemStaticBootstrapPlanV1,
  FilesystemStaticBuildPopulationV1,
  FilesystemStaticServerEntryOwnerV1,
  FilesystemStaticServerEntryV1,
  FilesystemStaticRouteSettingsSourceV1,
} from "./server-request.ts";
import type {
  NativeStaticEntriesCompilerRuntimeImportV1,
  NativeStaticEntriesFrameworkRouteV1,
  NativeStaticPrivateQualificationV1,
} from "./native-framework-capture.ts";
import type {
  FilesystemStaticEntriesCallbackSourceV1,
  FilesystemStaticEntriesCallbackV1,
  FilesystemStaticEntriesEntryOwnerV1,
  FilesystemStaticEntriesEntryV1,
  FilesystemStaticEntriesOperationV1,
} from "./static-entries.ts";
import type { BufferedStaticDocumentOperation } from "./server-render.ts";
import type { StaticRequestSelectionWithVaryV1 } from "./static-selection.ts";
import { restoreStaticIdentityGraphV1 } from "./static-identity.ts";
import type { TargetedHostResource } from "./targeted-host.ts";
import { resolveNativeTargetPolicy, type NativeTargetPolicyV1 } from "./native-target-policy.ts";
import { assertProgressivePolicyMatchesProfile } from "./progressive-policy.ts";
import { createNativeApplicationHost } from "./application-host.ts";
import type { ResolvedDeploymentV1 } from "./deployment.ts";
import type {
  ClosedClosureBindingsV1,
  CompiledProjectPolicy,
  NativeModuleRuntimeV1,
} from "hesperia/runtime";

type NativeModuleCustodyV1 = Parameters<
  NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
>[1];
type NativeProviderConfigurationV1 = Parameters<
  NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
>[2];
type NativeProviderDriverV1 = Parameters<
  NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
>[3];
type NativeProviderBindingV1 = ReturnType<NativeModuleRuntimeV1["bindConfiguredProvider"]>;
type RetiringNativeModuleRuntime = NativeModuleRuntimeV1 & {
  retireUnusedEntryCapability(capability: object): boolean;
};
import {
  beginNativeHttpClose,
  bindNativeHttpHost,
  drainNativeHttpHost,
  drainNativeHttpRequestScopes,
  dispatchUnacknowledgedHttpRequest,
  readNativeHostMount,
  type NativeRequestImportHostAdmissionV1,
} from "./native-http-lifetime.ts";

const nativePromiseThen = Promise.prototype.then;
const nativeReflectApply = Reflect.apply;
const nativeAsyncLocalStorageRun = AsyncLocalStorage.prototype.run;
const nativeAsyncLocalStorageGetStore = AsyncLocalStorage.prototype.getStore;

/** A captured entry lacks the complete owned acknowledgement permitting staging to retire. */
export class NativeModuleLifetimeError extends Error {
  /** Owned files retained because captured work may still import from this directory. */
  readonly stagingDirectory: string;

  /**
   * Describe retained native staging without treating response completion as quiescence.
   * @param stagingDirectory - Exact owned directory whose lifetime is unproved.
   */
  constructor(stagingDirectory: string) {
    super("Captured native module ownership is incomplete; staging is retained");
    this.name = "NativeModuleLifetimeError";
    this.stagingDirectory = stagingDirectory;
  }
}

/** The private caller-owned close and retirement handle for one staged native load. @internal */
export interface NativeLoadHolder {
  /** Request close while a staged load is pending or after it has been handed off. */
  beginClose(): void;
  /** Return the same retirement promise for this load, including when called before binding. */
  release(): Promise<void>;
}

type NativeLoadHolderOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly cause: unknown };

const nativeLoadHolderIsClosing: unique symbol = Symbol() as typeof nativeLoadHolderIsClosing;
const nativeLoadHolderClaim: unique symbol = Symbol() as typeof nativeLoadHolderClaim;
const nativeLoadHolderBind: unique symbol = Symbol() as typeof nativeLoadHolderBind;
const nativeLoadHolderBindClose: unique symbol = Symbol() as typeof nativeLoadHolderBindClose;
const nativeLoadHolderMarkEntryImportAdmitted: unique symbol =
  Symbol() as typeof nativeLoadHolderMarkEntryImportAdmitted;
const nativeLoadHolderSettle: unique symbol = Symbol() as typeof nativeLoadHolderSettle;
const nativeLoadHolderSettleUnclaimed: unique symbol =
  Symbol() as typeof nativeLoadHolderSettleUnclaimed;

/** Create one lazy, private owner for an in-flight development native load. @internal */
export function createNativeLoadHolder(): NativeLoadHolder {
  return Object.freeze(new NativeLoadHolderImplementation());
}

/** Finish only an unclaimed holder when Host validation fails before staged loading begins. @internal */
export function settleUnclaimedNativeLoadHolder(holder: NativeLoadHolder): void {
  if (!(holder instanceof NativeLoadHolderImplementation)) return;

  holder[nativeLoadHolderSettleUnclaimed]();
}

/** Read the private close request at the Host handoff boundary. @internal */
export function isNativeLoadHolderClosing(holder: NativeLoadHolder): boolean {
  if (!(holder instanceof NativeLoadHolderImplementation))
    throw new TypeError("Native load holder was not issued by Hosting");

  return holder[nativeLoadHolderIsClosing]();
}

function claimNativeLoadHolder(holder: NativeLoadHolder): NativeLoadHolderImplementation {
  if (!(holder instanceof NativeLoadHolderImplementation))
    throw new TypeError("Native load holder was not issued by Hosting");

  holder[nativeLoadHolderClaim]();

  return holder;
}

class NativeLoadHolderImplementation implements NativeLoadHolder {
  #closeRequested = false;
  #closeForwarded = false;
  #entryImportAdmitted = false;
  #releaseForwarded = false;
  #releaseSettled = false;
  #claimed = false;
  #target?: Pick<LoadedNativeEntryCore<object, object, object>, "beginClose" | "release">;
  #closeAction?: () => void;
  #outcome?: NativeLoadHolderOutcome;
  #releasePromise?: Promise<void>;
  #resolveRelease?: () => void;
  #rejectRelease?: (cause: unknown) => void;
  #closeFailure?: { readonly cause: unknown };

  beginClose(): void {
    if (this.#closeRequested) return;

    this.#closeRequested = true;
    this.#forwardClose();
  }

  release(): Promise<void> {
    this.#closeRequested = true;
    const promise = this.#getReleasePromise();

    this.#forwardClose();

    if (this.#outcome && !this.#target) this.#settleRelease(this.#outcome);
    else this.#forwardRelease();

    return promise;
  }

  [nativeLoadHolderIsClosing](): boolean {
    return this.#closeRequested;
  }

  [nativeLoadHolderClaim](): void {
    if (this.#claimed || this.#outcome)
      throw new TypeError("Native load holder is already used or settled");

    this.#claimed = true;
  }

  [nativeLoadHolderBind](
    target: Pick<LoadedNativeEntryCore<object, object, object>, "beginClose" | "release">,
  ): void {
    if (this.#target || this.#outcome)
      throw new TypeError("Native load holder cannot be rebound after settlement");

    this.#target = target;

    if (this.#closeRequested) this.#forwardClose();

    this.#forwardRelease();
  }

  [nativeLoadHolderBindClose](closeAction: () => void): void {
    if (this.#closeAction) throw new TypeError("Native load holder already has a Runtime owner");

    this.#closeAction = closeAction;
    this.#forwardClose();
  }

  [nativeLoadHolderMarkEntryImportAdmitted](): void {
    this.#entryImportAdmitted = true;
    this.#forwardClose();
  }

  [nativeLoadHolderSettle](outcome: NativeLoadHolderOutcome): void {
    if (this.#outcome) return;

    this.#outcome = outcome;

    if (!this.#target) this.#settleRelease(outcome);
    else if (this.#closeRequested) this.#forwardRelease();
  }

  [nativeLoadHolderSettleUnclaimed](): void {
    if (this.#claimed || this.#outcome) return;

    this.#closeRequested = true;
    this.#outcome = { kind: "fulfilled" };
    this.#settleRelease(this.#outcome);
  }

  #forwardClose(): void {
    if (
      this.#closeForwarded ||
      !this.#closeRequested ||
      !this.#entryImportAdmitted ||
      !this.#closeAction
    )
      return;

    this.#closeForwarded = true;

    try {
      this.#closeAction();
    } catch (cause) {
      this.#closeFailure = { cause };
    }
  }

  #forwardRelease(): void {
    if (!this.#releasePromise || this.#releaseForwarded || !this.#target) return;

    this.#releaseForwarded = true;
    this.#getReleasePromise();
    this.#forwardClose();
    let retirement: Promise<void>;

    try {
      retirement = this.#target.release();
    } catch (cause) {
      this.#settleRelease({
        kind: "rejected",
        cause: this.#closeFailure
          ? new AggregateError([this.#closeFailure.cause, cause], "Native load retirement failed")
          : cause,
      });
      return;
    }

    const settleFailure = (cause: unknown): void =>
      this.#settleRelease({
        kind: "rejected",
        cause:
          this.#closeFailure === undefined
            ? cause
            : new AggregateError(
                [this.#closeFailure.cause, cause],
                "Native load holder retirement failed",
              ),
      });

    try {
      nativeReflectApply(nativePromiseThen, retirement, [
        () =>
          this.#settleRelease(
            this.#closeFailure === undefined
              ? { kind: "fulfilled" }
              : {
                  kind: "rejected",
                  cause: new AggregateError(
                    [this.#closeFailure.cause],
                    "Native load holder close failed",
                  ),
                },
          ),
        settleFailure,
      ]);
    } catch (cause) {
      settleFailure(cause);
    }
  }

  #getReleasePromise(): Promise<void> {
    if (!this.#releasePromise)
      this.#releasePromise = new Promise<void>((resolve, reject) => {
        this.#resolveRelease = resolve;
        this.#rejectRelease = reject;
      });

    return this.#releasePromise;
  }

  #settleRelease(outcome: NativeLoadHolderOutcome): void {
    if (!this.#releasePromise || this.#releaseSettled) return;

    this.#releaseSettled = true;

    if (outcome.kind === "fulfilled") this.#resolveRelease?.();
    else this.#rejectRelease?.(outcome.cause);
  }
}

/** The original configuration and binding issued by the admitted native Runtime. @internal */
export interface NativeConfiguredProviderBindingV1 {
  /** The exact trusted configuration supplied by the host caller. */
  readonly providerConfiguration: NativeProviderConfigurationV1;
  /** The exact binding issued by the entry's original Runtime and module custody. */
  readonly binding: NativeProviderBindingV1;
}

/** Inputs retained by Hosting until the actual entry and module owners have been joined. @internal */
export interface NativeConfiguredProviderInputV1 {
  /** Trusted configuration passed unchanged to the actual native Runtime. */
  readonly configuration: NativeProviderConfigurationV1;
  /** Actual provider driver passed unchanged to the actual native Runtime. */
  readonly driver: NativeProviderDriverV1;
}

/** A configured native host view that preserves the original entry, Runtime and resource objects. @internal */
export interface ConfiguredNativeTargetedHostV1 {
  /** The exact server resource produced by the existing native HTTP lifetime owner. */
  readonly resource: Extract<TargetedHostResource, { readonly kind: "server" }>;
  /** The exact captured entry admitted by the staged loader. */
  readonly entry: ServerRequestEntry;
  /** The exact Runtime view exported by the captured module bridge. */
  readonly nativeRuntime: NativeModuleRuntimeV1;
  /** The original configuration supplied to native Runtime installation. */
  readonly providerConfiguration: NativeProviderConfigurationV1;
  /** The original entry binding returned by native Runtime. */
  readonly binding: NativeProviderBindingV1;
}

/** An admitted request entry and the module lifetime that owns its native work. @internal */
export interface LoadedTargetEntry {
  readonly entry: ServerRequestEntry;
  readonly httpRuntime: NativeModuleRuntimeV1;
  /** Exact configuration and binding, present only when configured startup was admitted. */
  readonly configuredProvider?: NativeConfiguredProviderBindingV1;
  beginClose(): void;
  release(): Promise<void>;
}

interface LoadedNativeTargetEntry {
  readonly loaded: LoadedTargetEntry;
  readonly requestImportHostAdmission?: NativeRequestImportHostAdmissionV1;
  readonly hostSeal?: NativeHostSealV1;
}

/** Authenticated URLs and closure bindings admitted before a captured entry is evaluated. @internal */
export interface NativeEntryAdmission {
  readonly bridgeUrl: string;
  readonly entryUrl: string;
  readonly factoryUrl: string;
  readonly closureBindings: ClosedClosureBindingsV1;
  /** Present only after independent V3 request-import witness reconstruction. */
  readonly requestImportWitness?: unknown;
}

/** Package-private inputs for the shared staged import and module-lifetime protocol. @internal */
export interface NativeEntryLoadCoreInput<
  Entry extends object = ServerRequestEntry,
  Factory extends object = NativeHostingFactoryV1,
  Owner extends object = object,
> {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly exportName: string;
  readonly expectedBuildIdentity: string;
  /** Private pre-entry sealer captured by the fixed native Hosting module. */
  readonly hostSeal?: NativeHostSealV1;
  readonly admit: (
    stagingDirectory: string,
    files: ReadonlyMap<string, Uint8Array>,
  ) => Promise<NativeEntryAdmission>;
  /** Check the original bridge namespace before request-scope/closure admission and entry import. */
  readonly assertBridge?: (namespace: unknown, requestImportWitness?: unknown) => void;
  readonly snapshotEntry?: (value: unknown, expectedBuildIdentity: string) => Entry;
  readonly factoryOwner?: (factory: Factory, entry: Entry) => Owner;
  readonly entryOwner?: (namespace: Record<string, unknown>) => unknown;
  /** Original configuration and driver retained by the host before staged imports begin. */
  readonly configuredProvider?: NativeConfiguredProviderInputV1;
  /** One private caller's lazy ownership handle for this staged load. */
  readonly holder?: NativeLoadHolder;
}

interface NativeRequestScopeDriver {
  run<Result>(store: object, operation: () => Result): Result;
  getStore(): object | undefined;
}

interface NativeOwnerBridgeV3 {
  readonly __hesperia_native_owner_v1: NativeModuleRuntimeV1;
  readonly entryCapability: object;
  readonly moduleCustody: NativeModuleCustodyV1;
  admitClosureBindings(value: unknown): void;
  admitClosureBindings(
    value: unknown,
    requestImportWitness: unknown,
    hostSeal: NativeHostSealV1,
  ): NativeRequestImportHostAdmissionV1;
  isNativeRequestImportOwner?: (owner: object, thunk: Function) => boolean;
  requestOwnedModuleImport?: (owner: object, thunk: Function) => Promise<unknown>;
  admitRequestScope(createScope: () => NativeRequestScopeDriver): void;
  failEntryBootstrap(reason: unknown): void;
}

const configuredProviderRuntimeOperations = Object.freeze([
  "issueConfiguredProviderInstallation",
  "bindConfiguredProvider",
  "beginProviderJobExecution",
  "invokeProviderOperation",
]);

const nativeRuntimeOperations = Object.freeze([
  "consumeEntryCapability",
  "completeEntryConstruction",
  "failEntryConstruction",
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

function assertNativeConfiguredProviderRuntime(runtime: NativeModuleRuntimeV1): void {
  for (const name of configuredProviderRuntimeOperations) {
    const descriptor = Object.getOwnPropertyDescriptor(runtime, name);

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function")
      throw new TypeError("The configured native Runtime is missing " + name);
  }
}

function assertNativeOwnerBridge(
  value: unknown,
  expectedBuildIdentity: string,
  requestImportWitness?: unknown,
): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("The captured native-owner bridge must be its exact module namespace");

  const namespace = value as Record<PropertyKey, unknown>;
  const descriptors = Object.getOwnPropertyDescriptors(namespace);
  const keys = Reflect.ownKeys(descriptors);
  const stringKeys = keys.filter((key): key is string => typeof key === "string");
  const namespaceTag = descriptors[Symbol.toStringTag];
  const expectedExports = [
    "__hesperia_native_owner_v1",
    "version",
    "buildIdentity",
    "entryCapability",
    "moduleCustody",
    "admitClosureBindings",
    "admitRequestScope",
    ...(descriptors.observeSelectedRequest ? ["observeSelectedRequest"] : []),
    "failEntryBootstrap",
    "acquireGraphConstruction",
    "runRequestSessionLifetime",
    "createEntry",
    "ownerForEntry",
    "__hesperiaResumeDescriptors",
    ...(requestImportWitness === undefined
      ? []
      : ["isNativeRequestImportOwner", "requestOwnedModuleImport"]),
  ];

  if (
    stringKeys.length !== expectedExports.length ||
    stringKeys.some((key) => !expectedExports.includes(key)) ||
    keys.length !== stringKeys.length + 1 ||
    !namespaceTag ||
    !("value" in namespaceTag) ||
    namespaceTag.value !== "Module"
  )
    throw new TypeError("The captured native-owner bridge has an unexpected export set");

  const resumeDescriptors = descriptors.__hesperiaResumeDescriptors;

  if (
    !resumeDescriptors ||
    !("value" in resumeDescriptors) ||
    !Array.isArray(resumeDescriptors.value) ||
    Reflect.ownKeys(resumeDescriptors.value).length !== 1 ||
    Object.getOwnPropertyDescriptor(resumeDescriptors.value, "length")?.value !== 0
  )
    throw new TypeError("The captured native-owner bridge has invalid empty resume descriptors");

  const observationDescriptor = descriptors.observeSelectedRequest;

  if (
    observationDescriptor &&
    (!("value" in observationDescriptor) || typeof observationDescriptor.value !== "function")
  )
    throw new TypeError(
      "The captured native-owner bridge has an invalid selected request observer",
    );

  const runtimeDescriptor = descriptors.__hesperia_native_owner_v1;

  if (!runtimeDescriptor || !("value" in runtimeDescriptor))
    throw new TypeError("The captured native-owner bridge has no Runtime view");

  const runtime = runtimeDescriptor.value;

  if (
    runtime === null ||
    typeof runtime !== "object" ||
    Array.isArray(runtime) ||
    Object.getOwnPropertyDescriptor(namespace, "version")?.value !== 3 ||
    Object.getOwnPropertyDescriptor(namespace, "buildIdentity")?.value !== expectedBuildIdentity ||
    Object.getOwnPropertyDescriptor(runtime, "buildIdentity")?.value !== expectedBuildIdentity ||
    Object.getOwnPropertyDescriptor(namespace, "entryCapability")?.value !==
      Object.getOwnPropertyDescriptor(runtime, "entryCapability")?.value
  )
    throw new TypeError("The captured native-owner bridge has a mismatched Runtime identity");

  if (
    requestImportWitness !== undefined &&
    (typeof descriptors.isNativeRequestImportOwner?.value !== "function" ||
      typeof descriptors.requestOwnedModuleImport?.value !== "function")
  )
    throw new TypeError("The captured native-owner bridge has invalid request-import operations");

  for (const name of nativeRuntimeOperations) {
    const descriptor = Object.getOwnPropertyDescriptor(runtime, name);

    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function")
      throw new TypeError("The captured native Runtime is missing " + name);
  }
}

function assertNativeRuntimeRetirementCapability(
  runtime: NativeModuleRuntimeV1,
): asserts runtime is RetiringNativeModuleRuntime {
  const descriptor = Object.getOwnPropertyDescriptor(runtime, "retireUnusedEntryCapability");

  if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function")
    throw new TypeError("The native Runtime cannot retire an unused entry capability");
}

interface NativeHostingFactoryV1 {
  filesystemServerEntryOwner(entry: ServerRequestEntry): object;
}

interface NativeStaticHostingFactoryV1 {
  filesystemStaticServerEntryOwner(
    entry: FilesystemStaticServerEntryV1,
  ): FilesystemStaticServerEntryOwnerV1;
  filesystemStaticRouteSettingsSource(
    entry: FilesystemStaticServerEntryV1,
  ): readonly FilesystemStaticRouteSettingsSourceV1[];
  filesystemStaticRouteHeaders(
    entry: FilesystemStaticServerEntryV1,
    routeId: string,
  ): Headers | undefined;
  selectFilesystemStaticBuildRequest(
    entry: FilesystemStaticServerEntryV1,
    request: Request,
    canonicalMount: string,
  ): Promise<StaticRequestSelectionWithVaryV1>;
  startFilesystemStaticBuildDocument(
    entry: FilesystemStaticServerEntryV1,
    variantId?: string,
  ): BufferedStaticDocumentOperation;
}

interface NativeStaticEntriesHostingFactoryV1 {
  filesystemStaticEntriesEntryOwner(
    entry: FilesystemStaticEntriesEntryV1,
  ): FilesystemStaticEntriesEntryOwnerV1;
  filesystemStaticEntriesCallbackSource(
    entry: FilesystemStaticEntriesEntryV1,
  ): FilesystemStaticEntriesCallbackSourceV1;
  startFilesystemStaticEntries(
    entry: FilesystemStaticEntriesEntryV1,
    expectedEntriesCallback: FilesystemStaticEntriesCallbackV1,
  ): FilesystemStaticEntriesOperationV1;
}

export interface NativeStaticSourceCaptureV1 {
  readonly entry: { readonly artifactPath: "static-entry.mjs"; readonly exportName: string };
  readonly verifiedServerFiles: ReadonlyMap<string, Blob>;
}

interface NativeStaticEntryLoadBaseV1 {
  /** Existing native source capture supplied before any static HTML is sealed. */
  readonly native: NativeStaticSourceCaptureV1;
  /** Actual unsealed paired-resume private-source capture. */
  readonly privateQualification: NativeStaticPrivateQualificationV1;
  /** Actual pre-render managed files and their captured Hosting asset records. */
  readonly managed: {
    readonly files: ReadonlyMap<string, Blob>;
    readonly assets: readonly HostingAssetRecord[];
  };
  /** Actual authored public bytes and the selected public-file inventory. */
  readonly authoredPublic: {
    readonly files: ReadonlyMap<string, Blob>;
    readonly records: readonly HostingPublicFileRecord[];
  };
  /** Policy resolved from the same actual Bun/Hono target capture. */
  readonly policy: NativeTargetPolicyV1;
}

/**
 * Final static source load with exactly one legacy bootstrap or one finite population.
 *
 * Finite graph witnesses are one-per-plan, in population order; the empty plan array has an empty witness array.
 * @internal
 */
export type NativeStaticEntryLoadInputV1 =
  | (NativeStaticEntryLoadBaseV1 & {
      /** Legacy singleton frame retained for existing captured static inputs. */
      readonly bootstrap: FilesystemStaticBootstrapPlanV1;
      readonly population?: never;
      /** Same-pass passive graph witnesses for declared singleton row inputs, when present. */
      readonly identityGraphs?: readonly unknown[];
    })
  | (NativeStaticEntryLoadBaseV1 & {
      /** Complete authenticated zero-to-many static population. */
      readonly population: FilesystemStaticBuildPopulationV1;
      readonly bootstrap?: never;
      /** One same-pass passive graph witness for every finite population plan. */
      readonly identityGraphs: readonly unknown[];
    });

export interface LoadedNativeStaticEntryV1 {
  readonly entry: FilesystemStaticServerEntryV1;
  readonly owner: FilesystemStaticServerEntryOwnerV1;
  /** Original route namespaces and their captured settings from this exact static entry. */
  readonly routeSettingsSource: readonly FilesystemStaticRouteSettingsSourceV1[];
  /** Resolve the captured literal header layers for a matched route. */
  routeHeaders(routeId: string): Headers | undefined;
  /** Resolve one actual request against the entry's own manifest and input declarations. */
  selectRequest(
    request: Request,
    canonicalMount: string,
  ): Promise<StaticRequestSelectionWithVaryV1>;
  /** Select one captured variant; omitting the ID is valid only for one plan. */
  startDocument(variantId?: string): BufferedStaticDocumentOperation;
  beginClose(): void;
  release(): Promise<void>;
}

export interface NativeStaticEntriesLoadInputV1 {
  readonly policy: NativeTargetPolicyV1;
  readonly buildIdentity: string;
  readonly routeId: string;
  readonly importerArtifactPath: string;
  readonly routeArtifactPath: string;
  readonly bridgeArtifactPath: string;
  readonly compilerRuntimeImport: NativeStaticEntriesCompilerRuntimeImportV1;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  readonly nativeFiles: ReadonlyMap<string, Uint8Array>;
  readonly resumeQualificationFiles: ReadonlyMap<string, Uint8Array>;
}

export interface LoadedNativeStaticEntriesEntryV1 {
  readonly entry: FilesystemStaticEntriesEntryV1;
  readonly owner: FilesystemStaticEntriesEntryOwnerV1;
  readonly entryNamespace: Record<string, unknown>;
  readonly callbackSource: FilesystemStaticEntriesCallbackSourceV1;
  startEntries(
    expectedEntriesCallback: FilesystemStaticEntriesCallbackV1,
  ): FilesystemStaticEntriesOperationV1;
  beginClose(): void;
  release(): Promise<void>;
}

function defaultNativeFactoryOwner<Owner extends object>(factory: object, entry: object): Owner {
  const ownerFactory = Reflect.get(factory, "filesystemServerEntryOwner");

  if (typeof ownerFactory !== "function")
    throw new TypeError("The captured Hosting factory has no ordinary server-entry owner");

  const owner = Reflect.apply(ownerFactory, factory, [entry]);

  if (owner === null || typeof owner !== "object")
    throw new TypeError("The captured Hosting factory returned no ordinary server-entry owner");

  return owner as Owner;
}

interface LoadedNativeEntryCore<
  Entry extends object,
  Factory extends object,
  Owner extends object,
> {
  readonly entry: Entry;
  readonly entryNamespace: Record<string, unknown>;
  readonly factory: Factory;
  readonly owner: Owner;
  readonly httpRuntime: NativeModuleRuntimeV1;
  readonly configuredProvider?: NativeConfiguredProviderBindingV1;
  beginClose(): void;
  release(): Promise<void>;
}

interface LoadedNativeEntryCoreResult<
  Entry extends object,
  Factory extends object,
  Owner extends object,
> {
  readonly loaded: LoadedNativeEntryCore<Entry, Factory, Owner>;
  readonly requestImportHostAdmission?: NativeRequestImportHostAdmissionV1;
  readonly hostSeal?: NativeHostSealV1;
}

type OriginalNativeImportOutcome =
  | { readonly kind: "fulfilled"; readonly value: unknown }
  | { readonly kind: "rejected"; readonly cause: unknown };

interface OriginalNativeImportTransaction {
  readonly phase: "bridge" | "entry" | "factory";
  original?: Promise<unknown>;
  outcome?: OriginalNativeImportOutcome;
  invocationFailure?: { readonly cause: unknown };
  observerFailure?: { readonly cause: unknown };
}

/**
 * Authenticate the installed framework graph, generated bridge Program and final closure bindings
 * before staging or evaluating captured code. The exact loaded Runtime view joins native HTTP work;
 * staging remains owned when actual module, request or transport retirement is incomplete.
 * @param build - Target-bound native server capture, verified again before loading.
 * @param selection - Explicit mount captured before any byte read.
 * @param deployment - Already validated resolved deployment retained by the V4 caller.
 * @returns The gated server host only when an authenticated native loader admits the entry.
 * @throws Through rejection for invalid captures, runtime mismatch or an unauthenticated bridge.
 * @internal
 */
export function createNativeTargetedHost(
  build: unknown,
  selection?: HostSelection,
  deployment?: ResolvedDeploymentV1,
): Promise<Extract<TargetedHostResource, { readonly kind: "server" }>>;
/**
 * Load a target entry and bind its retained provider through the entry's original Runtime.
 *
 * @param build - Target-bound native server capture, verified before staged loading.
 * @param selection - Explicit mount captured before any byte read.
 * @param deployment - Already validated resolved deployment retained by the V4 caller.
 * @param configuredProvider - Original configuration and driver retained before asynchronous loading.
 * @returns A frozen view of the exact resource, entry, Runtime and provider binding.
 * @throws Through rejection for admission, binding, host construction or incomplete retirement.
 * @internal
 */
export function createNativeTargetedHost(
  build: unknown,
  selection: HostSelection | undefined,
  deployment: ResolvedDeploymentV1 | undefined,
  configuredProvider: NativeConfiguredProviderInputV1,
): Promise<ConfiguredNativeTargetedHostV1>;
export function createNativeTargetedHost(
  build: unknown,
  selection?: HostSelection,
  deployment?: ResolvedDeploymentV1,
  configuredProvider?: NativeConfiguredProviderInputV1,
): Promise<
  Extract<TargetedHostResource, { readonly kind: "server" }> | ConfiguredNativeTargetedHostV1
> {
  return openNativeTargetedHost(build, selection, deployment, configuredProvider, false);
}

export function createOrdinaryNativeTargetedHost(
  build: unknown,
  selection: HostSelection | undefined,
  deployment: ResolvedDeploymentV1 | undefined,
): Promise<Extract<TargetedHostResource, { readonly kind: "server" }>> {
  return openNativeTargetedHost(build, selection, deployment, undefined, true);
}

function openNativeTargetedHost(
  build: unknown,
  selection: HostSelection | undefined,
  deployment: ResolvedDeploymentV1 | undefined,
  configuredProvider: undefined,
  shareClosureRead: boolean,
): Promise<Extract<TargetedHostResource, { readonly kind: "server" }>>;
function openNativeTargetedHost(
  build: unknown,
  selection: HostSelection | undefined,
  deployment: ResolvedDeploymentV1 | undefined,
  configuredProvider: NativeConfiguredProviderInputV1 | undefined,
  shareClosureRead: boolean,
): Promise<
  Extract<TargetedHostResource, { readonly kind: "server" }> | ConfiguredNativeTargetedHostV1
>;
async function openNativeTargetedHost(
  build: unknown,
  selection: HostSelection | undefined,
  deployment: ResolvedDeploymentV1 | undefined,
  configuredProvider: NativeConfiguredProviderInputV1 | undefined,
  shareClosureRead: boolean,
): Promise<
  Extract<TargetedHostResource, { readonly kind: "server" }> | ConfiguredNativeTargetedHostV1
> {
  const capturedHostSeal = captureNativeHostSealV1();
  const configuredProviderInput = configuredProvider
    ? Object.freeze({
        configuration: configuredProvider.configuration,
        driver: configuredProvider.driver,
      })
    : undefined;
  const selected = snapshotHostSelection(selection);
  const captured = await validateTargetedCapturedBuild(build);

  if (captured.control.kind !== "server" || !("serverFiles" in captured.inventory))
    throw new TypeError("Native hosting requires its Node/Bun server control and inventory");

  const control = captured.control;
  const inventory = captured.inventory;
  const hosting = inventory.hosting;
  const expectedMountPathname =
    deployment?.mountPathname ?? selected?.mountURL ?? hosting.standaloneMountURL;
  const runtime = control.productionTarget.declaration.runtime;

  if (runtime !== "node" && runtime !== "bun")
    throw new TypeError("Native hosting requires its Node/Bun server control and inventory");

  const firstPage = hosting.serverPages[0];
  const serverEntry = firstPage?.serverEntry ?? hosting.routeData?.serverEntry;
  const buildIdentity = hosting.buildIdentity ?? firstPage?.buildIdentity;

  if (!serverEntry || !buildIdentity)
    throw new TypeError("Native hosting requires a captured server or route-data entry");

  const policy = resolveNativeTargetPolicy(control.productionTarget.declaration);

  for (const page of hosting.serverPages)
    if (page.version === 2)
      assertProgressivePolicyMatchesProfile(page.progressivePolicy, policy.progressivePolicy);

  const runningBun = typeof process.versions.bun === "string";
  const actualRuntime = runningBun ? "bun" : "node";
  const actualVersion = runningBun ? process.versions.bun : process.versions.node;

  if (typeof actualVersion !== "string" || actualVersion.length === 0)
    throw new TypeError(
      `captured-target-incompatible: ${runtime} capture (${policy.runtimeVersion}) requires a Node or Bun executor; observed ${actualRuntime} without a runtime version`,
    );

  let loaded: LoadedNativeTargetEntry | undefined;
  const executor: ServerEntryExecutor = async (input) => {
    loaded = await loadNativeEntry(
      input,
      policy,
      buildIdentity,
      inventory.files,
      hosting,
      configuredProviderInput,
      capturedHostSeal,
      shareClosureRead,
    );

    return loaded.loaded.entry;
  };
  let host: AsyncServerApplicationHost;

  try {
    host = await createNativeApplicationHost(
      inventory,
      selected,
      executor,
      deployment,
      () => loaded?.hostSeal,
    );
  } catch (cause) {
    if (loaded) {
      try {
        await loaded.loaded.release();
      } catch (cleanup) {
        throw new AggregateError(
          [cause, cleanup],
          "Native host construction cannot retire its entry",
        );
      }
    }

    throw cause;
  }

  const { loaded: owned, requestImportHostAdmission } = loaded!;

  if (configuredProvider) {
    const configured = owned.configuredProvider;

    if (!configured) {
      const cause = new TypeError("Configured native hosting did not retain its entry binding");

      try {
        await owned.release();
      } catch (cleanup) {
        throw new AggregateError(
          [cause, cleanup],
          "Configured native host construction cannot retire its entry",
        );
      }

      throw cause;
    }

    let resource: Extract<TargetedHostResource, { readonly kind: "server" }>;

    try {
      resource = createNativeHttpHostResource(
        host,
        owned,
        requestImportHostAdmission,
        expectedMountPathname,
        loaded!.hostSeal,
      );
    } catch (cause) {
      return releaseNativeEntryAfterHostBindingFailure(owned, cause);
    }

    return sealNativeHostValueV1(
      {
        resource,
        entry: owned.entry,
        nativeRuntime: owned.httpRuntime,
        providerConfiguration: configured.providerConfiguration,
        binding: configured.binding,
      },
      loaded!.hostSeal,
    );
  }

  try {
    return createNativeHttpHostResource(
      host,
      owned,
      requestImportHostAdmission,
      expectedMountPathname,
      loaded!.hostSeal,
    );
  } catch (cause) {
    return releaseNativeEntryAfterHostBindingFailure(owned, cause);
  }
}

async function releaseNativeEntryAfterHostBindingFailure(
  loaded: LoadedTargetEntry,
  cause: unknown,
): Promise<never> {
  try {
    await loaded.release();
  } catch (cleanup) {
    throw new AggregateError([cause, cleanup], "Native host binding cannot retire its entry");
  }

  throw cause;
}

/**
 * Attach the existing request and module lifetime to an already composed server Fetch host.
 * This is a package-private composition point for callers that have independently admitted the
 * exact loaded entry; it does not validate captures or create another ownership protocol.
 *
 * @param host - The actual Fetch host composed over the selected server capture.
 * @param owned - The exact loaded entry and its original Runtime view.
 * @param requestImportHostAdmission - Optional closure-bound Native import admission returned by
 * the same authenticated bridge that admitted the captured target.
 * @param expectedMountPathname - Canonical mount captured before entry evaluation; required when
 * the parent-issued request-import admission is present.
 * @returns The server resource that owns request, transport and module retirement.
 * @internal
 */
export function createNativeHttpHostResource(
  host: AsyncServerApplicationHost,
  owned: LoadedTargetEntry,
  requestImportHostAdmission?: NativeRequestImportHostAdmissionV1,
  expectedMountPathname?: string,
  hostSeal?: NativeHostSealV1,
): Extract<TargetedHostResource, { readonly kind: "server" }> {
  if ((hostSeal !== undefined) !== (requestImportHostAdmission !== undefined))
    throw new TypeError("Native request-import admission and its Host sealer must be paired");

  let mount: AsyncServerApplicationHost["mount"];

  if (requestImportHostAdmission) {
    if (typeof expectedMountPathname !== "string")
      throw new TypeError("Native request-import admission requires its captured mount pathname");

    mount = readNativeHostMount(host, expectedMountPathname);
  } else {
    mount = host.mount;
  }

  let open = true;
  let active = 0;
  let closing: Promise<void> | undefined;
  let finishDrain: (() => void) | undefined;
  let resource!: Extract<TargetedHostResource, { readonly kind: "server" }>;
  const gated = sealNativeHostValueV1(
    {
      generatedAssets: host.generatedAssets,
      mount,
      handle(request: Request): Promise<Response | undefined> {
        if (!open) return Promise.reject(new TypeError("The targeted native host is closed"));

        active++;

        return dispatchUnacknowledgedHttpRequest(resource, request).finally(() => {
          active--;

          if (!open && active === 0) finishDrain?.();
        });
      },
    },
    hostSeal,
  );

  resource = sealNativeHostValueV1(
    {
      kind: "server" as const,
      host: gated,
      close(): Promise<void> {
        if (closing) return closing;

        let resolveClose!: () => void;
        let rejectClose!: (cause: unknown) => void;

        closing = new Promise<void>((resolve, reject) => {
          resolveClose = resolve;
          rejectClose = reject;
        });
        open = false;

        const failures: unknown[] = [];

        beginNativeHttpClose(resource);

        try {
          owned.beginClose();
        } catch (cause) {
          failures.push(cause);
        }

        const drain =
          active === 0
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                finishDrain = resolve;
              });

        void Promise.allSettled([
          drain,
          drainNativeHttpHost(resource),
          drainNativeHttpRequestScopes(resource),
        ]).then(async (outcomes) => {
          for (const outcome of outcomes)
            if (outcome.status === "rejected") failures.push(outcome.reason);

          try {
            await owned.release();
          } catch (cause) {
            failures.push(cause);
          }

          if (failures.length === 1) rejectClose(failures[0]);
          else if (failures.length > 1)
            rejectClose(new AggregateError(failures, "Native HTTP host retirement failed"));
          else resolveClose();
        });

        return closing;
      },
    },
    hostSeal,
  );

  bindNativeHttpHost(
    resource,
    host,
    owned.entry,
    owned.httpRuntime,
    requestImportHostAdmission,
    mount,
  );

  return resource;
}

async function loadNativeEntry(
  input: Parameters<ServerEntryExecutor>[0],
  policy: NativeTargetPolicyV1,
  expectedBuildIdentity: string,
  browserFiles: ReadonlyMap<string, Blob>,
  hosting: HostingRecordV3,
  configuredProvider: NativeConfiguredProviderInputV1 | undefined,
  hostSeal: NativeHostSealV1 | undefined,
  shareClosureRead: boolean,
): Promise<LoadedNativeTargetEntry> {
  const files = new Map<string, Uint8Array>();

  for (const [path, blob] of input.verifiedServerFiles)
    files.set(path, new Uint8Array(await blob.arrayBuffer()));

  const result = await loadNativeEntryCore({
    files,
    exportName: input.entry.exportName,
    expectedBuildIdentity,
    ...(hostSeal ? { hostSeal } : {}),
    factoryOwner: (factory, entry) => factory.filesystemServerEntryOwner(entry),
    ...(configuredProvider ? { configuredProvider } : {}),
    assertBridge: (namespace, requestImportWitness) =>
      assertNativeOwnerBridge(namespace, expectedBuildIdentity, requestImportWitness),
    admit: async (directory, stagedFiles) => {
      const { verifyNativeFrameworkCapture, verifyOrdinaryNativeFrameworkCapture } =
        await import("./native-framework-capture.ts");
      const ordinary = shareClosureRead
        ? await verifyOrdinaryNativeFrameworkCapture(
            directory,
            input.entry.path,
            stagedFiles,
            policy,
            expectedBuildIdentity,
          )
        : undefined;
      const framework =
        ordinary?.framework ??
        (await verifyNativeFrameworkCapture(
          directory,
          input.entry.path,
          stagedFiles,
          policy,
          expectedBuildIdentity,
        ));

      const { verifyNativeClosureRecords, verifyOrdinaryNativeClosureRecords } =
        await import("./native-closure-record.ts");
      const browserCapture = { files: browserFiles, hosting };
      const closureBindings =
        ordinary === undefined
          ? await verifyNativeClosureRecords(
              stagedFiles,
              framework,
              policy,
              expectedBuildIdentity,
              browserCapture,
            )
          : await verifyOrdinaryNativeClosureRecords(
              stagedFiles,
              framework,
              policy,
              expectedBuildIdentity,
              browserCapture,
              ordinary.closureRead,
            );
      const { validateNativeModuleClosure } = await import("./native-module-closure.ts");

      validateNativeModuleClosure(input.entry.path, stagedFiles, directory, policy, framework);

      return {
        bridgeUrl: framework.bridgeUrl,
        entryUrl: framework.entryUrl,
        factoryUrl: framework.factoryUrl,
        closureBindings,
      };
    },
  });

  return sealNativeHostValueV1(
    {
      loaded: result.loaded,
      ...(result.requestImportHostAdmission
        ? { requestImportHostAdmission: result.requestImportHostAdmission }
        : {}),
      ...(result.hostSeal ? { hostSeal: result.hostSeal } : {}),
    },
    result.hostSeal,
  );
}

function snapshotNativeStaticSourceCapture(value: unknown): NativeStaticSourceCaptureV1 {
  const source = nativeStaticSourceRecord(
    value,
    ["entry", "verifiedServerFiles"],
    "native static source capture",
  );
  const entry = nativeStaticSourceRecord(
    source.entry,
    ["artifactPath", "exportName"],
    "native static source entry",
  );

  if (
    entry.artifactPath !== "static-entry.mjs" ||
    typeof entry.exportName !== "string" ||
    !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(entry.exportName)
  )
    throw new TypeError(
      "Native static source must select its fixed entry module and one named export",
    );

  const capturedMap = source.verifiedServerFiles;
  let entries: IterableIterator<unknown>;

  if (capturedMap instanceof Map && Object.getPrototypeOf(capturedMap) === Map.prototype)
    entries = Map.prototype.entries.call(capturedMap) as IterableIterator<unknown>;
  else {
    if (capturedMap === null || typeof capturedMap !== "object" || !Object.isFrozen(capturedMap))
      throw new TypeError("Native static server files must be the frozen verified byte-map view");

    const descriptors = Object.getOwnPropertyDescriptors(capturedMap);
    const keys = Reflect.ownKeys(descriptors);
    const expectedKeys: PropertyKey[] = [
      "size",
      "get",
      "has",
      "entries",
      "keys",
      "values",
      "forEach",
      Symbol.iterator,
    ];

    if (
      keys.length !== expectedKeys.length ||
      expectedKeys.some((key) => {
        const own = Object.getOwnPropertyDescriptor(descriptors, key);

        if (!own || !("value" in own)) return true;

        const descriptor: unknown = own.value;

        return descriptor === null || typeof descriptor !== "object" || !("value" in descriptor);
      }) ||
      typeof descriptors.entries?.value !== "function"
    )
      throw new TypeError("Native static server file view has an unexpected captured-map shape");

    entries = Reflect.apply(
      descriptors.entries.value,
      capturedMap,
      [],
    ) as IterableIterator<unknown>;
  }

  const verifiedServerFiles = new Map<string, Blob>();

  for (const rawEntry of entries) {
    if (!Array.isArray(rawEntry) || rawEntry.length !== 2)
      throw new TypeError("Native static server file map has a malformed entry");

    const [path, blob] = rawEntry;

    if (
      typeof path !== "string" ||
      path.startsWith("/") ||
      path.includes("\\") ||
      path.includes("?") ||
      path.includes("#") ||
      path.includes("\0") ||
      path.split("/").some((part) => part === "" || part === "." || part === "..") ||
      !(blob instanceof Blob) ||
      verifiedServerFiles.has(path)
    )
      throw new TypeError("Native static server file map contains an invalid path or byte entry");

    verifiedServerFiles.set(path, blob);
  }

  if (capturedMap instanceof Map && capturedMap.size !== verifiedServerFiles.size)
    throw new TypeError("Native static source map size changed while being snapshotted");

  return Object.freeze({
    entry: Object.freeze({
      artifactPath: "static-entry.mjs" as const,
      exportName: entry.exportName,
    }),
    verifiedServerFiles,
  });
}

function nativeStaticSourceRecord(
  value: unknown,
  expectedKeys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a data record");

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);

  if (
    keys.length !== expectedKeys.length ||
    keys.some((key) => typeof key !== "string" || !expectedKeys.includes(key))
  )
    throw new TypeError(label + " has an unexpected field set");

  const result: Record<string, unknown> = Object.create(null);

  for (const key of expectedKeys) {
    const descriptor = descriptors[key];

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(label + " contains an accessor or hidden field");

    result[key] = descriptor.value;
  }

  return result;
}

function snapshotNativeStaticEntry(
  value: unknown,
  expectedBuildIdentity: string,
): FilesystemStaticServerEntryV1 {
  const entry = nativeStaticSourceRecord(value, ["buildIdentity"], "native static entry");

  if (typeof entry.buildIdentity !== "string")
    throw new TypeError("The captured native static entry must have a build identity");

  if (entry.buildIdentity !== expectedBuildIdentity)
    throw new TypeError("Native static entry build identity does not match the captured plan");

  return value as FilesystemStaticServerEntryV1;
}

/** Load an authenticated static ESM entry with its original module retirement owner. @internal */
export async function loadNativeStaticEntry(
  input: NativeStaticEntryLoadInputV1,
): Promise<LoadedNativeStaticEntryV1> {
  const { snapshotNativeStaticPrivateQualification, assertNativeStaticBuildPopulationV1 } =
    await import("./native-framework-capture.ts");
  const privateQualification = snapshotNativeStaticPrivateQualification(input.privateQualification);
  const nativeSource = snapshotNativeStaticSourceCapture(input.native);
  const bootstrap = input.bootstrap;
  const population = input.population;
  const hasBootstrap = Object.hasOwn(input, "bootstrap");
  const hasPopulation = Object.hasOwn(input, "population");

  if (
    hasBootstrap === hasPopulation ||
    hasBootstrap !== (bootstrap !== undefined) ||
    hasPopulation !== (population !== undefined)
  )
    throw new TypeError(
      "Static source input must select exactly one legacy bootstrap or finite population",
    );

  const expectedBuildIdentity = population?.buildIdentity ?? bootstrap?.buildIdentity;

  if (typeof expectedBuildIdentity !== "string" || expectedBuildIdentity.length === 0)
    throw new TypeError("Static source input must retain a non-empty build identity");

  if (population !== undefined) {
    assertNativeStaticBuildPopulationV1(population, expectedBuildIdentity);

    if (
      !Array.isArray(input.identityGraphs) ||
      input.identityGraphs.length !== population.plans.length
    )
      throw new TypeError(
        "Finite static source requires one same-pass graph witness per actual plan",
      );
  }

  const entryPath = nativeSource.entry.artifactPath;
  const exportName = nativeSource.entry.exportName;
  const runningBun = typeof process.versions.bun === "string";

  if (
    (bootstrap !== undefined &&
      (bootstrap.target.version !== 1 ||
        bootstrap.target.runtime !== "bun" ||
        bootstrap.target.profile !== "hono")) ||
    input.policy.binding.descriptorIdentity !== "hesperia.target/bun-hono/1" ||
    input.policy.binding.declaration.runtime !== "bun" ||
    !runningBun ||
    process.versions.bun !== input.policy.runtimeVersion
  )
    throw new TypeError("The unsealed static source requires its actual Bun/Hono target cohort");

  if (
    entryPath !== "static-entry.mjs" ||
    !nativeSource.verifiedServerFiles.has(entryPath) ||
    !nativeSource.verifiedServerFiles.has(privateQualification.entryPath)
  )
    throw new TypeError(
      "The unsealed static source omits its actual server entry or private qualification root",
    );

  const files = new Map<string, Uint8Array>();

  for (const [path, blob] of nativeSource.verifiedServerFiles)
    files.set(path, new Uint8Array(await blob.arrayBuffer()));

  const { loaded } = await loadNativeEntryCore<
    FilesystemStaticServerEntryV1,
    NativeStaticHostingFactoryV1,
    FilesystemStaticServerEntryOwnerV1
  >({
    files,
    exportName,
    expectedBuildIdentity,
    snapshotEntry: snapshotNativeStaticEntry,
    factoryOwner: (factory, entry) => factory.filesystemStaticServerEntryOwner(entry),
    entryOwner: (namespace) => namespace.__hesperia_native_entry_owner_v1,
    assertBridge: (namespace) => assertNativeOwnerBridge(namespace, expectedBuildIdentity),
    admit: async (directory, stagedFiles) => {
      const { verifyNativeStaticFrameworkCapture } = await import("./native-framework-capture.ts");
      const framework = await verifyNativeStaticFrameworkCapture(
        directory,
        entryPath,
        stagedFiles,
        input.policy,
        expectedBuildIdentity,
        privateQualification,
      );

      const { verifyNativeStaticClosureRecords } = await import("./native-closure-record.ts");
      let closureBindings: ClosedClosureBindingsV1;

      if (population !== undefined) {
        const identityGraphs = input.identityGraphs;

        if (identityGraphs === undefined)
          throw new TypeError("Finite static source graph witnesses were lost before verification");

        closureBindings = await verifyNativeStaticClosureRecords(
          stagedFiles,
          framework,
          input.policy,
          expectedBuildIdentity,
          {
            population,
            identityGraphs,
            privateQualification,
            managed: input.managed,
            authoredPublic: input.authoredPublic,
          },
        );
      } else if (bootstrap !== undefined) {
        closureBindings = await verifyNativeStaticClosureRecords(
          stagedFiles,
          framework,
          input.policy,
          expectedBuildIdentity,
          {
            bootstrap,
            ...(input.identityGraphs === undefined ? {} : { identityGraphs: input.identityGraphs }),
            privateQualification,
            managed: input.managed,
            authoredPublic: input.authoredPublic,
          },
        );
      } else throw new TypeError("Static source selection lost its verified population");

      const { validateNativeStaticModuleClosure } = await import("./native-module-closure.ts");

      validateNativeStaticModuleClosure(
        entryPath,
        stagedFiles,
        directory,
        input.policy,
        framework,
        privateQualification.entryPath,
      );

      return {
        bridgeUrl: framework.bridgeUrl,
        entryUrl: framework.entryUrl,
        factoryUrl: framework.factoryUrl,
        closureBindings,
      };
    },
  });

  let routeSettingsSource: readonly FilesystemStaticRouteSettingsSourceV1[];

  try {
    routeSettingsSource = loaded.factory.filesystemStaticRouteSettingsSource(loaded.entry);
  } catch (cause) {
    loaded.beginClose();

    try {
      await loaded.release();
    } catch (cleanupFailure) {
      throw new AggregateError(
        [cause, cleanupFailure],
        "Static route settings and Native retirement failed",
      );
    }

    throw cause;
  }

  return Object.freeze({
    entry: loaded.entry,
    owner: loaded.owner,
    routeSettingsSource,
    routeHeaders: (routeId: string) =>
      loaded.factory.filesystemStaticRouteHeaders(loaded.entry, routeId),
    selectRequest: (request: Request, canonicalMount: string) =>
      loaded.factory.selectFilesystemStaticBuildRequest(loaded.entry, request, canonicalMount),
    startDocument: (variantId?: string) =>
      variantId === undefined
        ? loaded.factory.startFilesystemStaticBuildDocument(loaded.entry)
        : loaded.factory.startFilesystemStaticBuildDocument(loaded.entry, variantId),
    beginClose: loaded.beginClose,
    release: loaded.release,
  });
}

/** Restore issuer-captured passive inputs, then verify the Native entry before importing it. @internal */
export async function loadNativeStaticEntryForReadback(
  build: TargetedStaticCapturedBuildV1,
): Promise<LoadedNativeStaticEntryV1> {
  const captured = await validateTargetedStaticCapturedBuild(build);
  const evidenceFile = captured.inventory.serverFiles.get("closure-evidence.json");

  if (!evidenceFile) throw new TypeError("Static readback has no captured closure evidence");

  const source = await evidenceFile.text();
  const parsed: unknown = JSON.parse(source);

  if (JSON.stringify(parsed) + "\n" !== source)
    throw new TypeError("Static readback evidence must retain its exact JSON encoding");

  const field = (value: unknown, name: string): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError("Static readback has no " + name + " owner record");

    const descriptor = Object.getOwnPropertyDescriptor(value, name);

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError("Static readback has no own-data " + name);

    return descriptor.value;
  };
  const output = field(parsed, "outputCapture");
  const selection = field(output, "staticReadbackSelection");
  const kind = field(selection, "kind");
  const { snapshotNativeStaticPrivateQualification } =
    await import("./native-framework-capture.ts");
  const privateQualification = snapshotNativeStaticPrivateQualification(
    field(output, "privateQualification"),
  );
  const shared = {
    native: {
      entry: { artifactPath: "static-entry.mjs" as const, exportName: "default" },
      verifiedServerFiles: captured.inventory.serverFiles,
    },
    privateQualification,
    managed: {
      files: new Map(captured.inventory.files),
      assets: captured.control.hosting.managedFiles,
    },
    authoredPublic: {
      files: new Map(captured.inventory.publicFiles),
      records: captured.control.hosting.publicFiles,
    },
    policy: resolveNativeTargetPolicy(captured.control.productionTarget.declaration),
  };

  if (kind === "population") {
    const retained = nativeStaticSourceRecord(
      selection,
      [
        "version",
        "kind",
        "populationGraph",
        "identityGraphs",
        ...(Object.hasOwn(selection as object, "routeHeaders") ? ["routeHeaders"] : []),
        ...(Object.hasOwn(selection as object, "staticLoads") ? ["staticLoads"] : []),
      ],
      "static population readback selection",
    );

    if (retained.version !== 1 || !Array.isArray(retained.identityGraphs))
      throw new TypeError("Static readback has incomplete issuer population graphs");

    const population = restoreStaticIdentityGraphV1(
      retained.populationGraph,
    ) as FilesystemStaticBuildPopulationV1;

    if (field(population, "buildIdentity") !== captured.control.hosting.buildIdentity)
      throw new TypeError("Static readback population belongs to another captured build");

    return loadNativeStaticEntry({
      ...shared,
      population,
      identityGraphs: retained.identityGraphs,
    });
  }

  if (kind === "bootstrap") {
    const retained = nativeStaticSourceRecord(
      selection,
      [
        "version",
        "kind",
        "bootstrapGraph",
        ...(Object.hasOwn(selection as object, "routeHeaders") ? ["routeHeaders"] : []),
        ...(Object.hasOwn(selection as object, "staticLoads") ? ["staticLoads"] : []),
      ],
      "static bootstrap readback selection",
    );

    if (retained.version !== 1)
      throw new TypeError("Static readback has an unsupported issuer bootstrap graph");

    const bootstrap = restoreStaticIdentityGraphV1(
      retained.bootstrapGraph,
    ) as FilesystemStaticBootstrapPlanV1;

    if (field(bootstrap, "buildIdentity") !== captured.control.hosting.buildIdentity)
      throw new TypeError("Static readback bootstrap belongs to another captured build");

    return loadNativeStaticEntry({ ...shared, bootstrap });
  }

  throw new TypeError("Static readback has no supported issuer selection");
}

/** Copy the original Native byte map so admission and staging use the same bytes. */
function snapshotNativeStaticEntriesFiles(
  value: ReadonlyMap<string, Uint8Array>,
): Map<string, Uint8Array> {
  if (!(value instanceof Map) || Object.getPrototypeOf(value) !== Map.prototype)
    throw new TypeError("Static entries Native files must be an original byte Map");

  const files = new Map<string, Uint8Array>();

  for (const [path, bytes] of Map.prototype.entries.call(value)) {
    if (
      typeof path !== "string" ||
      path.length === 0 ||
      typeof bytes !== "object" ||
      bytes === null ||
      !(bytes instanceof Uint8Array)
    )
      throw new TypeError("Static entries Native files must contain path and byte pairs");

    files.set(path, new Uint8Array(bytes));
  }

  return files;
}
function snapshotNativeStaticEntriesQualificationFiles(
  value: ReadonlyMap<string, Uint8Array>,
): Map<string, Uint8Array> {
  if (!(value instanceof Map) || Object.getPrototypeOf(value) !== Map.prototype)
    throw new TypeError("Static entries qualification files must be an original byte Map");

  const files = new Map<string, Uint8Array>();

  for (const [path, bytes] of Map.prototype.entries.call(value)) {
    if (
      typeof path !== "string" ||
      path.length === 0 ||
      typeof bytes !== "object" ||
      bytes === null ||
      !(bytes instanceof Uint8Array)
    )
      throw new TypeError("Static entries qualification files must contain path and byte pairs");

    files.set(path, new Uint8Array(bytes));
  }

  return files;
}

function isFilesystemStaticEntriesEntryV1(
  value: unknown,
  expectedBuildIdentity: string,
): value is FilesystemStaticEntriesEntryV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;

  const keys = Reflect.ownKeys(value);
  const descriptor = Object.getOwnPropertyDescriptor(value, "buildIdentity");

  return (
    keys.length === 1 &&
    keys[0] === "buildIdentity" &&
    descriptor !== undefined &&
    "value" in descriptor &&
    descriptor.enumerable === true &&
    descriptor.value === expectedBuildIdentity
  );
}

function snapshotNativeStaticEntriesEntry(
  value: unknown,
  expectedBuildIdentity: string,
): FilesystemStaticEntriesEntryV1 {
  if (!isFilesystemStaticEntriesEntryV1(value, expectedBuildIdentity))
    throw new TypeError("The captured static entries export has another build identity");

  return value;
}

/**
 * Authenticate and load the row-independent static entries producer before any entry code is imported.
 *
 * The early Native file map has its own closure-evidence.json and must not contain final plans,
 * bootstraps, rows, or rendered output. The returned callback-source view keeps the original ESM
 * namespaces and callback references for the coordinator's live PreparedNativeEmission join.
 *
 * @param input - Exact target, selected route artifacts, policy, and distinct early byte cohort.
 * @returns The actual Native-associated entry and original callback references.
 * @throws TypeError or an import rejection when the pre-row source, policy, graph, or owner differs.
 * @internal
 */
export async function loadNativeStaticEntriesEntry(
  input: NativeStaticEntriesLoadInputV1,
): Promise<LoadedNativeStaticEntriesEntryV1> {
  const runningBun = typeof process.versions.bun === "string";

  if (
    typeof input.buildIdentity !== "string" ||
    input.buildIdentity.length === 0 ||
    typeof input.routeId !== "string" ||
    input.routeId.length === 0 ||
    input.policy.binding.descriptorIdentity !== "hesperia.target/bun-hono/1" ||
    input.policy.binding.declaration.runtime !== "bun" ||
    !runningBun ||
    process.versions.bun !== input.policy.runtimeVersion ||
    input.bridgeArtifactPath !== "__hesperia_native_owner_v1.mjs" ||
    input.maxBoundaryCount !== input.policy.progressivePolicy.maxBoundaryCount ||
    !Number.isSafeInteger(input.maxBoundaryCount) ||
    input.maxBoundaryCount <= 0 ||
    input.projectPolicy === null ||
    typeof input.projectPolicy !== "object" ||
    !Object.isFrozen(input.projectPolicy)
  )
    throw new TypeError("Static entries require the actual Bun/Hono pre-row target cohort");

  const entryPath = "static-entries-entry.mjs";
  const files = snapshotNativeStaticEntriesFiles(input.nativeFiles);
  const resumeQualificationFiles = snapshotNativeStaticEntriesQualificationFiles(
    input.resumeQualificationFiles,
  );
  const route: NativeStaticEntriesFrameworkRouteV1 = Object.freeze({
    routeId: input.routeId,
    importerArtifactPath: input.importerArtifactPath,
    routeArtifactPath: input.routeArtifactPath,
    bridgeArtifactPath: input.bridgeArtifactPath,
  });
  const { loaded } = await loadNativeEntryCore<
    FilesystemStaticEntriesEntryV1,
    NativeStaticEntriesHostingFactoryV1,
    FilesystemStaticEntriesEntryOwnerV1
  >({
    files,
    exportName: "default",
    expectedBuildIdentity: input.buildIdentity,
    snapshotEntry: snapshotNativeStaticEntriesEntry,
    factoryOwner: (factory, entry) => factory.filesystemStaticEntriesEntryOwner(entry),
    entryOwner: (namespace) => namespace.__hesperia_native_entry_owner_v1,
    assertBridge: (namespace) => assertNativeOwnerBridge(namespace, input.buildIdentity),
    admit: async (directory, stagedFiles) => {
      const { verifyNativeStaticEntriesFrameworkCapture } =
        await import("./native-framework-capture.ts");
      const framework = await verifyNativeStaticEntriesFrameworkCapture(
        directory,
        entryPath,
        stagedFiles,
        input.policy,
        input.buildIdentity,
        route,
        input.compilerRuntimeImport,
      );
      const { verifyNativeStaticEntriesClosureRecords } =
        await import("./native-closure-record.ts");
      const closureBindings = await verifyNativeStaticEntriesClosureRecords(
        stagedFiles,
        resumeQualificationFiles,
        framework,
        input.policy,
        input.buildIdentity,
        {
          routeId: input.routeId,
          importerArtifactPath: input.importerArtifactPath,
          routeArtifactPath: input.routeArtifactPath,
          bridgeArtifactPath: input.bridgeArtifactPath,
          compilerRuntimeImport: input.compilerRuntimeImport,
          projectPolicy: input.projectPolicy,
          maxBoundaryCount: input.maxBoundaryCount,
        },
      );
      const { validateNativeStaticEntriesModuleClosure } =
        await import("./native-module-closure.ts");

      validateNativeStaticEntriesModuleClosure(
        entryPath,
        stagedFiles,
        directory,
        input.policy,
        framework,
        route,
        input.projectPolicy,
        input.maxBoundaryCount,
      );

      return {
        bridgeUrl: framework.bridgeUrl,
        entryUrl: framework.entryUrl,
        factoryUrl: framework.factoryUrl,
        closureBindings,
      };
    },
  });
  let callbackSource: FilesystemStaticEntriesCallbackSourceV1;

  try {
    callbackSource = loaded.factory.filesystemStaticEntriesCallbackSource(loaded.entry);
  } catch (cause) {
    loaded.beginClose();

    try {
      await loaded.release();
    } catch (cleanupFailure) {
      throw new AggregateError(
        [cause, cleanupFailure],
        "Static entries callback-source read and module retirement failed",
      );
    }

    throw cause;
  }

  if (loaded.entryNamespace.default !== loaded.entry) {
    const failure = new TypeError(
      "The original static entries namespace does not retain its loaded entry",
    );

    loaded.beginClose();

    try {
      await loaded.release();
    } catch (cleanupFailure) {
      throw new AggregateError(
        [failure, cleanupFailure],
        "Static entries namespace check and module retirement failed",
      );
    }

    throw failure;
  }

  return Object.freeze({
    entry: loaded.entry,
    owner: loaded.owner,
    entryNamespace: loaded.entryNamespace,
    callbackSource,
    startEntries(expectedEntriesCallback: FilesystemStaticEntriesCallbackV1) {
      if (expectedEntriesCallback !== callbackSource.entriesCallback)
        throw new TypeError("The selected entries callback differs from the loaded original");

      return loaded.factory.startFilesystemStaticEntries(loaded.entry, expectedEntriesCallback);
    },
    beginClose: loaded.beginClose,
    release: loaded.release,
  });
}

/**
 * Admit a capture-specific module graph, then run the shared original-import and retirement protocol.
 * The byte map and callback are already-owned inputs; the callback must authenticate its URLs and
 * closure bindings before this function writes or imports staged code. This core does not authenticate
 * them itself. Production and private development composition use this same lifecycle owner.
 *
 * @param input - Exact captured bytes, dispatcher identity and pre-evaluation admission callback.
 * @returns The loaded entry and its retained native Runtime lifetime.
 * @throws Rejection for admission, import or identity failure; cleanup errors remain attached and
 * staging is retained when retirement after evaluation cannot be proven.
 * @internal
 */
export async function loadNativeEntryCore<
  Entry extends object = ServerRequestEntry,
  Factory extends object = NativeHostingFactoryV1,
  Owner extends object = object,
>(
  input: NativeEntryLoadCoreInput<Entry, Factory, Owner>,
): Promise<LoadedNativeEntryCoreResult<Entry, Factory, Owner>> {
  const { files, exportName, expectedBuildIdentity, admit, assertBridge } = input;
  const holderState = input.holder ? claimNativeLoadHolder(input.holder) : undefined;
  const configuredProviderInput = input.configuredProvider;
  const configuredProvider = configuredProviderInput
    ? Object.freeze({
        configuration: configuredProviderInput.configuration,
        driver: configuredProviderInput.driver,
      })
    : undefined;
  const transactionFailures: unknown[] = [];
  const nativeImportTransactions: OriginalNativeImportTransaction[] = [];
  let evaluated = false;
  let bridgeNamespace: NativeOwnerBridgeV3 | undefined;
  let requestImportHostAdmission: NativeRequestImportHostAdmissionV1 | undefined;
  let requestImportHostSeal: NativeHostSealV1 | undefined;
  let bridgeAuthenticated = false;
  let beginEntryImportInvoked = false;
  let entryCapabilityRetirementAttempted = false;
  let nativeRuntime: NativeModuleRuntimeV1 | undefined;
  let nativeRuntimeCloseInvoked = false;
  let nativeRuntimeCloseFailure: { readonly cause: unknown } | undefined;

  const beginNativeRuntimeClose = (): void => {
    if (nativeRuntimeCloseInvoked || !nativeRuntime) return;

    nativeRuntimeCloseInvoked = true;

    try {
      nativeRuntime.beginClose();
    } catch (cause) {
      nativeRuntimeCloseFailure = { cause };
    }
  };

  const closeIfHolderRequestedBeforeEntry = (): void => {
    if (!holderState?.[nativeLoadHolderIsClosing]()) return;

    let retired = false;

    if (!entryCapabilityRetirementAttempted) {
      entryCapabilityRetirementAttempted = true;

      try {
        retired = (nativeRuntime as RetiringNativeModuleRuntime).retireUnusedEntryCapability(
          bridgeNamespace!.entryCapability,
        );
      } catch (cause) {
        transactionFailures.push(cause);
      }
    }

    if (retired) {
      nativeRuntimeCloseInvoked = true;

      const cancellation = new Error(
        "Native entry loading closed after bridge evaluation; staged files are retained",
      );

      cancellation.name = "AbortError";
      throw cancellation;
    }

    beginNativeRuntimeClose();

    const cancellation = new Error(
      "Native entry loading closed while an admitted continuation may still need its capability",
    );

    cancellation.name = "AbortError";
    throw cancellation;
  };

  const stopIfHolderClosedAfterEntry = (): void => {
    if (!holderState?.[nativeLoadHolderIsClosing]()) return;

    beginNativeRuntimeClose();

    const cancellation = new Error("Native entry loading closed after its entry import began");

    cancellation.name = "AbortError";
    throw cancellation;
  };

  if (holderState?.[nativeLoadHolderIsClosing]()) {
    const cancellation = new Error("Native entry loading closed before staging");

    cancellation.name = "AbortError";
    holderState?.[nativeLoadHolderSettle]({ kind: "fulfilled" });

    throw cancellation;
  }

  let directory: string;

  try {
    directory = await mkdtemp(join(tmpdir(), "hesperia-native-host-"));
  } catch (cause) {
    holderState?.[nativeLoadHolderSettle]({ kind: "fulfilled" });

    throw cause;
  }

  const lifetime = new NativeModuleLifetimeError(directory);

  try {
    if (holderState?.[nativeLoadHolderIsClosing]()) {
      const cancellation = new Error("Native entry loading closed before staged evaluation");

      cancellation.name = "AbortError";
      throw cancellation;
    }

    const admission = await admit(directory, files);

    if (holderState?.[nativeLoadHolderIsClosing]()) {
      const cancellation = new Error("Native entry loading closed before staged evaluation");

      cancellation.name = "AbortError";
      throw cancellation;
    }

    const { bridgeUrl, entryUrl, factoryUrl, closureBindings } = admission;
    const requestImportWitness = admission.requestImportWitness;

    for (const [path, bytes] of files) {
      const destination = join(directory, ...path.split("/"));

      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: "wx" });
    }

    if (holderState?.[nativeLoadHolderIsClosing]()) {
      const cancellation = new Error("Native entry loading closed before staged evaluation");

      cancellation.name = "AbortError";
      throw cancellation;
    }

    const bridgeImportTransaction = reserveNativeImport("bridge", nativeImportTransactions);

    evaluated = true;
    let originalBridgeImport: Promise<unknown>;

    try {
      originalBridgeImport = import(bridgeUrl);
    } catch (cause) {
      bridgeImportTransaction.invocationFailure = { cause };

      throw cause;
    }

    retainOriginalNativeImport(bridgeImportTransaction, originalBridgeImport);

    let bridgeValue: unknown;

    try {
      bridgeValue = await originalBridgeImport;
      bridgeImportTransaction.outcome ??= { kind: "fulfilled", value: bridgeValue };
    } catch (cause) {
      bridgeImportTransaction.outcome ??= { kind: "rejected", cause };

      throw cause;
    }

    bridgeNamespace = bridgeValue as NativeOwnerBridgeV3;

    nativeRuntime = bridgeNamespace.__hesperia_native_owner_v1;

    if (bridgeImportTransaction.observerFailure)
      throw bridgeImportTransaction.observerFailure.cause;

    assertBridge?.(bridgeValue, requestImportWitness);
    bridgeAuthenticated = true;

    if (holderState) assertNativeRuntimeRetirementCapability(nativeRuntime);

    if (holderState) holderState[nativeLoadHolderBindClose](beginNativeRuntimeClose);
    closeIfHolderRequestedBeforeEntry();

    bridgeNamespace.admitRequestScope(() => {
      const scope = new AsyncLocalStorage<object>();

      return Object.freeze({
        run<Result>(store: object, operation: () => Result): Result {
          return nativeReflectApply(nativeAsyncLocalStorageRun, scope, [
            store,
            operation,
          ]) as Result;
        },
        getStore(): object | undefined {
          return nativeReflectApply(nativeAsyncLocalStorageGetStore, scope, []) as
            | object
            | undefined;
        },
      });
    });
    closeIfHolderRequestedBeforeEntry();

    if (requestImportWitness === undefined) {
      bridgeNamespace.admitClosureBindings(closureBindings);
    } else {
      const hostSeal = input.hostSeal;

      if (typeof hostSeal !== "function")
        throw new TypeError("V3 native request-import admission requires its captured Host sealer");

      const closureAdmission = bridgeNamespace.admitClosureBindings(
        closureBindings,
        requestImportWitness,
        hostSeal,
      );

      if (typeof closureAdmission !== "function")
        throw new TypeError("The native request-import admission did not bind its actual Host");

      requestImportHostAdmission = closureAdmission;
      requestImportHostSeal = hostSeal;
    }

    closeIfHolderRequestedBeforeEntry();

    const entryImportTransaction = reserveNativeImport("entry", nativeImportTransactions);

    beginEntryImportInvoked = true;
    const entryImportUse = nativeRuntime.beginEntryImport();

    holderState?.[nativeLoadHolderMarkEntryImportAdmitted]();
    let originalEntryImport: Promise<unknown>;

    try {
      originalEntryImport = import(entryUrl);
    } catch (cause) {
      entryImportTransaction.invocationFailure = { cause };

      try {
        entryImportUse.fail(cause);
      } catch (failure) {
        transactionFailures.push(failure);
      }

      throw cause;
    }

    retainOriginalNativeImport(entryImportTransaction, originalEntryImport);
    entryImportUse.observe(originalEntryImport);

    let entryNamespace: Record<string, unknown>;

    try {
      entryNamespace = (await originalEntryImport) as Record<string, unknown>;
      entryImportTransaction.outcome ??= { kind: "fulfilled", value: entryNamespace };
    } catch (cause) {
      entryImportTransaction.outcome ??= { kind: "rejected", cause };

      throw cause;
    }

    stopIfHolderClosedAfterEntry();

    const namespace = entryNamespace;
    const snapshotEntry =
      input.snapshotEntry ??
      ((value, identity) => snapshotNativeEntry(value, identity) as unknown as Entry);
    const entry = snapshotEntry(namespace[exportName], expectedBuildIdentity);

    stopIfHolderClosedAfterEntry();
    const factoryImportTransaction = reserveNativeImport("factory", nativeImportTransactions);
    let originalFactoryImport: Promise<unknown>;

    try {
      originalFactoryImport = import(factoryUrl);
    } catch (cause) {
      factoryImportTransaction.invocationFailure = { cause };

      throw cause;
    }

    retainOriginalNativeImport(factoryImportTransaction, originalFactoryImport);

    let factoryValue: unknown;

    try {
      factoryValue = await originalFactoryImport;
      factoryImportTransaction.outcome ??= { kind: "fulfilled", value: factoryValue };
    } catch (cause) {
      factoryImportTransaction.outcome ??= { kind: "rejected", cause };

      throw cause;
    }

    stopIfHolderClosedAfterEntry();

    const factoryNamespace = factoryValue as Factory;
    const factoryOwner = input.factoryOwner
      ? input.factoryOwner(factoryNamespace, entry)
      : defaultNativeFactoryOwner<Owner>(factoryNamespace, entry);

    stopIfHolderClosedAfterEntry();
    const runtimeOwner = nativeRuntime.ownerForEntry(entry);

    stopIfHolderClosedAfterEntry();
    const entryOwner = input.entryOwner
      ? input.entryOwner(namespace)
      : namespace.__hesperia_native_entry_owner_v1;

    stopIfHolderClosedAfterEntry();

    if (
      factoryOwner === null ||
      typeof factoryOwner !== "object" ||
      entryOwner !== factoryOwner ||
      runtimeOwner !== factoryOwner
    )
      throw new TypeError(
        "The captured entry, staged Hosting factory and native Runtime do not share the exact entry owner",
      );

    const observerFailures = nativeImportTransactions.flatMap((transaction) =>
      transaction.observerFailure ? [transaction.observerFailure.cause] : [],
    );

    if (observerFailures.length === 1) throw observerFailures[0];

    if (observerFailures.length > 1)
      throw new AggregateError(
        observerFailures,
        "Original native import outcomes were not retained",
      );

    let configuredProviderBinding: NativeConfiguredProviderBindingV1 | undefined;

    if (configuredProvider) {
      assertNativeConfiguredProviderRuntime(nativeRuntime);
      stopIfHolderClosedAfterEntry();
      const moduleCustody = bridgeNamespace.moduleCustody;
      const installation = nativeRuntime.issueConfiguredProviderInstallation(
        entry,
        moduleCustody,
        configuredProvider.configuration,
        configuredProvider.driver,
      );

      stopIfHolderClosedAfterEntry();
      const binding = nativeRuntime.bindConfiguredProvider(entry, moduleCustody, installation);

      stopIfHolderClosedAfterEntry();

      configuredProviderBinding = sealNativeHostValueV1(
        {
          providerConfiguration: configuredProvider.configuration,
          binding,
        },
        requestImportHostSeal,
      );
    }

    let closing = false;
    let releasePromise: Promise<void> | undefined;

    const beginClose = (): void => {
      if (closing) return;

      closing = true;
      beginNativeRuntimeClose();
    };

    const loadedRecord: LoadedNativeEntryCore<Entry, Factory, Owner> = {
      entry,
      entryNamespace: namespace,
      factory: factoryNamespace,
      owner: factoryOwner,
      httpRuntime: nativeRuntime,
      ...(configuredProviderBinding ? { configuredProvider: configuredProviderBinding } : {}),
      beginClose,
      release(): Promise<void> {
        if (releasePromise) return releasePromise;

        let resolveRelease!: () => void;
        let rejectRelease!: (cause: unknown) => void;

        releasePromise = new Promise<void>((resolve, reject) => {
          resolveRelease = resolve;
          rejectRelease = reject;
        });

        beginClose();

        let originalDrain: Promise<void>;

        try {
          originalDrain = nativeRuntime!.drain();
        } catch (cause) {
          const failures: unknown[] = [cause, lifetime];

          if (nativeRuntimeCloseFailure) failures.unshift(nativeRuntimeCloseFailure.cause);

          rejectRelease(
            new AggregateError(failures, "Native module retirement could not be observed"),
          );

          return releasePromise;
        }

        try {
          const retirement = waitForNativeDrain(originalDrain, lifetime, nativeRuntimeCloseFailure);

          nativeReflectApply(nativePromiseThen, retirement, [resolveRelease, rejectRelease]);
        } catch (cause) {
          const failures: unknown[] = [cause, lifetime];

          if (nativeRuntimeCloseFailure) failures.unshift(nativeRuntimeCloseFailure.cause);

          rejectRelease(
            new AggregateError(failures, "Native module retirement could not be observed"),
          );
        }

        return releasePromise;
      },
    };
    const loaded = requestImportHostSeal ? requestImportHostSeal(loadedRecord) : loadedRecord;

    stopIfHolderClosedAfterEntry();
    if (holderState) holderState[nativeLoadHolderBind](loaded);

    return sealNativeHostValueV1(
      {
        loaded,
        ...(requestImportHostAdmission ? { requestImportHostAdmission } : {}),
        ...(requestImportHostSeal ? { hostSeal: requestImportHostSeal } : {}),
      },
      requestImportHostSeal,
    );
  } catch (cause) {
    if (evaluated) {
      const failures: unknown[] = [cause, ...transactionFailures];
      let originalDrain: Promise<void> | undefined;

      if (
        holderState?.[nativeLoadHolderIsClosing]() &&
        bridgeAuthenticated &&
        bridgeNamespace &&
        nativeRuntime &&
        !beginEntryImportInvoked &&
        !entryCapabilityRetirementAttempted
      ) {
        entryCapabilityRetirementAttempted = true;

        try {
          const retired = (
            nativeRuntime as RetiringNativeModuleRuntime
          ).retireUnusedEntryCapability(bridgeNamespace.entryCapability);

          if (retired) nativeRuntimeCloseInvoked = true;
        } catch (retirementFailure) {
          failures.push(retirementFailure);
        }
      }

      if (
        bridgeNamespace &&
        !beginEntryImportInvoked &&
        (!holderState || bridgeAuthenticated) &&
        !holderState?.[nativeLoadHolderIsClosing]()
      )
        try {
          bridgeNamespace.failEntryBootstrap(cause);
        } catch (bootstrapFailure) {
          failures.push(bootstrapFailure);
        }

      if (nativeRuntime && (!holderState || bridgeAuthenticated)) {
        beginNativeRuntimeClose();

        if (nativeRuntimeCloseFailure) failures.push(nativeRuntimeCloseFailure.cause);

        try {
          originalDrain = nativeRuntime.drain();
        } catch (drainFailure) {
          failures.push(drainFailure);
        }
      }

      try {
        failures.push(...(await settleNativeImportTransactions(nativeImportTransactions)));
      } catch (importFailure) {
        failures.push(importFailure);
      }

      if (originalDrain)
        try {
          await originalDrain;
        } catch (drainFailure) {
          failures.push(drainFailure);
        }

      failures.push(lifetime);

      const failure = new AggregateError(
        failures,
        "Native entry loading failed after staged evaluation; staging is retained",
      );

      holderState?.[nativeLoadHolderSettle]({ kind: "rejected", cause: failure });

      throw failure;
    }

    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cleanup) {
      const failure = new AggregateError(
        [cause, cleanup],
        `Native staging cleanup failed: ${directory}`,
      );

      holderState?.[nativeLoadHolderSettle]({ kind: "rejected", cause: failure });

      throw failure;
    }

    holderState?.[nativeLoadHolderSettle]({ kind: "fulfilled" });

    throw cause;
  }
}

async function waitForNativeDrain(
  original: Promise<void>,
  lifetime: NativeModuleLifetimeError,
  closeFailure: { readonly cause: unknown } | undefined,
): Promise<void> {
  try {
    await original;
  } catch (cause) {
    const failures: unknown[] = [];

    if (closeFailure) failures.push(closeFailure.cause);

    failures.push(cause, lifetime);

    throw new AggregateError(
      failures,
      "Native module retirement is incomplete; staging is retained",
    );
  }

  if (closeFailure)
    throw new AggregateError(
      [closeFailure.cause, lifetime],
      "Native module close failed before staging could retire",
    );

  await rm(lifetime.stagingDirectory, { recursive: true, force: true });
}

function reserveNativeImport(
  phase: OriginalNativeImportTransaction["phase"],
  transactions: OriginalNativeImportTransaction[],
): OriginalNativeImportTransaction {
  const transaction: OriginalNativeImportTransaction = { phase };

  transactions.push(transaction);

  return transaction;
}

function retainOriginalNativeImport(
  transaction: OriginalNativeImportTransaction,
  original: Promise<unknown>,
): void {
  transaction.original = original;

  try {
    nativeReflectApply(nativePromiseThen, original, [
      (value: unknown) => {
        transaction.outcome ??= { kind: "fulfilled", value };
      },
      (cause: unknown) => {
        transaction.outcome ??= { kind: "rejected", cause };
      },
    ]);
  } catch (cause) {
    transaction.observerFailure = { cause };
  }
}

async function settleNativeImportTransactions(
  transactions: readonly OriginalNativeImportTransaction[],
): Promise<unknown[]> {
  const failures: unknown[] = [];

  for (const transaction of transactions) {
    if (transaction.invocationFailure) failures.push(transaction.invocationFailure.cause);

    if (transaction.original) {
      try {
        const value = await transaction.original;

        transaction.outcome ??= { kind: "fulfilled", value };
      } catch (cause) {
        transaction.outcome ??= { kind: "rejected", cause };
        failures.push(cause);
      }
    }

    if (transaction.observerFailure) failures.push(transaction.observerFailure.cause);
  }

  return failures;
}

function snapshotNativeEntry(value: unknown, expectedBuildIdentity: string): ServerRequestEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("The captured native export must be a request-entry record");

  const prototype = Object.getPrototypeOf(value);
  const identity = Object.getOwnPropertyDescriptor(value, "buildIdentity");
  const render = Object.getOwnPropertyDescriptor(value, "renderRequest");

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    !identity ||
    !("value" in identity) ||
    typeof identity.value !== "string" ||
    !render ||
    !("value" in render) ||
    typeof render.value !== "function"
  )
    throw new TypeError("The captured native export must be a request-entry record");

  if (identity.value !== expectedBuildIdentity)
    throw new TypeError("Native entry build identity does not match the captured plan");

  return value as ServerRequestEntry;
}
