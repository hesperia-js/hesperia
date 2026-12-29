import type { StandardSchemaV1 } from "@standard-schema/spec";

type RuntimeSchema = StandardSchemaV1<unknown, unknown>;

export interface ValidationProfile {
  readonly input: RuntimeSchema | undefined;
  readonly output: RuntimeSchema | undefined;
}

const profilesByInputAndOutput = new WeakMap<
  RuntimeSchema,
  WeakMap<RuntimeSchema, ValidationProfile>
>();
const profilesByInputWithoutOutput = new WeakMap<RuntimeSchema, ValidationProfile>();
const profilesByOutputWithoutInput = new WeakMap<RuntimeSchema, ValidationProfile>();
const profileWithoutSchemas: ValidationProfile = Object.freeze({
  input: undefined,
  output: undefined,
});

/**
 * Intern an immutable record for one exact input/output schema-instance pair.
 *
 * Schema references use object identity, and absence is part of the pair. The
 * weak cache does not own schema lifetimes. Each returned record retains the
 * selected references without executing or freezing them. Its object identity
 * is local to this module instance and is not a public, portable, or serialized
 * profile identifier.
 *
 * @param input - The selected input schema instance, if any.
 * @param output - The selected output schema instance, if any.
 * @returns The immutable pair record for these exact schema references.
 */
export function internValidationProfile(
  input: RuntimeSchema | undefined,
  output: RuntimeSchema | undefined,
): ValidationProfile {
  if (input !== undefined && output !== undefined) {
    let profilesByOutput = profilesByInputAndOutput.get(input);

    if (profilesByOutput === undefined) {
      profilesByOutput = new WeakMap();
      profilesByInputAndOutput.set(input, profilesByOutput);
    }

    const existing = profilesByOutput.get(output);

    if (existing !== undefined) return existing;

    const profile = Object.freeze({ input, output });

    profilesByOutput.set(output, profile);

    return profile;
  }

  if (input !== undefined) {
    const existing = profilesByInputWithoutOutput.get(input);

    if (existing !== undefined) return existing;

    const profile = Object.freeze({ input, output: undefined });

    profilesByInputWithoutOutput.set(input, profile);

    return profile;
  }

  if (output !== undefined) {
    const existing = profilesByOutputWithoutInput.get(output);

    if (existing !== undefined) return existing;

    const profile = Object.freeze({ input: undefined, output });

    profilesByOutputWithoutInput.set(output, profile);

    return profile;
  }

  return profileWithoutSchemas;
}
