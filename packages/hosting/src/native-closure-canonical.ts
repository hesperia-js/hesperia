import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

type ArrayFrame = {
  readonly kind: "array";
  readonly values: readonly unknown[];
  index: number;
};

type ObjectFrame = {
  readonly kind: "object";
  readonly value: Readonly<Record<string, unknown>>;
  readonly keys: readonly string[];
  index: number;
};

const stringChunkUnits = 4096;
const hashChunkUnits = 64 * 1024;

/** Compare a decoded JSON value with its original UTF-8 bytes in native JSON.stringify order. */
export function matchesCanonicalClosureEvidence(bytes: Uint8Array, parsed: unknown): boolean {
  // The fatal TextDecoder used for parsing omits one leading UTF-8 BOM.
  let offset = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const encoder = new TextEncoder();
  const scratch = new Uint8Array(stringChunkUnits * 6 + 2);

  function matchEncoded(token: string): boolean {
    const { read, written } = encoder.encodeInto(token, scratch);

    if (read !== token.length || written > bytes.length - offset) return false;

    const actual = bytes.subarray(offset, offset + written);

    if (Buffer.compare(actual, scratch.subarray(0, written)) !== 0) return false;

    offset += written;

    return true;
  }

  function match(token: string): boolean {
    if (token.length >= stringChunkUnits) return matchEncoded(token);

    for (let index = 0; index < token.length; index++) {
      const unit = token.charCodeAt(index);

      if (unit > 0x7f) return matchEncoded(token);
      if (bytes[offset + index] !== unit) return false;
    }

    offset += token.length;

    return true;
  }

  return writeCanonicalClosureJson(parsed, match) && match("\n") && offset === bytes.length;
}

/** Hash a reconstructed native target in its original JSON field order without the file delimiter. */
export function digestNativeClosureTarget(target: unknown): string {
  const digest = createHash("sha256");
  const tokens: string[] = [];
  let units = 0;

  function flush(): void {
    digest.update(tokens.join(""));
    tokens.length = 0;
    units = 0;
  }

  const complete = writeCanonicalClosureJson(target, (token) => {
    tokens.push(token);
    units += token.length;

    if (units >= hashChunkUnits) flush();

    return true;
  });

  if (!complete) throw new TypeError("A reconstructed native target must contain JSON data");

  if (units !== 0) flush();

  return "sha256-" + digest.digest("hex");
}

function writeCanonicalClosureJson(parsed: unknown, write: (token: string) => boolean): boolean {
  const frames: (ArrayFrame | ObjectFrame)[] = [];

  function writeString(value: string): boolean {
    if (value.length <= stringChunkUnits) return write(JSON.stringify(value));
    if (!write('"')) return false;

    let start = 0;

    while (start < value.length) {
      let end = Math.min(start + stringChunkUnits, value.length);
      const last = value.charCodeAt(end - 1);

      // Keep a possible surrogate pair in one chunk so stringify preserves its spelling.
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      const encoded = JSON.stringify(value.slice(start, end));

      if (!write(encoded.slice(1, -1))) return false;
      start = end;
    }

    return write('"');
  }

  function enter(value: unknown): boolean {
    if (value === null) return write("null");

    if (Array.isArray(value)) {
      frames.push({ kind: "array", values: value, index: 0 });
      return write("[");
    }

    switch (typeof value) {
      case "string":
        return writeString(value);
      case "number":
      case "boolean":
        return write(JSON.stringify(value));
      case "object": {
        const record = value as Readonly<Record<string, unknown>>;

        frames.push({ kind: "object", value: record, keys: Object.keys(value), index: 0 });
        return write("{");
      }
      default:
        return false;
    }
  }

  if (!enter(parsed)) return false;

  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const count = frame.kind === "array" ? frame.values.length : frame.keys.length;

    if (frame.index === count) {
      frames.pop();
      if (!write(frame.kind === "array" ? "]" : "}")) return false;
      continue;
    }

    const index = frame.index++;

    if (index > 0 && !write(",")) return false;

    if (frame.kind === "array") {
      if (!enter(frame.values[index])) return false;
    } else {
      const key = frame.keys[index]!;

      if (!writeString(key) || !write(":") || !enter(frame.value[key])) return false;
    }
  }

  return true;
}
