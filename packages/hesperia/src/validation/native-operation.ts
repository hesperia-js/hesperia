import type { StandardSchemaV1 } from "@standard-schema/spec";
import { internValidationProfile, type ValidationProfile } from "./profiles.ts";
import { requireOperationValue } from "./operation.ts";
import {
  observeQueryValidation,
  validateStandardSchema,
  type ValidationWorkTracker,
} from "./standard-schema.ts";

type RuntimeSchema = StandardSchemaV1<unknown, unknown>;

/** Successfully prepared native input and its exact retained schema pair. @internal */
export interface PreparedProfileQueryInput<Input> {
  readonly input: Input;
  readonly profile: ValidationProfile;
}

/** Prepare native query input before key evaluation without reselecting schemas. @internal */
export function prepareProfileQueryInput(
  input: unknown,
  profile: ValidationProfile,
  track: ValidationWorkTracker,
): PreparedProfileQueryInput<unknown> | Promise<PreparedProfileQueryInput<unknown>> {
  if (profile.input === undefined) return { input, profile };

  const validation = observeQueryValidation(profile.input, input, track);
  const prepare = (settled: StandardSchemaV1.Result<unknown>) => ({
    input: requireOperationValue(settled),
    profile,
  });

  return validation.pending
    ? Reflect.apply(validation.chain, validation.original, [prepare])
    : prepare(validation.result);
}

/** Complete a finite request using the same output schema retained for observation. @internal */
export function completeProfileQueryValue(
  value: unknown,
  validate: ((sample: unknown) => ReturnType<typeof validateStandardSchema>) | undefined,
): unknown {
  if (validate === undefined) return value;

  const result = validate(value);

  return isPromiseLikeResult(result)
    ? result.then(requireOperationValue)
    : requireOperationValue(result);
}

/** The independently selected schemas for one native operation invocation. */
export interface OperationSchemaSelection {
  /** Input schema selected for this invocation, or `undefined` when absent. */
  readonly input?: RuntimeSchema | undefined;

  /** Output schema selected for this invocation, or `undefined` when absent. */
  readonly output?: RuntimeSchema | undefined;
}

/** Completion capability passed with one adapter-replaced invocation envelope. */
export interface NativeOperationCompletion {
  /**
   * Opaque identity of the exact interned input/output schema pair.
   *
   * The record retains those schema references and is local to this runtime.
   * Native adapters may use it for identity comparison, but must not encode it
   * structurally or treat it as a portable identifier.
   */
  readonly profile: object;

  /**
   * Validate and unwrap one native result using the selected output schema.
   *
   * This receiver-free callback captures the output schema only. It does not
   * retain the input, replacement closure, owner, graph, or task signal.
   *
   * @param nativeValue - Result produced by the native operation callback.
   * @returns The unchanged native value when no output schema was selected,
   * otherwise the transformed result synchronously or through a PromiseLike.
   * @throws Synchronously for a provider exception or validation issues; async
   * provider rejection and validation issues reject the returned PromiseLike.
   */
  readonly complete: (nativeValue: unknown) => unknown | PromiseLike<unknown>;
}

/** Values read from and rebuilt into one adapter-private invocation envelope. */
export interface NativeCallSelection {
  /**
   * Raw declared input for this invocation before schema validation.
   *
   * The reference is borrowed and may be passed through unchanged when no input
   * schema is selected.
   */
  readonly input: unknown;

  /** Effective schema references snapshotted by the adapter for this call. */
  readonly schemas: OperationSchemaSelection;

  /**
   * Receiver-free callback that builds an adapter-private envelope from the
   * validated input and completion.
   *
   * The adapter owns preservation of native context, options, and request
   * encoding. Return a nonthenable envelope even when its input field contains
   * a thenable, so PromiseLike validation does not assimilate that input before
   * the adapter receives it. The input remains borrowed; this policy does not
   * clone or freeze it.
   *
   * @param input - Schema-transformed input, or the original input when no input
   * schema was selected.
   * @param completion - Frozen per-invocation result completion capability.
   * @returns The nonthenable rebuilt adapter-private envelope.
   * @throws Synchronous adapter replacement errors propagate unchanged; when
   * replacement runs after asynchronous validation, they reject its PromiseLike.
   */
  readonly replace: (input: unknown, completion: NativeOperationCompletion) => unknown;
}

/** Frozen adapter-independent operation preparation policy. */
export interface NativeOperationPolicy {
  /**
   * Prepare one private adapter envelope for a native operation call.
   *
   * This preserves the synchronous path for absent schemas and synchronous
   * validators. An asynchronous input validator returns a PromiseLike that
   * fulfills with the rebuilt envelope. The core data adapter owns
   * pre-acquisition authority and Task cancellation; Aeolia owns settlement
   * after native dispatch. This factory owns neither lifecycle.
   *
   * @param rawEnvelope - Adapter-private invocation envelope supplied by the
   * native adapter.
   * @returns The identical envelope when both schemas are absent, a replaced
   * envelope synchronously, or a PromiseLike of the replaced envelope.
   * @throws Synchronous reader, input-validation, or replacement errors
   * propagate unchanged. Input-validation faults or replacement errors after
   * asynchronous validation reject the returned PromiseLike unchanged.
   */
  readonly prepare: (rawEnvelope: unknown) => unknown | PromiseLike<unknown>;
}

// Imported APIs snapshot the prepare function. Keep ownership on that exact function,
// without changing the arguments seen by a third-party policy.
const queryPreparers = new WeakMap<
  NativeOperationPolicy["prepare"],
  (input: unknown, track: ValidationWorkTracker) => unknown
>();

/** @internal Prepare a Query through its captured policy. */
export function prepareNativeQueryOperation(
  policy: NativeOperationPolicy,
  input: unknown,
  track: ValidationWorkTracker,
): unknown {
  const prepare = queryPreparers.get(policy.prepare);

  return prepare ? prepare(input, track) : policy.prepare(input);
}

/**
 * Create a frozen policy for preparing adapter-owned native operation envelopes.
 *
 * `readCall` must synchronously validate the adapter's private envelope shape,
 * snapshot its effective schema references once, and return a receiver-free
 * replacement closure retaining the adapter's native context and options. Its
 * replacement must return a nonthenable envelope, even when transformed input
 * is thenable. Reader and replacement errors are not wrapped. This policy
 * validates only the selected input schema and creates completion for the
 * selected output schema; it does not resolve defaults or overrides, own
 * operation stages, or capture owner or graph state.
 *
 * If neither schema is selected, preparation returns the original envelope
 * unchanged without evaluating a schema, interning a profile, or calling the
 * replacement closure. An output-only selection prepares synchronously.
 * Provider exceptions remain their original reasons; validation issues use the
 * ordinary internal operation-validation Error with its original readonly issues.
 *
 * @param readCall - Adapter-owned synchronous callback that receives the raw
 * private envelope and returns its single selected input/schema pair and
 * receiver-free replacement closure. It snapshots effective schema references
 * once; it does not start validation or native work. Any synchronous reader
 * error propagates unchanged from `prepare`.
 * @returns A frozen policy whose `prepare` callback preserves synchronous
 * completion and returns PromiseLike only when input validation is asynchronous.
 */
export function createNativeOperationPolicy(
  readCall: (rawEnvelope: unknown) => NativeCallSelection,
): NativeOperationPolicy {
  const prepareCall = (
    rawEnvelope: unknown,
    track?: ValidationWorkTracker,
  ): unknown | PromiseLike<unknown> => {
    const selection = readCall(rawEnvelope);
    const { input, schemas } = selection;
    const inputSchema = schemas.input;
    const outputSchema = schemas.output;

    if (inputSchema === undefined && outputSchema === undefined) return rawEnvelope;

    const profile = internValidationProfile(inputSchema, outputSchema);
    const completion = createCompletion(outputSchema, profile);
    const replace = selection.replace;

    if (inputSchema === undefined) return replace(input, completion);

    if (track) {
      const validation = observeQueryValidation(inputSchema, input, track);
      const finish = (settled: StandardSchemaV1.Result<unknown>) =>
        replace(requireOperationValue(settled), completion);

      return validation.pending
        ? Reflect.apply(validation.chain, validation.original, [finish])
        : finish(validation.result);
    }

    const result = validateStandardSchema(inputSchema, input);

    if (isPromiseLikeResult(result)) {
      return result.then((validationResult) => {
        const validatedInput = requireOperationValue(validationResult);

        return replace(validatedInput, completion);
      });
    }

    return replace(requireOperationValue(result), completion);
  };

  const prepare = (rawEnvelope: unknown) => prepareCall(rawEnvelope);

  queryPreparers.set(prepare, prepareCall);

  return Object.freeze({ prepare });
}

function createCompletion(
  outputSchema: RuntimeSchema | undefined,
  profile: object,
): NativeOperationCompletion {
  const complete =
    outputSchema === undefined ? completeWithoutSchema : createSchemaCompletion(outputSchema);

  return Object.freeze({ profile, complete });
}

function createSchemaCompletion(
  outputSchema: RuntimeSchema,
): (nativeValue: unknown) => unknown | PromiseLike<unknown> {
  return (nativeValue) => {
    const result = validateStandardSchema(outputSchema, nativeValue);

    if (isPromiseLikeResult(result)) {
      return result.then((validationResult) => requireOperationValue(validationResult));
    }

    return requireOperationValue(result);
  };
}

function completeWithoutSchema(nativeValue: unknown): unknown {
  return nativeValue;
}

function isPromiseLikeResult<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return false;

  return typeof (value as PromiseLike<T>).then === "function";
}
