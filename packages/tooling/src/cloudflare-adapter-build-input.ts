/** Non-secret Cloudflare scope and resource identifiers selected for a production build. */
export interface CloudflareAdapterBuildInputV1 {
  /** Input format version. */
  readonly version: 1;
  /** Provider selected for this build. */
  readonly provider: "cloudflare";
  /** Application, publication, and partition identifiers. */
  readonly scope: Readonly<{
    /** Application identifier. */
    applicationId: string;
    /** Publication identifier. */
    publicationId: string;
    /** Partition identifier. */
    partitionId: string;
  }>;
  /** Identifiers for the existing Cloudflare resources. */
  readonly resources: Readonly<{
    /** Account identifier. */
    accountId: string;
    /** Worker name. */
    workerName: string;
    /** Durable Object namespace identifier. */
    durableObjectNamespaceId: string;
    /** R2 bucket name. */
    r2BucketName: string;
  }>;
}

function ownFields(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(label + " must be a data record");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError(label + " must be a plain data record");

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const actual = Reflect.ownKeys(descriptors);

  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  )
    throw new TypeError(label + " has an unexpected field set");

  const fields: Record<string, unknown> = Object.create(null);

  for (const key of keys) {
    const descriptor = descriptors[key];

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      throw new TypeError(label + "." + key + " must be an enumerable data property");

    fields[key] = descriptor.value;
  }

  return fields;
}

function identifier(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    value.includes("\0")
  )
    throw new TypeError(label + " must be a nonempty unchanged identifier");

  return value;
}

/** Snapshot only adapter-supplied build data. This is not callback or provider authority. */
export function snapshotCloudflareAdapterBuildInput(value: unknown): CloudflareAdapterBuildInputV1 {
  const input = ownFields(
    value,
    ["version", "provider", "scope", "resources"],
    "Cloudflare adapter input",
  );

  if (input.version !== 1 || input.provider !== "cloudflare")
    throw new TypeError("Cloudflare adapter input has an unsupported version or provider");

  const scope = ownFields(
    input.scope,
    ["applicationId", "publicationId", "partitionId"],
    "Cloudflare scope",
  );
  const resources = ownFields(
    input.resources,
    ["accountId", "workerName", "durableObjectNamespaceId", "r2BucketName"],
    "Cloudflare resources",
  );

  return Object.freeze({
    version: 1,
    provider: "cloudflare",
    scope: Object.freeze({
      applicationId: identifier(scope.applicationId, "scope.applicationId"),
      publicationId: identifier(scope.publicationId, "scope.publicationId"),
      partitionId: identifier(scope.partitionId, "scope.partitionId"),
    }),
    resources: Object.freeze({
      accountId: identifier(resources.accountId, "resources.accountId"),
      workerName: identifier(resources.workerName, "resources.workerName"),
      durableObjectNamespaceId: identifier(
        resources.durableObjectNamespaceId,
        "resources.durableObjectNamespaceId",
      ),
      r2BucketName: identifier(resources.r2BucketName, "resources.r2BucketName"),
    }),
  });
}

/** Explicit provider setup for a production build. */
export interface PrepareBuildOptions {
  /** Cloudflare scope and resource identifiers for the selected build. */
  readonly adapter: CloudflareAdapterBuildInputV1;
}

/** Snapshot the author-supplied options before any asynchronous build work. */
export function snapshotPrepareBuildOptions(value: unknown): CloudflareAdapterBuildInputV1 {
  const options = ownFields(value, ["adapter"], "prepareBuild options");

  return snapshotCloudflareAdapterBuildInput(options.adapter);
}
