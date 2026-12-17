import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { matchesCanonicalClosureEvidence } from "./native-closure-canonical.ts";
import type { NativeTargetPolicyV1 } from "./native-target-policy.ts";

const referenceKey = "__hesperiaNativeClosureSourceReference";
const encoder = new TextEncoder();
const sourceKey = encoder.encode('"source"');
const referenceToken = encoder.encode(JSON.stringify(referenceKey));

type SourceEntry = {
  readonly id: number;
  readonly token: Uint8Array;
};

type SourceReplacement = {
  readonly start: number;
  readonly end: number;
  readonly reference: Uint8Array;
};

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && Buffer.compare(left, right) === 0;
}

function quotedEnd(bytes: Uint8Array, start: number): number {
  for (
    let quote = bytes.indexOf(34, start + 1);
    quote !== -1;
    quote = bytes.indexOf(34, quote + 1)
  ) {
    let index = quote - 1;

    while (index > start && bytes[index] === 92) index--;
    if ((quote - 1 - index) % 2 === 0) return quote + 1;
  }

  return 0;
}

function restoreSources(parsed: unknown, sources: readonly string[]): void {
  if (parsed === null || typeof parsed !== "object") return;

  const pending: object[] = [parsed];

  while (pending.length > 0) {
    const record = pending.pop() as Record<string, unknown>;

    for (const key of Object.keys(record)) {
      const value = record[key];

      if (value === null || typeof value !== "object") continue;

      if (
        key === "source" &&
        Object.hasOwn(value, referenceKey) &&
        Object.keys(value).length === 1
      ) {
        const id = (value as Record<string, unknown>)[referenceKey];

        if (typeof id === "number" && Number.isInteger(id) && id >= 0 && id < sources.length) {
          record[key] = sources[id];
          continue;
        }
      }

      pending.push(value);
    }
  }
}

function readProjectedClosure(bytes: Uint8Array): unknown {
  const entries = new Map<string, SourceEntry[]>();
  const sourceTokens: Uint8Array[] = [];
  const replacements: SourceReplacement[] = [];
  let projectedLength = bytes.length;
  let reused = false;

  for (let start = bytes.indexOf(34); start !== -1;) {
    const end = quotedEnd(bytes, start);

    if (!end) return;
    const token = bytes.subarray(start, end);

    // Do not reserve a name already present in the original record.
    if (sameBytes(token, referenceToken)) return;

    start = bytes.indexOf(34, end);
    if (start !== end + 1 || bytes[end] !== 58 || !sameBytes(token, sourceKey)) continue;

    const sourceEnd = quotedEnd(bytes, start);

    if (!sourceEnd) return;
    const source = bytes.subarray(start, sourceEnd);

    if (sameBytes(source, referenceToken)) return;

    const digest = createHash("sha256").update(source).digest("hex");
    const bucket = entries.get(digest);
    const entry = bucket?.find(({ token }) => sameBytes(source, token));
    const id = entry?.id ?? sourceTokens.length;
    const reference = encoder.encode("{" + JSON.stringify(referenceKey) + ":" + id + "}");

    if (reference.length < source.length) {
      if (entry) reused = true;
      else {
        sourceTokens.push(source);

        if (bucket) bucket.push({ id, token: source });
        else entries.set(digest, [{ id, token: source }]);
      }

      replacements.push({ start, end: sourceEnd, reference });
      projectedLength -= source.length - reference.length;
    }

    start = bytes.indexOf(34, sourceEnd);
  }

  if (!reused) return;

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const sources = sourceTokens.map((token) => JSON.parse(decoder.decode(token)) as string);
  const projected = new Uint8Array(projectedLength);
  let consumed = 0;
  let written = 0;

  for (const { start, end, reference } of replacements) {
    projected.set(bytes.subarray(consumed, start), written);
    written += start - consumed;
    projected.set(reference, written);
    written += reference.length;
    consumed = end;
  }

  projected.set(bytes.subarray(consumed), written);

  const parsed: unknown = JSON.parse(decoder.decode(projected));

  restoreSources(parsed, sources);

  // The projection is only a materializer. The original bytes still decide admission.
  if (matchesCanonicalClosureEvidence(bytes, parsed)) return parsed;
}

/** Read canonical evidence while sharing exact, repeated source literals within one record. */
export function readCanonicalClosureEvidence(bytes: Uint8Array, encodingError: string): unknown {
  try {
    const projected = readProjectedClosure(bytes);

    if (projected !== undefined) return projected;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)) throw error;
  }

  // Keep literal decoding and canonicality errors from the original reader.
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

  if (!matchesCanonicalClosureEvidence(bytes, parsed)) throw new TypeError(encodingError);
  return parsed;
}

/** A one-use handoff within one ordinary native Host admission. */
export class OrdinaryNativeClosureRead {
  readonly #files: ReadonlyMap<string, Uint8Array>;
  readonly #policy: NativeTargetPolicyV1;
  readonly #buildIdentity: string;
  #framework: object | undefined;
  #decoded: { readonly bytes: Uint8Array; readonly parsed: unknown } | undefined;

  constructor(
    files: ReadonlyMap<string, Uint8Array>,
    policy: NativeTargetPolicyV1,
    buildIdentity: string,
  ) {
    this.#files = files;
    this.#policy = policy;
    this.#buildIdentity = buildIdentity;
  }

  static readFramework(
    read: OrdinaryNativeClosureRead,
    bytes: Uint8Array,
    encodingError: string,
  ): unknown {
    const parsed = readCanonicalClosureEvidence(bytes, encodingError);

    read.#decoded = { bytes, parsed };
    return parsed;
  }

  static bindFramework(read: OrdinaryNativeClosureRead, framework: object): void {
    read.#framework = framework;
  }

  static readQualified(
    read: OrdinaryNativeClosureRead,
    files: ReadonlyMap<string, Uint8Array>,
    framework: object,
    policy: NativeTargetPolicyV1,
    buildIdentity: string,
    bytes: Uint8Array,
    encodingError: string,
  ): unknown {
    const decoded = read.#decoded;
    const selectedFramework = read.#framework;

    read.#decoded = undefined;
    read.#framework = undefined;

    // The view is mutable even though its owning stage is private.
    if (
      decoded?.bytes === bytes &&
      files === read.#files &&
      framework === selectedFramework &&
      policy === read.#policy &&
      buildIdentity === read.#buildIdentity &&
      matchesCanonicalClosureEvidence(bytes, decoded.parsed)
    )
      return decoded.parsed;

    return readCanonicalClosureEvidence(bytes, encodingError);
  }
}
