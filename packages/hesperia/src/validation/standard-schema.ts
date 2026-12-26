import type { StandardSchemaV1 } from "@standard-schema/spec";

const nativeThen = Promise.prototype.then;
const apply = Reflect.apply;

export type ValidationWorkTracker = (completion: Promise<void>) => void;

type QueryValidation<T> =
  | { readonly pending: false; readonly result: StandardSchemaV1.Result<T> }
  | {
      readonly pending: true;
      readonly original: Promise<StandardSchemaV1.Result<T>>;
      readonly chain: Promise<StandardSchemaV1.Result<T>>["then"];
    };

/** Reserve before calling the schema. A rejected validation is a result, not a cleanup failure. */
export function observeQueryValidation<T>(
  schema: StandardSchemaV1<unknown, T>,
  input: unknown,
  track: ValidationWorkTracker,
): QueryValidation<T> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();

  void promise.catch(() => undefined);
  track(promise);

  let result: StandardSchemaV1.Result<T> | Promise<StandardSchemaV1.Result<T>>;

  try {
    result = validateStandardSchema(schema, input);
  } catch (cause) {
    resolve();

    throw cause;
  }

  const incomplete = (cause: unknown): void => {
    reject(
      Object.assign(
        new Error("Validation observation failed; retirement is incomplete", { cause }),
        {
          incomplete: true,
          original: result,
        },
      ),
    );
  };
  let chain: unknown;

  try {
    chain =
      result !== null && (typeof result === "object" || typeof result === "function")
        ? Reflect.get(result, "then")
        : undefined;
  } catch (cause) {
    incomplete(cause);

    throw cause;
  }

  if (typeof chain !== "function") {
    resolve();

    return { pending: false, result: result as StandardSchemaV1.Result<T> };
  }

  // A provider may override then. Observe the original independently, ignoring
  // both payloads so retirement cannot assimilate a borrowed value.
  const settled = () => resolve();

  try {
    apply(nativeThen, result, [settled, settled]);
  } catch (cause) {
    // Observation can fail even when the captured method can deliver a result.
    incomplete(cause);
  }

  return {
    pending: true,
    original: result as Promise<StandardSchemaV1.Result<T>>,
    chain: chain as Promise<StandardSchemaV1.Result<T>>["then"],
  };
}

/**
 * Invoke one Standard Schema validator and preserve its sync or async result.
 * Provider issues and their paths pass through unchanged.
 *
 * @param schema - The provider-neutral schema selected by the caller.
 * @param input - The value passed to the schema's validation method.
 * @returns The provider's success or issue result.
 * @throws Synchronous provider exceptions pass through to the caller; a
 * rejected provider promise remains rejected.
 */
export function validateStandardSchema<Input, Output>(
  schema: StandardSchemaV1<Input, Output>,
  input: unknown,
): StandardSchemaV1.Result<Output> | Promise<StandardSchemaV1.Result<Output>> {
  return schema["~standard"].validate(input);
}
