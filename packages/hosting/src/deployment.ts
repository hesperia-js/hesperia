import {
  readResolvedGeneratedAssets,
  type ResolvedGeneratedAssets,
} from "hesperia/runtime/generated-assets";
import { canonicalizeMountURL } from "./internal/mount.ts";
import { resolveGeneratedAssets } from "./generated-assets.ts";

/** A versioned deployment choice resolved independently from compiled control and policy. */
export interface ResolvedDeploymentV1 {
  /** Deployment record format version. */
  readonly version: 1;
  /** Canonical application mount selected for this deployment. */
  readonly mountPathname: string;
  /** Exact generated-resource root and native module credentials selected for this deployment. */
  readonly generatedAssets: ResolvedGeneratedAssets;
}

/** A deployment with one owner-selected application origin. */
export interface ResolvedDeploymentV2 {
  /** Deployment record format version. */
  readonly version: 2;
  /** Canonical selected application mount. */
  readonly mountPathname: string;
  /** Selected generated-resource directory and native module mode. */
  readonly generatedAssets: ResolvedGeneratedAssets;
  /** The single canonical origin selected by the application owner. */
  readonly applicationOrigin: string;
}

/** A supported fixed deployment binding. */
export type ResolvedDeployment = ResolvedDeploymentV1 | ResolvedDeploymentV2;

/** Origin of each resolved deployment choice, as recorded by the publisher. */
export interface DeploymentOriginV1 {
  /** A configuration default, an explicit selection, or an older unknown origin. */
  readonly mount: "configuration" | "explicit" | "unknown";
  /** How the generated-asset root was chosen, independently of credentials. */
  readonly generatedAssetRoot: "default" | "explicit" | "unknown";
}

/**
 * Validate origin claims without inferring missing history from matching values.
 *
 * @param value - Persisted origin metadata.
 * @param deployment - Snapshotted deployment to which the origin applies.
 * @param configuredMount - Mount captured in the same build control.
 * @returns A frozen origin record.
 * @throws TypeError for malformed or inconsistent origin claims.
 */
export function snapshotDeploymentOrigin(
  value: unknown,
  deployment: ResolvedDeployment,
  configuredMount: string,
): DeploymentOriginV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("deployment origin must be an object");

  const prototype = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length !== 2 ||
    keys.some((key) => key !== "mount" && key !== "generatedAssetRoot")
  )
    throw new TypeError("deployment origin has unknown or missing fields");

  const mountField = Object.getOwnPropertyDescriptor(value, "mount");
  const assetField = Object.getOwnPropertyDescriptor(value, "generatedAssetRoot");

  if (
    !mountField?.enumerable ||
    !Object.hasOwn(mountField, "value") ||
    !assetField?.enumerable ||
    !Object.hasOwn(assetField, "value")
  )
    throw new TypeError("deployment origin fields must be enumerable own data fields");

  const mount: unknown = mountField.value;
  const generatedAssetRoot: unknown = assetField.value;

  if (mount !== "configuration" && mount !== "explicit" && mount !== "unknown")
    throw new TypeError("unsupported deployment mount origin");

  if (
    generatedAssetRoot !== "default" &&
    generatedAssetRoot !== "explicit" &&
    generatedAssetRoot !== "unknown"
  )
    throw new TypeError("unsupported generated assets origin");

  if (
    mount === "configuration" &&
    deployment.mountPathname !== canonicalizeMountURL(configuredMount)
  )
    throw new TypeError("configuration mount origin does not match captured control");

  if (generatedAssetRoot === "default") {
    const root = deployment.generatedAssets.root;
    const expected = resolveGeneratedAssets(deployment.mountPathname).root;

    if (root.kind !== "path" || expected.kind !== "path" || root.pathname !== expected.pathname)
      throw new TypeError("default generated asset root does not match deployment mount");
  }

  return Object.freeze({ mount, generatedAssetRoot });
}

/** Canonicalize an owner-selected HTTP(S) origin. @internal */
export function canonicalizeApplicationOrigin(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("applicationOrigin must be a string");

  if (!/^https?:\/\/[^/?#\\]+\/?$/iu.test(value))
    throw new TypeError("applicationOrigin must contain only an HTTP(S) origin");

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new TypeError("applicationOrigin must be an absolute HTTP(S) origin");
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new TypeError("applicationOrigin must be an HTTP(S) origin without other URL components");

  return url.origin;
}

/**
 * Strictly snapshot a persisted resolved deployment record.
 *
 * This accepts only the versioned resolved shape; it does not parse raw host options, apply
 * defaults, or infer a binding from generated wrapper text.
 *
 * @param value - Untrusted value read from a persisted deployment record.
 * @returns A fresh frozen record containing the canonical mount and resolved generated assets.
 * @throws TypeError for unknown keys, accessors, noncanonical mounts, or invalid runtime bindings.
 */
export function snapshotDeployment(value: unknown): ResolvedDeployment {
  const fields = snapshotFields(value);

  if (fields.version !== 1 && fields.version !== 2)
    throw new TypeError("unsupported resolved deployment version");

  if (typeof fields.mountPathname !== "string")
    throw new TypeError("deployment mountPathname must be a string");

  const mountPathname = canonicalizeMountURL(fields.mountPathname);

  if (mountPathname !== fields.mountPathname)
    throw new TypeError("deployment mountPathname must already be canonical");

  const generatedAssets = readResolvedGeneratedAssets(fields.generatedAssets);

  if (!generatedAssets)
    throw new TypeError("deployment generatedAssets must be a resolved runtime binding");

  if (fields.version === 1) return Object.freeze({ version: 1, mountPathname, generatedAssets });

  const applicationOrigin = canonicalizeApplicationOrigin(fields.applicationOrigin);

  if (applicationOrigin !== fields.applicationOrigin)
    throw new TypeError("deployment applicationOrigin must already be canonical");

  return Object.freeze({ version: 2, mountPathname, generatedAssets, applicationOrigin });
}

/** @internal Read the unchanged V1-only Native and development envelope. */
export function snapshotDeploymentV1(value: unknown): ResolvedDeploymentV1 {
  const deployment = snapshotDeployment(value);

  if (deployment.version !== 1) throw new TypeError("This deployment requires version 1");

  return deployment;
}

function snapshotFields(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("deployment must be an object with own data fields");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("deployment must be an ordinary or null-prototype record");

  const version = Object.getOwnPropertyDescriptor(value, "version");
  const allowed =
    version && "value" in version && version.value === 2
      ? ["version", "mountPathname", "generatedAssets", "applicationOrigin"]
      : ["version", "mountPathname", "generatedAssets"];
  const keys = Reflect.ownKeys(value);

  if (
    keys.length !== allowed.length ||
    keys.some((key) => typeof key !== "string" || !allowed.some((allowedKey) => allowedKey === key))
  )
    throw new TypeError("deployment has unknown or missing fields");

  const fields: Record<string, unknown> = Object.create(null);

  for (const key of allowed) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
      throw new TypeError(`deployment ${key} must be an enumerable own data field`);

    fields[key] = descriptor.value;
  }

  return fields;
}
