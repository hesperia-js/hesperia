import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { QueryDefinition } from "aeolia";
import { validateStandardSchema } from "../validation/standard-schema.ts";
import { internValidationProfile, type ValidationProfile } from "../validation/profiles.ts";

declare const queryProfile: unique symbol;

/** Type-only authored-input, completed-value, and raw progress identities. */
type QueryProfileMode = "legacy" | "derived";

export interface NativeQueryProfile<
  Raw,
  Completed,
  P = never,
  Mode extends QueryProfileMode = QueryProfileMode,
> {
  readonly [queryProfile]: (input: Raw) => readonly [Completed, P, Mode];
}

/**
 * A native definition with Hesperia's authored, completed, and progress types.
 *
 * @typeParam P - Raw per-execution progress; `never` keeps finite queries unchanged.
 */
export type NativeQueryDefinition<
  I,
  V,
  K extends string,
  Raw = I,
  Completed = V,
  P = never,
  Mode extends QueryProfileMode = QueryProfileMode,
> = QueryDefinition<I, V, K, P> & NativeQueryProfile<Raw, Completed, P, Mode>;

/** Exact operation schemas retained for input preparation and every observed output. */
export interface NativeQuerySchemas<I, V, Raw = I, Completed = V> {
  /** Transform authored input into the native input before its key is evaluated. */
  readonly input?: StandardSchemaV1<Raw, I>;
  /** Validate and transform the whole native result, including cache candidates. */
  readonly output?: StandardSchemaV1<V, Completed>;
}

/** A native candidate or a notification that supersedes older work without publishing. */
export type MappedObservation =
  | {
      readonly kind: "complete";
      readonly value: unknown;
      /** Paths explicitly confirmed in this result. Omit for ordinary cache changes. */
      readonly confirmedPaths?: readonly (readonly string[])[];
      /** The native adapter separately supplies checked views for this raw publication. */
      readonly rawPublication?: true;
      /** Allow replacement while the checked view of this normalized refresh is pending. @internal */
      readonly refreshPublication?: true;
      /** An intervening edit may replace this active request's value while the request settles. */
      readonly supersedesExecution?: object;
    }
  | {
      readonly kind: "incomplete";
      /** Compare later confirmations to this partial result without publishing it. */
      readonly partial?: unknown;
    };

/** A scoped provider read, before Hesperia applies the checked output schema. @internal */
export interface NativeQuerySample {
  readonly readBase: (check: () => void) => MappedObservation;
  readonly visible: MappedObservation;
}

/** Receiver owned by the shared query resource; callbacks contain processing failures. */
export interface NativeObservationReceiver<Event> {
  /** Deliver one native event; even incomplete events supersede older processing. */
  readonly notify: (event: Event) => void;
  /** A reversible visible layer, independent of the committed Watch and its sequence. @internal */
  readonly project?: (
    sample: { readonly base: unknown; readonly visible: unknown } | undefined,
  ) => void;
  /** End this provider without replacing the retained observation issue. */
  readonly terminate: (cause: unknown) => void;
}

/** Native watch knowledge supplied by an optional adapter, with no component ownership. */
export interface NativeQueryObservation<Input, Event> {
  /** Exact native cache or provider identity. */
  readonly provider: object;
  /** Exact document, fixed context and representation identity. */
  readonly representation: object;
  /** Map a native event without borrowing metadata from an earlier execution. */
  readonly map: (event: Event) => MappedObservation | PromiseLike<MappedObservation>;
  /** Supply the visible event and read its base under the checked sample's currentness guard. @internal */
  readonly watchSamples?: (
    input: Input,
    receiver: NativeObservationReceiver<(check: () => void) => NativeQuerySample>,
  ) => () => void | Promise<void>;
  /** Start a watch for validated input and return its actual idempotent release. A returned
   * cleanup Promise is joined as part of that release.
   */
  readonly start: (
    input: Input,
    receiver: NativeObservationReceiver<Event>,
  ) => () => void | Promise<void>;
}

/** Captured core metadata; registration itself never prepares input or starts a watch. */
export interface RegisteredNativeQuery {
  readonly validateOutput?: (sample: unknown) => ReturnType<typeof validateStandardSchema>;
  readonly profile: ValidationProfile;
  readonly observation?: NativeQueryObservation<unknown, unknown>;
  readonly mapIdentity?: object;
  readonly startIdentity?: object;
  readonly sampleWatchIdentity?: object;
}

const queries = new WeakMap<object, RegisteredNativeQuery>();
const rawQueries = new WeakMap<object, RegisteredNativeQuery>();

/**
 * Attach exact schema references to an existing definition without changing raw Aeolia use.
 * @param definition - Original query in the graph's contract.
 * @param schemas - Once-selected schema instances, retained by identity.
 * @returns The identical definition with Hesperia's authored and completed types.
 * @throws TypeError when the definition already has incompatible registration.
 */
export function registerNativeQueryProfile<
  I,
  V,
  K extends string,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  schemas: NativeQuerySchemas<I, V, Raw, Completed> & {
    readonly output: StandardSchemaV1<V, Completed>;
  },
): NativeQueryDefinition<I, V, K, Raw, Completed, P, "derived">;
export function registerNativeQueryProfile<
  I,
  V,
  K extends string,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  schemas: NativeQuerySchemas<I, V, Raw, Completed> & { readonly output?: undefined },
): NativeQueryDefinition<I, V, K, Raw, Completed, P, "legacy">;
export function registerNativeQueryProfile<
  I,
  V,
  K extends string,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  schemas: NativeQuerySchemas<I, V, Raw, Completed>,
): NativeQueryDefinition<I, V, K, Raw, Completed, P>;
export function registerNativeQueryProfile<
  I,
  V,
  K extends string,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  schemas: NativeQuerySchemas<I, V, Raw, Completed>,
): NativeQueryDefinition<I, V, K, Raw, Completed, P> {
  register(definition, schemas);

  return definition as NativeQueryDefinition<I, V, K, Raw, Completed, P>;
}

/**
 * Register the real provider used by an ordinary query definition.
 * @param definition - Exact original definition; registration performs no I/O.
 * @param observation - Captured provider, representation, callbacks and optional schemas.
 * @returns The identical definition, preserving native input, result and key types.
 * @throws TypeError for malformed or incompatible repeated registration.
 */
export function registerNativeQueryObservation<
  I,
  V,
  K extends string,
  Event,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  observation: NativeQueryObservation<I, Event> & {
    readonly schemas: NativeQuerySchemas<I, V, Raw, Completed> & {
      readonly output: StandardSchemaV1<V, Completed>;
    };
  },
): NativeQueryDefinition<I, V, K, Raw, Completed, P, "derived">;
export function registerNativeQueryObservation<
  I,
  V,
  K extends string,
  Event,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  observation: NativeQueryObservation<I, Event> & {
    readonly schemas?: NativeQuerySchemas<I, V, Raw, Completed> & {
      readonly output?: undefined;
    };
  },
): NativeQueryDefinition<I, V, K, Raw, Completed, P, "legacy">;
export function registerNativeQueryObservation<
  I,
  V,
  K extends string,
  Event,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  observation: NativeQueryObservation<I, Event> & {
    readonly schemas?: NativeQuerySchemas<I, V, Raw, Completed>;
  },
): NativeQueryDefinition<I, V, K, Raw, Completed, P>;
export function registerNativeQueryObservation<
  I,
  V,
  K extends string,
  Event,
  Raw = I,
  Completed = V,
  P = never,
>(
  definition: QueryDefinition<I, V, K, P>,
  observation: NativeQueryObservation<I, Event> & {
    readonly schemas?: NativeQuerySchemas<I, V, Raw, Completed>;
  },
): NativeQueryDefinition<I, V, K, Raw, Completed, P> {
  const { provider, representation, map, start, watchSamples, schemas } = observation;

  if (
    !object(provider) ||
    !object(representation) ||
    typeof map !== "function" ||
    typeof start !== "function" ||
    (watchSamples !== undefined && typeof watchSamples !== "function")
  )
    throw new TypeError("Native query observation requires provider identities and callbacks");

  register(
    definition,
    schemas,
    Object.freeze({
      provider,
      representation,
      ...(watchSamples === undefined
        ? {}
        : {
            watchSamples: (
              input: unknown,
              receiver: NativeObservationReceiver<(check: () => void) => NativeQuerySample>,
            ) => watchSamples(input as I, receiver),
          }),
      map: (event: unknown) => map(event as Event),
      start: (input: unknown, receiver: NativeObservationReceiver<unknown>) =>
        start(input as I, receiver),
    }),
    map,
    start,
    watchSamples,
  );

  return definition as NativeQueryDefinition<I, V, K, Raw, Completed, P>;
}

function register<I, V, K extends string, Raw, Completed, P>(
  definition: QueryDefinition<I, V, K, P>,
  schemas: NativeQuerySchemas<I, V, Raw, Completed> | undefined,
  observation?: NativeQueryObservation<unknown, unknown>,
  mapIdentity?: object,
  startIdentity?: object,
  sampleWatchIdentity?: object,
): void {
  if (!object(definition) || definition.kind !== "query")
    throw new TypeError("Native query registration requires a query definition");

  const profile = internValidationProfile(schemas?.input, schemas?.output);
  const rawProfile = internValidationProfile(schemas?.input, undefined);
  const existing = queries.get(definition);

  if (existing) {
    if (
      existing.profile !== profile ||
      existing.observation?.provider !== observation?.provider ||
      existing.observation?.representation !== observation?.representation ||
      existing.mapIdentity !== mapIdentity ||
      existing.startIdentity !== startIdentity ||
      existing.sampleWatchIdentity !== sampleWatchIdentity
    )
      throw new TypeError("Native query already has an incompatible registration");

    return;
  }

  const output = profile.output;
  const registered = Object.freeze({
    profile,
    observation,
    mapIdentity,
    startIdentity,
    sampleWatchIdentity,
    ...(output === undefined
      ? {}
      : { validateOutput: (sample: unknown) => validateStandardSchema(output, sample) }),
  });
  const rawRegistered = Object.freeze({
    profile: rawProfile,
    observation,
    mapIdentity,
    startIdentity,
    sampleWatchIdentity,
  });

  queries.set(definition, registered);
  rawQueries.set(definition, rawRegistered);
}

/** Look up the exact full-profile registration without acquiring a resource. @internal */
export function nativeQueryRegistration(definition: object): RegisteredNativeQuery | undefined {
  return queries.get(definition);
}

/** Look up the same exact provider with its raw, untransformed observation profile. @internal */
export function nativeRawQueryRegistration(definition: object): RegisteredNativeQuery | undefined {
  return rawQueries.get(definition);
}

function object(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
