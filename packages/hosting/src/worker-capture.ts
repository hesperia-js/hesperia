import type { FetchHostAsset } from "./fetch-host.ts";
import {
  assertDigest,
  assertExactKeys,
  assertSafeServerArtifactPath,
  assertString,
  dataArray,
  digestHex,
  immutableMap,
  jsonRecord,
  snapshotJsonData,
  snapshotTargetedHosting,
} from "./hosting-record.ts";
import { snapshotDeploymentV1, type ResolvedDeploymentV1 } from "./deployment.ts";
import { assertGeneratedAssetPublication } from "./generated-asset-publication.ts";
import { snapshotCapturedProductionTarget, type WorkerdBinding } from "./target.ts";

type WorkerHostingRecord = ReturnType<typeof snapshotTargetedHosting>;

interface PendingAsset {
  readonly key: string;
  readonly contentType: string;
  readonly sha256: string;
  readonly bytes: ArrayBuffer;
}

interface WorkerServerModule {
  readonly path: string;
  readonly moduleName: string;
  readonly sha256: string;
}

/**
 * Data decoded and byte-verified from a WorkerCaptureDataV2 carrier.
 * Server-module rows remain correspondence data; they do not prove registration or source bytes.
 */
export interface DecodedWorkerCaptureDataV2 {
  /** Exact captured Workerd module-worker binding. */
  readonly productionTarget: WorkerdBinding;
  /** Shared strict Hosting record snapshot. */
  readonly hosting: WorkerHostingRecord;
  /** Strictly snapshotted deployment mount and generated-assets binding. */
  readonly deployment: ResolvedDeploymentV1;
  /** Owned, digest-verified managed Fetch assets. */
  readonly managedAssets: ReadonlyMap<string, FetchHostAsset>;
  /** Present for Hosting V2/V3, including an empty map; absent for V1. */
  readonly publicFiles?: ReadonlyMap<string, FetchHostAsset>;
  /** Exact module correspondence only; package registration remains a separate proof. */
  readonly serverModules: readonly WorkerServerModule[];
}

/**
 * Decode the exact WorkerCaptureDataV2 data shape and verify its owned asset bytes.
 * This does not verify registered server-module source, package closure, or entry evaluation.
 * The carrier and its nested data are snapshotted before the first digest operation; the decoder
 * does not read from the caller's value again after that point.
 * @param value - Untrusted generated worker data carrier.
 * @returns A promise for an owned snapshot whose managed/public Blob maps correspond to the strict
 * Hosting record and the resolved deployment.
 * @throws {TypeError} The returned promise rejects when the carrier, target, Hosting record,
 * deployment, asset correspondence, canonical base64, digest, or generated-asset publication is
 * invalid. Synchronous snapshot failures also reject this async function's returned promise.
 */
export async function decodeWorkerCaptureDataV2(
  value: unknown,
): Promise<DecodedWorkerCaptureDataV2> {
  const snapshot = jsonRecord(
    snapshotJsonData(value, "WorkerCaptureDataV2"),
    "WorkerCaptureDataV2",
  );

  assertExactKeys(
    snapshot,
    ["version", "productionTarget", "hosting", "deployment", "managed", "public", "serverModules"],
    "WorkerCaptureDataV2",
  );

  if (snapshot.version !== 2) throw new TypeError("unsupported WorkerCaptureDataV2 version");

  const productionTarget = snapshotCapturedProductionTarget(snapshot.productionTarget);

  if (
    productionTarget.declaration.runtime !== "workerd" ||
    productionTarget.declaration.profile !== "module-worker" ||
    productionTarget.descriptorIdentity !== "hesperia.target/workerd-module-worker/1" ||
    productionTarget.descriptorRevision !== 1
  )
    throw new TypeError("WorkerCaptureDataV2 requires the exact Workerd module-worker binding");

  const hosting = snapshotTargetedHosting(snapshot.hosting);
  const deployment = snapshotDeploymentV1(snapshot.deployment);

  const managed = snapshotManagedAssets(snapshot.managed, hosting);
  const publicRows = snapshotPublicAssets(snapshot.public, hosting);
  const serverModules = snapshotServerModules(snapshot.serverModules, hosting);
  const pendingAssets = [...managed, ...publicRows];
  const digests = await Promise.all(pendingAssets.map((asset) => digestHex(asset.bytes)));
  const verified = new Map<string, FetchHostAsset>();
  let offset = 0;

  for (const pending of managed) {
    if (digests[offset++] !== pending.sha256)
      throw new TypeError(`worker managed asset digest mismatch: ${pending.key}`);

    verified.set(
      pending.key,
      Object.freeze({
        blob: new Blob([pending.bytes], { type: pending.contentType }),
        contentType: pending.contentType,
      }),
    );
  }

  const managedAssets = immutableMap(verified);

  if (!managedAssets.has(hosting.startupAsset))
    throw new TypeError("worker startupAsset is missing from the managed asset inventory");

  if (hosting.version === 1) {
    assertGeneratedAssetPublication(
      deployment.mountPathname,
      deployment.generatedAssets,
      managedAssets,
      new Map<string, unknown>(),
    );

    return Object.freeze({
      productionTarget,
      hosting,
      deployment,
      managedAssets,
      serverModules,
    });
  }

  const publicFiles = new Map<string, FetchHostAsset>();

  for (const pending of publicRows) {
    if (digests[offset++] !== pending.sha256)
      throw new TypeError(`worker public file digest mismatch: ${pending.key}`);

    publicFiles.set(
      pending.key,
      Object.freeze({
        blob: new Blob([pending.bytes], { type: pending.contentType }),
        contentType: pending.contentType,
      }),
    );
  }

  const publicFilesSnapshot = immutableMap(publicFiles);

  assertGeneratedAssetPublication(
    deployment.mountPathname,
    deployment.generatedAssets,
    managedAssets,
    publicFilesSnapshot,
  );

  return Object.freeze({
    productionTarget,
    hosting,
    deployment,
    managedAssets,
    publicFiles: publicFilesSnapshot,
    serverModules,
  });
}

function snapshotManagedAssets(value: unknown, hosting: WorkerHostingRecord): PendingAsset[] {
  const rows = dataArray(value, "managed");
  const expected = new Map(hosting.assets.map((asset) => [asset.path, asset]));

  if (rows.length !== expected.size)
    throw new TypeError("worker managed inventory does not match hosting.assets");

  const seen = new Set<string>();

  return rows.map((row, index) => {
    const record = jsonRecord(row, `managed[${index}]`);

    assertExactKeys(record, ["path", "contentType", "sha256", "bytesBase64"], `managed[${index}]`);

    const path = record.path;
    const contentType = record.contentType;
    const sha256 = record.sha256;
    const bytesBase64 = record.bytesBase64;

    assertString(path, `managed[${index}].path`);
    assertString(contentType, `managed[${index}].contentType`);
    assertDigest(sha256, `managed[${index}].sha256`);
    assertString(bytesBase64, `managed[${index}].bytesBase64`);

    if (seen.has(path)) throw new TypeError(`duplicate worker managed path: ${path}`);

    const metadata = expected.get(path);

    if (!metadata || metadata.contentType !== contentType || metadata.sha256 !== sha256)
      throw new TypeError(`worker managed row does not match hosting.assets: ${path}`);

    seen.add(path);

    return { key: path, contentType, sha256, bytes: decodeCanonicalBase64(bytesBase64, path) };
  });
}

function snapshotPublicAssets(value: unknown, hosting: WorkerHostingRecord): PendingAsset[] {
  const rows = dataArray(value, "public");

  if (hosting.version === 1) {
    if (rows.length !== 0)
      throw new TypeError("WorkerCaptureDataV2 Hosting V1 requires an empty public list");

    return [];
  }

  const expected = new Map(hosting.publicFiles.map((file) => [file.urlPath, file]));

  if (rows.length !== expected.size)
    throw new TypeError("worker public inventory does not match hosting.publicFiles");

  const seen = new Set<string>();

  return rows.map((row, index) => {
    const record = jsonRecord(row, `public[${index}]`);

    assertExactKeys(
      record,
      ["urlPath", "contentType", "sha256", "bytesBase64"],
      `public[${index}]`,
    );

    const urlPath = record.urlPath;
    const contentType = record.contentType;
    const sha256 = record.sha256;
    const bytesBase64 = record.bytesBase64;

    assertString(urlPath, `public[${index}].urlPath`);
    assertString(contentType, `public[${index}].contentType`);
    assertDigest(sha256, `public[${index}].sha256`);
    assertString(bytesBase64, `public[${index}].bytesBase64`);

    if (seen.has(urlPath)) throw new TypeError(`duplicate worker public path: ${urlPath}`);

    const metadata = expected.get(urlPath);

    if (!metadata || metadata.contentType !== contentType || metadata.sha256 !== sha256)
      throw new TypeError(`worker public row does not match hosting.publicFiles: ${urlPath}`);

    seen.add(urlPath);

    return {
      key: urlPath,
      contentType,
      sha256,
      bytes: decodeCanonicalBase64(bytesBase64, urlPath),
    };
  });
}

function snapshotServerModules(
  value: unknown,
  hosting: WorkerHostingRecord,
): readonly WorkerServerModule[] {
  const rows = dataArray(value, "serverModules");

  if (hosting.version !== 3) {
    if (rows.length !== 0)
      throw new TypeError("browser Hosting records require an empty serverModules list");

    return Object.freeze([]);
  }

  if (rows.length !== hosting.serverArtifacts.length)
    throw new TypeError("worker serverModules does not match hosting.serverArtifacts");

  const expected = new Map(hosting.serverArtifacts.map((artifact) => [artifact.path, artifact]));
  const seenPaths = new Set<string>();
  const seenNames = new Set<string>();

  const modules = rows.map((row, index) => {
    const record = jsonRecord(row, `serverModules[${index}]`);

    assertExactKeys(record, ["path", "moduleName", "sha256"], `serverModules[${index}]`);

    const path = record.path;
    const moduleName = record.moduleName;
    const sha256 = record.sha256;

    assertString(path, `serverModules[${index}].path`);
    assertString(moduleName, `serverModules[${index}].moduleName`);
    assertDigest(sha256, `serverModules[${index}].sha256`);
    assertSafeServerArtifactPath(moduleName, `serverModules[${index}].moduleName`);

    if (seenPaths.has(path)) throw new TypeError(`duplicate worker server-module path: ${path}`);

    if (seenNames.has(moduleName))
      throw new TypeError(`duplicate worker module name: ${moduleName}`);

    const artifact = expected.get(path);

    if (!artifact || artifact.sha256 !== sha256)
      throw new TypeError(
        `worker server-module row does not match hosting.serverArtifacts: ${path}`,
      );

    seenPaths.add(path);
    seenNames.add(moduleName);

    return Object.freeze({ path, moduleName, sha256 });
  });

  return Object.freeze(modules);
}

function decodeCanonicalBase64(value: string, label: string): ArrayBuffer {
  if (
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)
  )
    throw new TypeError(`worker base64 is not canonical: ${label}`);

  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const outputLength = (value.length / 4) * 3 - padding;
  const buffer = new ArrayBuffer(outputLength);
  const output = new Uint8Array(buffer);
  let offset = 0;

  for (let index = 0; index < value.length; index += 4) {
    const a = base64Value(value[index]!);
    const b = base64Value(value[index + 1]!);
    const c = value[index + 2] === "=" ? 0 : base64Value(value[index + 2]!);
    const d = value[index + 3] === "=" ? 0 : base64Value(value[index + 3]!);

    output[offset++] = (a << 2) | (b >> 4);

    if (value[index + 2] !== "=") output[offset++] = ((b & 0x0f) << 4) | (c >> 2);

    if (value[index + 3] !== "=") output[offset++] = ((c & 0x03) << 6) | d;
  }

  if (encodeCanonicalBase64(output) !== value)
    throw new TypeError(`worker base64 is not canonical: ${label}`);

  return buffer;
}

function base64Value(character: string): number {
  const value = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(
    character,
  );

  if (value < 0) throw new TypeError("worker base64 contains an invalid character");

  return value;
}

function encodeCanonicalBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let encoded = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? bytes[index + 1]! : 0;
    const third = hasThird ? bytes[index + 2]! : 0;

    encoded += alphabet[first >> 2]!;
    encoded += alphabet[((first & 0x03) << 4) | (second >> 4)]!;
    encoded += hasSecond ? alphabet[((second & 0x0f) << 2) | (third >> 6)]! : "=";
    encoded += hasThird ? alphabet[third & 0x3f]! : "=";
  }

  return encoded;
}
