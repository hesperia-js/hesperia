import type { Affected, MutationDefinition } from "aeolia";
import { nativeQueryRegistration, type RegisteredNativeQuery } from "./native-observation.ts";

interface CarrierRegistration {
  readonly cache: object;
  readonly query: object;
  readonly registration: RegisteredNativeQuery;
  readonly observed: boolean;
}

const registrations = new WeakMap<object, CarrierRegistration>();

/**
 * Bind the carrier's sole effect to the enrolled Query. Apollo owns the
 * prediction when no SDK effect is supplied.
 * @internal
 */
export function registerNativeOptimism<Carrier extends object, Result>(
  definition: MutationDefinition<Carrier, Result>,
  cache: object,
  registration: RegisteredNativeQuery,
  sdkEffect?: Affected<Carrier>,
  presentThroughCache = false,
): void {
  if (
    !definition ||
    definition.kind !== "mutation" ||
    !cache ||
    typeof cache !== "object" ||
    !Array.isArray(definition.affects) ||
    definition.affects.length !== 1
  )
    throw new TypeError("A carrier requires one original query effect and its cache");

  const effect = definition.affects[0];

  if (!effect || typeof effect !== "object")
    throw new TypeError("A carrier requires its original query effect");

  const query = Object.getOwnPropertyDescriptor(effect, "query");
  const prediction = Object.getOwnPropertyDescriptor(effect, "optimistic");

  if (
    !query ||
    !Object.hasOwn(query, "value") ||
    !registration ||
    nativeQueryRegistration(query.value) !== registration ||
    !registration.observation ||
    "boundOptimistic" in effect ||
    "rawOptimistic" in effect ||
    (sdkEffect !== undefined && sdkEffect !== effect) ||
    ("optimistic" in effect &&
      (!sdkEffect || !prediction || typeof prediction.value !== "function"))
  )
    throw new TypeError("A carrier must retain the issued Query and its original prediction owner");

  if (registrations.has(definition)) throw new TypeError("Native optimism is already registered");

  registrations.set(
    definition,
    Object.freeze({
      cache,
      query: query.value as object,
      registration,
      observed: sdkEffect === undefined || presentThroughCache,
    }),
  );
}

/** @internal Check the declaration issued to this exact single-Query writer. */
export function targetsNativeQuery(
  carrier: object,
  cache: object,
  query: object,
  registration: RegisteredNativeQuery,
): boolean {
  const entry = registrations.get(carrier);

  return (
    entry !== undefined &&
    entry.cache === cache &&
    entry.query === query &&
    entry.registration === registration &&
    nativeQueryRegistration(query) === registration
  );
}

/** @internal Resolve the exact observation associated with this carrier declaration. */
export function observedCarrierRegistration(definition: object): CarrierRegistration | undefined {
  const entry = registrations.get(definition);

  return entry?.observed ? entry : undefined;
}
