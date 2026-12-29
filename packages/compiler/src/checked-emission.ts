import type { CheckingSession, ProjectCheckingResult } from "./checking.ts";
import type { ModuleAnalysis } from "./compilation.ts";
import {
  analysisFingerprint,
  checkedAnalysisOrigin,
  checkedDataEncoding,
  checkedObjectIdentity,
  checkedSourceOrigin,
  type CheckedAnalysisOrigin,
  type CheckedSourceOrigin,
} from "./checking-origin.ts";

/** Compiler-internal source provenance; never exported from a package or tooling barrel. */
export type CheckedSessionOrigin = CheckedSourceOrigin;
export type { CheckedAnalysisOrigin };

/** Fingerprint exactly the analysis fields consumed by selected emission. */
export { analysisFingerprint, checkedDataEncoding, checkedObjectIdentity };

/** Join only a genuine session and the exact result object its getter issued. */
export function checkedSessionOrigin(
  session: CheckingSession,
  result: ProjectCheckingResult,
): CheckedSessionOrigin | undefined {
  return checkedSourceOrigin(session, result);
}

/** New emissions enroll only while their original native project remains active. */
export function checkedAnalysis(
  analysis: ModuleAnalysis,
): { readonly origin: CheckedSessionOrigin; readonly fact: CheckedAnalysisOrigin } | undefined {
  return checkedAnalysisOrigin(analysis);
}

/**
 * @internal Encode compiler-owned output data without invoking accessors or serialization hooks.
 * @param value Actual compiler output whose data is being retained.
 * @param includeIdentity Include original object and prototype identities for live integrity checks.
 * @returns Output data encoding, or undefined for unsupported or cyclic output.
 */
export function checkedOutputDataEncoding(
  value: unknown,
  includeIdentity = false,
): string | undefined {
  return encodeCheckedOutputData(value, new WeakSet(), includeIdentity);
}

function encodeCheckedOutputData(
  value: unknown,
  active: WeakSet<object>,
  includeIdentity: boolean,
): string | undefined {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "string") return `string:${JSON.stringify(value)}`;
  if (typeof value === "boolean") return value ? "boolean:true" : "boolean:false";

  if (typeof value === "number") {
    if (Number.isNaN(value)) return "number:NaN";
    if (value === Number.POSITIVE_INFINITY) return "number:+Infinity";
    if (value === Number.NEGATIVE_INFINITY) return "number:-Infinity";
    if (Object.is(value, -0)) return "number:-0";

    return `number:${value}`;
  }

  if (typeof value !== "object" || active.has(value)) return undefined;

  active.add(value);
  let identity = "";

  if (includeIdentity) {
    const prototype = Object.getPrototypeOf(value);

    identity = `identity:${checkedObjectIdentity(value)}:prototype:${prototype === null ? "null" : checkedObjectIdentity(prototype)}|`;
  }

  try {
    const properties: string[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") return undefined;

      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (!descriptor || !("value" in descriptor)) return undefined;

      const encoded = encodeCheckedOutputData(descriptor.value, active, includeIdentity);

      if (encoded === undefined) return undefined;

      const enumerable = descriptor.enumerable ? "1" : "0";
      const configurable = descriptor.configurable ? "1" : "0";
      const writable = descriptor.writable ? "1" : "0";
      const flags = `${enumerable}${configurable}${writable}`;

      properties.push(`${JSON.stringify(key)}:${flags}:${encoded}`);
    }

    const ownProperties = properties.join(",");

    if (Array.isArray(value)) return `${identity}array:[${ownProperties}]`;

    if (value instanceof Map) {
      const entries: string[] = [];

      for (const [key, item] of Map.prototype.entries.call(value) as IterableIterator<
        readonly [unknown, unknown]
      >) {
        const encodedKey = encodeCheckedOutputData(key, active, includeIdentity);
        const encodedItem = encodeCheckedOutputData(item, active, includeIdentity);

        if (encodedKey === undefined || encodedItem === undefined) return undefined;
        entries.push(`[${encodedKey},${encodedItem}]`);
      }

      return `${identity}map:[${entries.join(",")}]|properties:[${ownProperties}]`;
    }

    if (value instanceof Set) {
      const entries: string[] = [];

      for (const item of Set.prototype.values.call(value) as IterableIterator<unknown>) {
        const encoded = encodeCheckedOutputData(item, active, includeIdentity);

        if (encoded === undefined) return undefined;
        entries.push(encoded);
      }

      return `${identity}set:[${entries.join(",")}]|properties:[${ownProperties}]`;
    }

    return `${identity}object:[${ownProperties}]`;
  } finally {
    active.delete(value);
  }
}
