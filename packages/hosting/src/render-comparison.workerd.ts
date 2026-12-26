import {
  isAnyArrayBuffer,
  isArgumentsObject,
  isArrayBufferView,
  isBoxedPrimitive,
  isDate,
  isGeneratorObject,
  isMap,
  isMapIterator,
  isNativeError,
  isPromise,
  isRegExp,
  isSet,
  isSetIterator,
  isWeakMap,
  isWeakSet,
} from "node:util/types";

const wireNominalKinds = [
  isAnyArrayBuffer,
  isArgumentsObject,
  isArrayBufferView,
  isBoxedPrimitive,
  isDate,
  isGeneratorObject,
  isMap,
  isMapIterator,
  isNativeError,
  isPromise,
  isRegExp,
  isSet,
  isSetIterator,
  isWeakMap,
  isWeakSet,
] as const;

function sameTree(left: unknown, right: unknown, checkWireKinds: boolean): boolean {
  if (Object.is(left, right)) return true;

  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;

  const leftArray = Array.isArray(left);
  const rightArray = Array.isArray(right);

  if (leftArray !== rightArray || Object.getPrototypeOf(left) !== Object.getPrototypeOf(right))
    return false;

  if (Object.prototype.toString.call(left) !== Object.prototype.toString.call(right)) return false;

  if (checkWireKinds && wireNominalKinds.some((test) => test(left))) return false;

  if (leftArray && rightArray) {
    if (left.length !== right.length) return false;

    for (let index = 0; index < left.length; index++) {
      const leftHasIndex = Object.hasOwn(left, index);
      const rightHasIndex = Object.hasOwn(right, index);

      if (leftHasIndex !== rightHasIndex) return false;
      if (leftHasIndex && !sameTree(left[index], right[index], checkWireKinds)) return false;
    }
  }

  const enumerableKeys = (value: object): PropertyKey[] =>
    Reflect.ownKeys(value).filter((key) => Object.getOwnPropertyDescriptor(value, key)?.enumerable);
  const leftKeys = enumerableKeys(left);
  const rightKeys = enumerableKeys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  const rightKeySet = new Set(rightKeys);
  const leftRecord = left as Record<PropertyKey, unknown>;
  const rightRecord = right as Record<PropertyKey, unknown>;

  for (const key of leftKeys) {
    if (!rightKeySet.has(key)) return false;

    if (leftArray && typeof key === "string") {
      const index = Number(key);

      if (Number.isInteger(index) && index >= 0 && index < left.length && String(index) === key)
        continue;
    }

    if (!sameTree(leftRecord[key], rightRecord[key], checkWireKinds)) return false;
  }

  return true;
}

/** @internal Compare parser projections and preflighted JSON trees. */
export function sameRenderedTree(left: unknown, right: unknown): boolean {
  return sameTree(left, right, false);
}

/** @internal Compare an original wire tree with its JSON-restored tree. */
export function sameCapturedWire(left: unknown, right: unknown): boolean {
  return sameTree(left, right, true);
}
