import { isNonArrayObject } from "./utils.ts";
import {
  normalizeDataBindingBootstrap,
  snapshotStaticCacheAssociation,
  type DataBindingBootstrap,
  type StaticCacheAssociation,
} from "./data/environment.ts";

/** Application settings exported by the root app.config.ts module. */
export interface AppConfiguration {
  /**
   * Maximum number of inactive page instances retained for history navigation.
   * Defaults to five; the visible page does not count toward this limit.
   * Zero disables retention after navigation completes. On overflow the earliest
   * cached page is destroyed, so returning to it creates a fresh lifetime.
   * Must be a nonnegative safe integer. Temporary retention of the outgoing
   * page while navigation is pending remains available for cancellation.
   */
  readonly pageCacheSize?: number;

  /**
   * Optional application identity and per-root security supplier for adapted data.
   * Omitting this field does not select a security mode.
   */
  readonly dataBinding?: DataBindingBootstrap;

  /**
   * The application, security identity, and static-cache scope declared for this browser root.
   * The declaration is fixed for the root lifetime; it does not authorize server delivery.
   * Static Data adoption is not yet supported.
   */
  readonly staticCache?: StaticCacheAssociation;
}

/** Configuration values consumed by application bootstrap. */
interface ResolvedAppConfiguration {
  readonly pageCacheSize: number;
  readonly dataBinding?: DataBindingBootstrap;
  readonly staticCache?: StaticCacheAssociation;
}

/** Validate runtime settings before creating any application component lifetime. */
export function resolveAppConfiguration(value: unknown): ResolvedAppConfiguration {
  if (!isNonArrayObject(value))
    throw new TypeError("app.config.ts must default-export a configuration object");

  for (const key of Object.keys(value)) {
    if (key !== "pageCacheSize" && key !== "dataBinding" && key !== "staticCache")
      throw new TypeError(`Unknown application setting: ${key}`);
  }

  const supplied = (value as AppConfiguration).pageCacheSize;

  const size = supplied === undefined ? 5 : supplied;

  if (!Number.isSafeInteger(size) || size < 0)
    throw new TypeError("pageCacheSize must be a nonnegative safe integer");

  const dataBindingDescriptor = Object.getOwnPropertyDescriptor(value, "dataBinding");

  if (dataBindingDescriptor && !Object.hasOwn(dataBindingDescriptor, "value"))
    throw new TypeError("app.config.ts dataBinding must be an own data property");

  const dataBinding = normalizeDataBindingBootstrap(dataBindingDescriptor?.value);
  const staticCacheDescriptor = Object.getOwnPropertyDescriptor(value, "staticCache");

  if (staticCacheDescriptor && !Object.hasOwn(staticCacheDescriptor, "value"))
    throw new TypeError("app.config.ts staticCache must be an own data property");

  const staticCache = snapshotStaticCacheAssociation(staticCacheDescriptor?.value);

  return Object.freeze({
    pageCacheSize: size,
    ...(dataBinding === undefined ? {} : { dataBinding }),
    ...(staticCache === undefined ? {} : { staticCache }),
  });
}
