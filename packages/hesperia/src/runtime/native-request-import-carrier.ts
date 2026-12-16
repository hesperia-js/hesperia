import { nativePromiseBrand } from "./retirement.ts";

type NativeRequestImportThunk = () => Promise<unknown>;

const NativeTypeError = TypeError;
const nativeArrayIsArray = Array.isArray;
const nativeDefineProperty = Object.defineProperty;
const nativeFreeze = Object.freeze;
const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeGetOwnPropertySymbols = Object.getOwnPropertySymbols;
const nativeIsExtensible = Object.isExtensible;
const nativeIsFrozen = Object.isFrozen;
const nativeOwnKeys = Reflect.ownKeys;
const nativeSymbol = Symbol;
const nativeSymbolKeyFor = Symbol.keyFor;
const nativeNumberIsSafeInteger = Number.isSafeInteger;

function readDenseNativeRequestImportThunks(
  value: unknown,
  requireFrozen: boolean,
): NativeRequestImportThunk[] {
  if (!nativeArrayIsArray(value))
    throw new NativeTypeError("A native request import carrier requires an array");

  const keys = nativeOwnKeys(value);
  const lengthDescriptor = nativeGetOwnPropertyDescriptor(value, "length");
  const length = lengthDescriptor?.value;

  if (
    !lengthDescriptor ||
    !("value" in lengthDescriptor) ||
    !nativeNumberIsSafeInteger(length) ||
    length < 0 ||
    keys.length !== length + 1 ||
    keys[length] !== "length" ||
    (requireFrozen &&
      (!nativeIsFrozen(value) ||
        lengthDescriptor.writable !== false ||
        lengthDescriptor.enumerable !== false ||
        lengthDescriptor.configurable !== false))
  )
    throw new NativeTypeError(
      requireFrozen
        ? "A native request import carrier must be a dense frozen array"
        : "A native request import thunk list must be a dense array",
    );

  const thunks: NativeRequestImportThunk[] = [];

  for (let index = 0; index < length; index++) {
    const key = `${index}`;
    const descriptor = nativeGetOwnPropertyDescriptor(value, key);

    if (
      keys[index] !== key ||
      !descriptor ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "function" ||
      descriptor.enumerable !== true ||
      (requireFrozen && (descriptor.writable !== false || descriptor.configurable !== false))
    )
      throw new NativeTypeError(
        "A native request import carrier must contain dense function entries",
      );

    for (let previous = 0; previous < thunks.length; previous++) {
      if (thunks[previous] === descriptor.value)
        throw new NativeTypeError("A native request import carrier contains a duplicate thunk");
    }

    nativeDefineProperty(thunks, key, {
      value: descriptor.value as NativeRequestImportThunk,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return thunks;
}

/** @internal Seal the compiler's exact fixed import functions on its descriptor array. */
export function sealNativeRequestImportCarrier<T extends readonly unknown[]>(
  descriptors: T,
  thunks: readonly NativeRequestImportThunk[],
): T {
  if (nativePromiseBrand === undefined)
    throw new NativeTypeError("Native request-import carriers are unavailable in browser runtimes");

  if (!nativeArrayIsArray(descriptors))
    throw new NativeTypeError("A native request import carrier requires its descriptor array");

  const descriptorSymbols = nativeGetOwnPropertySymbols(descriptors);

  if (descriptorSymbols.length !== 0 || !nativeIsExtensible(descriptors))
    throw new NativeTypeError("A descriptor array can receive one native request import carrier");

  const entries = readDenseNativeRequestImportThunks(thunks, false);

  if (entries.length === 0)
    throw new NativeTypeError("A native request import carrier requires at least one thunk");

  const carrier = nativeFreeze(entries);
  const key = nativeSymbol();

  nativeDefineProperty(descriptors, key, {
    value: carrier,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  return descriptors;
}

/** @internal Read the exact immutable function array sealed on a compiler descriptor array. */
export function readNativeRequestImportCarrier(
  descriptors: readonly unknown[],
): readonly NativeRequestImportThunk[] {
  if (nativePromiseBrand === undefined)
    throw new NativeTypeError("Native request-import carriers are unavailable in browser runtimes");

  if (!nativeArrayIsArray(descriptors))
    throw new NativeTypeError("A native request import carrier requires its descriptor array");

  const symbols = nativeGetOwnPropertySymbols(descriptors);

  if (symbols.length !== 1 || nativeSymbolKeyFor(symbols[0]!) !== undefined)
    throw new NativeTypeError("A descriptor array must have exactly one local carrier symbol");

  const carrierDescriptor = nativeGetOwnPropertyDescriptor(descriptors, symbols[0]!);

  if (
    !carrierDescriptor ||
    !("value" in carrierDescriptor) ||
    carrierDescriptor.enumerable !== false ||
    carrierDescriptor.writable !== false ||
    carrierDescriptor.configurable !== false
  )
    throw new NativeTypeError("A native request import carrier property must be immutable");

  readDenseNativeRequestImportThunks(carrierDescriptor.value, true);

  return carrierDescriptor.value as readonly NativeRequestImportThunk[];
}
