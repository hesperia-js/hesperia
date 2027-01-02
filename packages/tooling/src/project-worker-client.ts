import { mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  snapshotChannelProjectDefaults,
  type ChannelProjectDefaults,
  type CompiledProjectPolicy,
} from "hesperia/runtime";
import {
  readIssuedManagedDevelopmentOutputObservation,
  runtimeKeyRegistry,
  type IssueCompiledUpdateFactsResult,
  type ManagedDevelopmentOutputObservation,
  type StaticProjectPolicyEvidence,
} from "@hesperia/compiler/tooling";
import type { TargetedControlRecordV3 } from "@hesperia/hosting";
import {
  captureInput,
  encodeTargetedControlRecord,
  resolveMountPath,
  snapshotTargetedControl,
  validateAssets,
  validatePublicFiles,
  validateTargetedCapturedBuild,
  validateTargetedStaticCapturedBuild,
  type MainIssuedDevelopmentSsrSelectionV1,
} from "@hesperia/hosting/internal";
import {
  ProjectError,
  developmentBuildSourceCapture,
  developmentUpdateCapture,
  developmentUpdateProvenance,
  recordDevelopmentUpdateProvenance,
  type BrowserBuild,
  type DevelopmentBuildSourceCaptureV2,
  type DevelopmentOriginalInputWitnessV1,
  type ProjectConfigurationSourceEvidenceV1,
  type DevelopmentBuild,
  type PreparedBuild,
  type PreparedPluginEditorWire,
  type TargetedPreparedBuild,
  type DevelopmentSsrBuildResultV1,
  type DevelopmentSsrPreparedFrameV1,
  type DevelopmentSsrContinuationFrameV1,
  type ProjectDiagnostic,
  type ProjectCheckCommandResult,
} from "./project.ts";
import {
  snapshotCloudflareAdapterBuildInput,
  type CloudflareAdapterBuildInputV1,
} from "./cloudflare-adapter-build-input.ts";
import { decodePublicValue } from "./public-values.ts";
import type { ProjectLintEngine } from "./configuration.ts";
import type { PluginCaptureUseV1 } from "./plugin-pipeline.ts";
import { digestPluginCapture } from "./plugin-capture-digest.ts";
import type { PluginWatch } from "./plugins.ts";
import { createProjectWorkerLauncher, type DevelopmentProjectWorkerIpcV1 } from "./cli-startup.ts";

const PREFIX = "HESPERIA_PROJECT_WORKER:";
const DEVELOPMENT_IPC_CONTROL_LIMIT = 64 * 1024;
const DEVELOPMENT_IPC_CHUNK_LIMIT = 256 * 1024;
const DEVELOPMENT_BROWSER_FINALIZATION_DEADLINE_MS = 60_000;

type DevelopmentTransportEncoding = "bytes" | "utf16le";
type DevelopmentTransportNode = readonly unknown[];

interface DevelopmentTransportBody {
  readonly id: number;
  readonly encoding: DevelopmentTransportEncoding;
  readonly byteLength: number;
  readonly sha256: string;
  readonly source: string | Uint8Array | Blob;
}

interface DevelopmentTransportSpoolRow {
  readonly write: (bytes: Uint8Array) => Promise<void>;
  readonly seal: () => Promise<void>;
}

interface DevelopmentWorkerSpool {
  createRow(key: string): Promise<DevelopmentTransportSpoolRow>;
  read(key: string): Promise<Uint8Array & { toString(encoding: "utf8"): string }>;
  readChunks(key: string): AsyncGenerator<Uint8Array>;
  cleanup(): Promise<void>;
}

interface DevelopmentTransportBodyLocationBase {
  readonly direction: DevelopmentTransportDirection;
  readonly frameId: number;
  readonly bodyId: number;
  readonly encoding: DevelopmentTransportEncoding;
  readonly byteLength: number;
  readonly sha256: string;
}

type DevelopmentTransportBodyLocation = DevelopmentTransportBodyLocationBase &
  (
    | { readonly kind: "source"; readonly source: string | Uint8Array }
    | { readonly kind: "spool"; readonly spoolKey: string }
    | {
        readonly kind: "reference";
        readonly sourceDirection: DevelopmentTransportDirection;
        readonly sourceFrameId: number;
        readonly sourceBodyId: number;
      }
  );

interface DevelopmentWorkerIpcBodyTable {
  get(
    direction: DevelopmentTransportDirection,
    frameId: number,
    bodyId: number,
  ): DevelopmentTransportBodyLocation | undefined;
  candidates(
    encoding: DevelopmentTransportEncoding,
    byteLength: number,
    sha256: string,
  ): readonly DevelopmentTransportBodyLocation[];
  register(location: DevelopmentTransportBodyLocation): void;
  clear(): void;
}

/** @internal Create the request-scoped table shared by the exact development worker channels. */
export function createDevelopmentWorkerIpcBodyTable(): DevelopmentWorkerIpcBodyTable {
  const rows = new Map<string, DevelopmentTransportBodyLocation>();
  const sealedBodies = new Map<string, DevelopmentTransportBodyLocation[]>();
  const rowKey = (
    direction: DevelopmentTransportDirection,
    frameId: number,
    bodyId: number,
  ): string => `${direction}:${frameId}:${bodyId}`;
  const sealKey = (
    encoding: DevelopmentTransportEncoding,
    byteLength: number,
    sha256: string,
  ): string => `${encoding}:${byteLength}:${sha256}`;

  return {
    get: (direction, frameId, bodyId) => rows.get(rowKey(direction, frameId, bodyId)),
    candidates: (encoding, byteLength, sha256) =>
      sealedBodies.get(sealKey(encoding, byteLength, sha256)) ?? [],
    register(location) {
      const key = rowKey(location.direction, location.frameId, location.bodyId);
      if (rows.has(key)) throw new TypeError("Development IPC body table row was registered twice");
      rows.set(key, location);
      const seal = sealKey(location.encoding, location.byteLength, location.sha256);
      const candidates = sealedBodies.get(seal);
      if (candidates) candidates.push(location);
      else sealedBodies.set(seal, [location]);
    },
    clear() {
      rows.clear();
      sealedBodies.clear();
    },
  };
}

async function* developmentTransportBodyLocationChunks(
  location: DevelopmentTransportBodyLocation,
  table: DevelopmentWorkerIpcBodyTable,
  spool: DevelopmentWorkerSpool | undefined,
): AsyncGenerator<Uint8Array> {
  if (location.kind === "spool") {
    if (!spool) throw new TypeError("Development IPC body table references a missing parent spool");
    yield* spool.readChunks(location.spoolKey);
    return;
  }

  if (location.kind === "reference") {
    const source = table.get(
      location.sourceDirection,
      location.sourceFrameId,
      location.sourceBodyId,
    );
    if (!source)
      throw new TypeError("Development IPC body reference has no earlier sealed source row");
    yield* developmentTransportBodyLocationChunks(source, table, spool);
    return;
  }

  yield* developmentTransportBodyChunks({
    id: location.bodyId,
    encoding: location.encoding,
    byteLength: location.byteLength,
    sha256: location.sha256,
    source: location.source,
  });
}

async function equalDevelopmentBodyChunks(
  left: AsyncIterable<Uint8Array>,
  right: AsyncIterable<Uint8Array>,
): Promise<boolean> {
  const leftIterator = left[Symbol.asyncIterator]();
  const rightIterator = right[Symbol.asyncIterator]();
  let leftChunk: Uint8Array | undefined;
  let rightChunk: Uint8Array | undefined;
  let leftOffset = 0;
  let rightOffset = 0;
  let leftDone = false;
  let rightDone = false;
  let equal = false;
  let failed = false;
  let failure: unknown;

  try {
    for (;;) {
      if (!leftChunk || leftOffset === leftChunk.byteLength) {
        const next = await leftIterator.next();
        leftDone = next.done === true;
        leftChunk = next.done ? undefined : next.value;
        leftOffset = 0;
      }
      if (!rightChunk || rightOffset === rightChunk.byteLength) {
        const next = await rightIterator.next();
        rightDone = next.done === true;
        rightChunk = next.done ? undefined : next.value;
        rightOffset = 0;
      }

      if (leftDone || rightDone) {
        equal = leftDone && rightDone;
        break;
      }
      const leftBytes = leftChunk!;
      const rightBytes = rightChunk!;
      const count = Math.min(
        leftBytes.byteLength - leftOffset,
        rightBytes.byteLength - rightOffset,
      );
      let differs = false;

      for (let index = 0; index < count; index++)
        if (leftBytes[leftOffset + index] !== rightBytes[rightOffset + index]) {
          differs = true;
          break;
        }

      if (differs) break;

      leftOffset += count;
      rightOffset += count;
    }
  } catch (error) {
    failed = true;
    failure = error;
  }

  const cleanupFailures: unknown[] = [];
  for (const iterator of [leftIterator, rightIterator])
    try {
      await iterator.return?.();
    } catch (error) {
      cleanupFailures.push(error);
    }

  if (failed) {
    if (cleanupFailures.length)
      throw new AggregateError(
        [failure, ...cleanupFailures],
        "Development body comparison and iterator cleanup failed",
        {
          cause: failure,
        },
      );
    throw failure;
  }
  if (cleanupFailures.length)
    throw new AggregateError(
      cleanupFailures,
      "Development body comparison iterator cleanup failed",
    );

  return equal;
}

async function* developmentTransportSyncChunks(
  chunks: Iterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield* chunks;
}

async function verifyDevelopmentTransportBodyLocation(
  location: DevelopmentTransportBodyLocation,
  table: DevelopmentWorkerIpcBodyTable,
  spool: DevelopmentWorkerSpool | undefined,
): Promise<void> {
  const hasher = new Bun.CryptoHasher("sha256");
  let byteLength = 0;

  for await (const chunk of developmentTransportBodyLocationChunks(location, table, spool)) {
    byteLength += chunk.byteLength;
    if (byteLength > location.byteLength)
      throw new TypeError("Development IPC body table row grew beyond its sealed length");
    hasher.update(chunk);
  }

  if (byteLength !== location.byteLength || hasher.digest("hex") !== location.sha256)
    throw new TypeError("Development IPC body table row changed after its seal");
}

async function findDevelopmentTransportBodyReference(
  body: DevelopmentTransportBody,
  table: DevelopmentWorkerIpcBodyTable,
  spool: DevelopmentWorkerSpool | undefined,
): Promise<DevelopmentTransportBodyLocation | undefined> {
  for (const candidate of table.candidates(body.encoding, body.byteLength, body.sha256)) {
    await verifyDevelopmentTransportBodyLocation(candidate, table, spool);

    if (
      await equalDevelopmentBodyChunks(
        developmentTransportSyncChunks(developmentTransportBodyChunks(body)),
        developmentTransportBodyLocationChunks(candidate, table, spool),
      )
    )
      return candidate;
  }

  return undefined;
}

async function readDevelopmentTransportBodyLocation(
  location: DevelopmentTransportBodyLocation,
  table: DevelopmentWorkerIpcBodyTable,
  spool: DevelopmentWorkerSpool | undefined,
): Promise<Uint8Array> {
  if (location.kind === "spool") {
    if (!spool) throw new TypeError("Development IPC body table references a missing parent spool");
    const bytes = await spool.read(location.spoolKey);

    if (
      bytes.byteLength !== location.byteLength ||
      new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== location.sha256
    )
      throw new TypeError("Development IPC spooled body changed after its seal");
    return bytes;
  }

  if (location.kind === "reference") {
    const source = table.get(
      location.sourceDirection,
      location.sourceFrameId,
      location.sourceBodyId,
    );
    if (!source)
      throw new TypeError("Development IPC body reference has no earlier sealed source row");
    return readDevelopmentTransportBodyLocation(source, table, spool);
  }

  const bytes =
    typeof location.source === "string"
      ? Buffer.from(location.source, "utf16le")
      : Buffer.from(location.source.buffer, location.source.byteOffset, location.source.byteLength);

  if (
    bytes.byteLength !== location.byteLength ||
    new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== location.sha256
  )
    throw new TypeError("Development IPC in-memory body changed after its seal");
  return bytes;
}

async function createDevelopmentWorkerSpool(): Promise<DevelopmentWorkerSpool> {
  const directory = await mkdtemp(join(tmpdir(), "hesperia-development-worker-"));
  const root = resolve(directory);
  const tempRoot = resolve(tmpdir());

  if (dirname(root) !== tempRoot) {
    await rm(root, { recursive: true, force: true });
    throw new Error("Development worker spool escaped its temporary parent");
  }

  const rows = new Map<
    string,
    { readonly path: string; readonly close: () => Promise<void>; sealed: boolean }
  >();
  const cleanupFailures: unknown[] = [];
  let cleanupTask: Promise<void> | undefined;

  return Object.freeze({
    async createRow(key: string): Promise<DevelopmentTransportSpoolRow> {
      if (!/^[a-z0-9-]+$/u.test(key) || rows.has(key))
        throw new TypeError("Development worker spool row identity is invalid or duplicated");

      const path = join(root, `${key}.bin`);
      const file = await open(path, "wx", 0o600);
      let sealed = false;
      let closeTask: Promise<void> | undefined;
      const close = (): Promise<void> => {
        if (!closeTask) closeTask = file.close();
        return closeTask;
      };
      const row = {
        path,
        close,
        get sealed() {
          return sealed;
        },
        set sealed(value: boolean) {
          sealed = value;
        },
      };
      rows.set(key, row);

      return Object.freeze({
        async write(bytes: Uint8Array): Promise<void> {
          if (sealed) throw new Error("Development worker spool row is already sealed");
          let offset = 0;

          while (offset < bytes.byteLength) {
            const { bytesWritten } = await file.write(
              bytes,
              offset,
              bytes.byteLength - offset,
              null,
            );
            const remaining = bytes.byteLength - offset;
            if (
              !Number.isSafeInteger(bytesWritten) ||
              bytesWritten <= 0 ||
              bytesWritten > remaining
            )
              throw new Error("Development worker spool made invalid or zero write progress");
            offset += bytesWritten;
          }
        },
        async seal(): Promise<void> {
          if (sealed) throw new Error("Development worker spool row was sealed twice");
          await close();
          sealed = true;
        },
      });
    },
    async read(key: string): Promise<Buffer> {
      const row = rows.get(key);
      if (!row?.sealed) throw new Error("Development worker spool row is not sealed");
      return readFile(row.path);
    },
    async *readChunks(key: string): AsyncGenerator<Uint8Array> {
      const row = rows.get(key);
      if (!row?.sealed) throw new Error("Development worker spool row is not sealed");
      const file = await open(row.path, "r");
      const buffer = new Uint8Array(DEVELOPMENT_IPC_CHUNK_LIMIT);
      let offset = 0;

      try {
        for (;;) {
          const { bytesRead } = await file.read(buffer, 0, buffer.byteLength, offset);
          if (bytesRead === 0) return;
          offset += bytesRead;
          yield buffer.slice(0, bytesRead);
        }
      } finally {
        await file.close();
      }
    },
    cleanup(): Promise<void> {
      if (cleanupTask) return cleanupTask;

      cleanupTask = (async () => {
        for (const row of rows.values()) {
          try {
            await row.close();
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        try {
          if (dirname(root) !== tempRoot)
            throw new Error("Development worker spool cleanup escaped its temporary parent");
          await rm(root, { recursive: true, force: true });
        } catch (error) {
          cleanupFailures.push(error);
        }

        if (cleanupFailures.length)
          throw new AggregateError(cleanupFailures, "Development worker spool cleanup failed");
      })();

      return cleanupTask;
    },
  });
}

function* developmentTransportBodyChunks(body: DevelopmentTransportBody): Iterable<Uint8Array> {
  if (body.encoding === "bytes") {
    const bytes = body.source as Uint8Array;

    for (let offset = 0; offset < bytes.byteLength; offset += DEVELOPMENT_IPC_CHUNK_LIMIT)
      yield bytes.subarray(
        offset,
        Math.min(bytes.byteLength, offset + DEVELOPMENT_IPC_CHUNK_LIMIT),
      );

    return;
  }

  const source = body.source as string;
  const codeUnitsPerChunk = Math.floor(DEVELOPMENT_IPC_CHUNK_LIMIT / 2);

  for (let offset = 0; offset < source.length; offset += codeUnitsPerChunk)
    yield Buffer.from(source.slice(offset, offset + codeUnitsPerChunk), "utf16le");
}

async function* productionBuildBlobChunks(blob: Blob): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < blob.size; offset += DEVELOPMENT_IPC_CHUNK_LIMIT)
    yield new Uint8Array(
      await blob.slice(offset, offset + DEVELOPMENT_IPC_CHUNK_LIMIT).arrayBuffer(),
    );
}

function developmentTransportDigest(bytes: Iterable<Uint8Array>): string {
  const hasher = new Bun.CryptoHasher("sha256");

  for (const chunk of bytes) hasher.update(chunk);

  return hasher.digest("hex");
}

function encodeDevelopmentTransportValue(
  value: unknown,
  productionBodies?: ReadonlyMap<Blob, string>,
): {
  readonly tree: DevelopmentTransportNode;
  readonly bodies: readonly DevelopmentTransportBody[];
} {
  const bodies: DevelopmentTransportBody[] = [];
  const ancestors = new Set<object>();
  const addBody = (
    source: string | Uint8Array,
    encoding: DevelopmentTransportEncoding,
  ): DevelopmentTransportNode => {
    const id = bodies.length;
    const byteLength =
      encoding === "bytes" ? (source as Uint8Array).byteLength : (source as string).length * 2;

    if (!Number.isSafeInteger(byteLength) || byteLength < 0)
      throw new TypeError("Development worker body length is outside the supported range");

    const provisional: DevelopmentTransportBody = {
      id,
      encoding,
      byteLength,
      sha256: "",
      source,
    };
    const sha256 = developmentTransportDigest(developmentTransportBodyChunks(provisional));
    bodies.push(Object.freeze({ ...provisional, sha256 }));

    return ["body", id, encoding, byteLength, sha256];
  };
  const visit = (item: unknown): DevelopmentTransportNode => {
    if (item === null || item === undefined) return ["null"];
    if (typeof item === "boolean") return ["boolean", item];
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return ["null"];
      return ["number", item];
    }
    if (typeof item === "string") {
      if (item.length > DEVELOPMENT_IPC_CONTROL_LIMIT / 8) return addBody(item, "utf16le");
      return ["string", item];
    }
    if (item instanceof Uint8Array) {
      if (productionBodies)
        throw new TypeError("Production build binary bodies must be sealed Blobs");

      return addBody(item, "bytes");
    }

    if (item instanceof Blob) {
      const sha256 = productionBodies?.get(item);

      if (!sha256) throw new TypeError("Production build Blob has no sealed sender identity");

      const id = bodies.length;

      bodies.push(
        Object.freeze({ id, encoding: "bytes", byteLength: item.size, sha256, source: item }),
      );

      return ["body", id, "bytes", item.size, sha256];
    }
    if (typeof item !== "object")
      throw new TypeError("Development worker IPC frames must contain data values");
    if (ancestors.has(item))
      throw new TypeError("Development worker IPC frames cannot contain cycles");
    ancestors.add(item);

    try {
      const fields = ownDataFields(item, "Development worker IPC value");

      if (Array.isArray(item)) {
        if (
          Object.getPrototypeOf(item) !== Array.prototype ||
          typeof fields.length !== "number" ||
          !Number.isSafeInteger(fields.length) ||
          fields.length < 0 ||
          Reflect.ownKeys(fields).length !== fields.length + 1 ||
          Array.from({ length: fields.length }, (_, index) => index).some(
            (index) => !Object.hasOwn(fields, index),
          )
        )
          throw new TypeError("Development worker IPC arrays must be dense standard arrays");

        return ["array", Array.from({ length: fields.length }, (_, index) => visit(fields[index]))];
      }

      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null)
        throw new TypeError("Development worker IPC records must be plain data records");

      return [
        "record",
        Object.entries(fields)
          .filter(([, field]) => field !== undefined)
          .map(([key, field]) => [visit(key), visit(field)] as const),
      ];
    } finally {
      ancestors.delete(item);
    }
  };

  return Object.freeze({ tree: visit(value), bodies: Object.freeze(bodies) });
}

function* developmentTransportJsonPieces(value: unknown): Iterable<string> {
  if (Array.isArray(value)) {
    yield "[";

    for (let index = 0; index < value.length; index++) {
      if (index) yield ",";
      yield* developmentTransportJsonPieces(value[index]);
    }

    yield "]";
    return;
  }

  const encoded = JSON.stringify(value);
  if (encoded === undefined)
    throw new TypeError("Development worker transport metadata is not JSON data");
  yield encoded;
}

function* developmentTransportJsonChunks(value: unknown): Iterable<Uint8Array> {
  let buffer = new Uint8Array(DEVELOPMENT_IPC_CHUNK_LIMIT);
  let used = 0;

  for (const piece of developmentTransportJsonPieces(value)) {
    const bytes = Buffer.from(piece, "utf8");
    let offset = 0;

    while (offset < bytes.byteLength) {
      const count = Math.min(buffer.byteLength - used, bytes.byteLength - offset);
      buffer.set(bytes.subarray(offset, offset + count), used);
      used += count;
      offset += count;

      if (used === buffer.byteLength) {
        yield buffer;
        buffer = new Uint8Array(DEVELOPMENT_IPC_CHUNK_LIMIT);
        used = 0;
      }
    }
  }

  if (used) yield buffer.slice(0, used);
}

function measureDevelopmentTransportMetadata(value: unknown): {
  readonly byteLength: number;
  readonly sha256: string;
} {
  const hasher = new Bun.CryptoHasher("sha256");
  let byteLength = 0;

  for (const chunk of developmentTransportJsonChunks(value)) {
    byteLength += chunk.byteLength;
    if (!Number.isSafeInteger(byteLength))
      throw new TypeError("Development worker transport metadata exceeds the supported length");
    hasher.update(chunk);
  }

  return Object.freeze({ byteLength, sha256: hasher.digest("hex") });
}

interface DevelopmentReceivedBody {
  readonly encoding: DevelopmentTransportEncoding;
  readonly byteLength: number;
  readonly sha256: string;
  readonly reference?: {
    readonly direction: DevelopmentTransportDirection;
    readonly frameId: number;
    readonly bodyId: number;
  };
}

async function decodeDevelopmentTransportValue(
  value: unknown,
  bodies: ReadonlyMap<number, DevelopmentReceivedBody>,
  readBody: (id: number) => Promise<Uint8Array | Blob>,
): Promise<unknown> {
  const referenced = new Set<number>();
  const visit = async (node: unknown): Promise<unknown> => {
    if (!Array.isArray(node))
      throw new TypeError("Development worker transport metadata node must be an array");
    const tag = node[0];

    if (tag === "null" && node.length === 1) return null;
    if (tag === "boolean" && node.length === 2 && typeof node[1] === "boolean") return node[1];
    if (
      tag === "number" &&
      node.length === 2 &&
      typeof node[1] === "number" &&
      Number.isFinite(node[1])
    )
      return node[1];
    if (tag === "string" && node.length === 2 && typeof node[1] === "string") return node[1];

    if (tag === "body" && node.length === 5) {
      const [_, id, encoding, byteLength, sha256] = node;

      if (
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id < 0 ||
        (encoding !== "bytes" && encoding !== "utf16le") ||
        typeof byteLength !== "number" ||
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        typeof sha256 !== "string" ||
        !/^[0-9a-f]{64}$/u.test(sha256) ||
        referenced.has(id)
      )
        throw new TypeError("Development worker transport body reference is invalid or duplicated");

      const body = bodies.get(id);
      if (
        !body ||
        body.encoding !== encoding ||
        body.byteLength !== byteLength ||
        body.sha256 !== sha256
      )
        throw new TypeError("Development worker transport body reference crossed its sealed row");
      referenced.add(id);
      const bytes = await readBody(id);

      if (bytes instanceof Blob) {
        if (encoding !== "bytes" || bytes.size !== byteLength)
          throw new TypeError("Production build Blob crossed its sealed body");

        return bytes;
      }

      if (bytes.byteLength !== byteLength)
        throw new TypeError("Development worker transport body changed after it was sealed");

      if (encoding === "utf16le") {
        if (byteLength % 2 !== 0)
          throw new TypeError("Development worker UTF-16 body has an odd byte length");
        return Buffer.from(bytes).toString("utf16le");
      }

      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    if (tag === "array" && node.length === 2 && Array.isArray(node[1])) {
      const items: unknown[] = [];
      for (const item of node[1]) items.push(await visit(item));
      return items;
    }

    if (tag === "record" && node.length === 2 && Array.isArray(node[1])) {
      const entries: [string, unknown][] = [];
      const keys = new Set<string>();

      for (const entry of node[1]) {
        if (!Array.isArray(entry) || entry.length !== 2)
          throw new TypeError("Development worker transport record entry is invalid");
        const key = await visit(entry[0]);
        if (typeof key !== "string" || keys.has(key))
          throw new TypeError("Development worker transport record key is invalid or duplicated");
        keys.add(key);
        entries.push([key, await visit(entry[1])]);
      }

      return Object.fromEntries(entries);
    }

    throw new TypeError("Development worker transport metadata has an unsupported node");
  };
  const result = await visit(value);

  if (referenced.size !== bodies.size)
    throw new TypeError("Development worker transport body table contains unused rows");

  return result;
}

type DevelopmentTransportDirection = "parent" | "worker";
type DevelopmentTransportSend = (message: unknown) => void;
type DevelopmentTransportReceive = () => Promise<unknown | undefined>;

class MissingDevelopmentBodyHeader extends TypeError {
  constructor() {
    super("development IPC body header must be a record");
  }
}

function developmentTransportRowKey(
  direction: DevelopmentTransportDirection,
  frameId: number,
  kind: "body" | "metadata",
  bodyId?: number,
): string {
  return `${direction}-${frameId}-${kind}${bodyId === undefined ? "" : `-${bodyId}`}`;
}

function assertDevelopmentTransportControl(value: object, label: string): void {
  const size = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (size > DEVELOPMENT_IPC_CONTROL_LIMIT)
    throw new TypeError(`${label} exceeds the bounded development IPC control size`);
}

async function expectDevelopmentTransportAck(
  receive: DevelopmentTransportReceive,
  requestId: string,
  frameId: number,
  phase: string,
  bodyId: number,
  sequence: number,
): Promise<void> {
  const value = await receive();
  const fields = workerFrameFields(
    value,
    ["kind", "requestId", "frameId", "phase", "bodyId", "sequence"],
    [],
    "development IPC acknowledgment",
  );
  assertDevelopmentTransportControl(value as object, "Development IPC acknowledgment");

  if (
    fields.get("kind") !== "development-worker-wire-ack-v1" ||
    fields.get("requestId") !== requestId ||
    fields.get("frameId") !== frameId ||
    fields.get("phase") !== phase ||
    fields.get("bodyId") !== bodyId ||
    fields.get("sequence") !== sequence
  )
    throw new TypeError("Development worker IPC acknowledgment crossed its exact transfer phase");
}

function sendDevelopmentTransportAck(
  send: DevelopmentTransportSend,
  requestId: string,
  frameId: number,
  phase: string,
  bodyId: number,
  sequence: number,
): void {
  const acknowledgement = {
    kind: "development-worker-wire-ack-v1",
    requestId,
    frameId,
    phase,
    bodyId,
    sequence,
  };
  assertDevelopmentTransportControl(acknowledgement, "Development IPC acknowledgment");
  send(acknowledgement);
}

/** @internal Send one exact logical worker frame with sealed body references and bounded chunks. */
export async function writeDevelopmentWorkerIpcFrame(
  requestId: string,
  frameId: number,
  frame: unknown,
  send: DevelopmentTransportSend,
  receive: DevelopmentTransportReceive,
  spool?: DevelopmentWorkerSpool,
  direction: DevelopmentTransportDirection = "parent",
  bodyTable?: DevelopmentWorkerIpcBodyTable,
  productionBodies?: ReadonlyMap<Blob, string>,
): Promise<void> {
  if (productionBodies && (direction !== "worker" || frameId !== 0 || bodyTable || spool))
    throw new TypeError("Production build bodies require one owned worker response");

  const encoded = encodeDevelopmentTransportValue(frame, productionBodies);
  const references = new Map<number, DevelopmentTransportBodyLocation>();

  if (bodyTable)
    for (const body of encoded.bodies) {
      const reference = await findDevelopmentTransportBodyReference(body, bodyTable, spool);
      if (reference) references.set(body.id, reference);
    }

  const metadata = measureDevelopmentTransportMetadata(encoded.tree);
  const begin = {
    kind: "development-worker-wire-begin-v1",
    requestId,
    frameId,
    bodyCount: encoded.bodies.length,
    metadataByteLength: metadata.byteLength,
    metadataSha256: metadata.sha256,
  };
  assertDevelopmentTransportControl(begin, "Development IPC frame header");

  if (spool) {
    for (const body of encoded.bodies) {
      if (references.has(body.id)) continue;
      const row = await spool.createRow(
        developmentTransportRowKey(direction, frameId, "body", body.id),
      );
      const hasher = new Bun.CryptoHasher("sha256");
      let written = 0;

      for (const chunk of developmentTransportBodyChunks(body)) {
        written += chunk.byteLength;
        if (written > body.byteLength)
          throw new TypeError("Development IPC body changed beyond its declared length");
        hasher.update(chunk);
        await row.write(chunk);
      }

      if (written !== body.byteLength || hasher.digest("hex") !== body.sha256)
        throw new TypeError("Development IPC body changed before its parent-owned spool seal");
      await row.seal();
    }
  }

  send(begin);

  for (const body of encoded.bodies) {
    const reference = references.get(body.id);

    if (reference) {
      const bodyReference = {
        kind: "development-worker-wire-body-reference-v1",
        requestId,
        frameId,
        bodyId: body.id,
        sourceDirection: reference.direction,
        sourceFrameId: reference.frameId,
        sourceBodyId: reference.bodyId,
        encoding: body.encoding,
        byteLength: body.byteLength,
        sha256: body.sha256,
      };
      assertDevelopmentTransportControl(bodyReference, "Development IPC body reference");
      send(bodyReference);
      await expectDevelopmentTransportAck(
        receive,
        requestId,
        frameId,
        "body-reference",
        body.id,
        -1,
      );
      continue;
    }

    const bodyBegin = {
      kind: "development-worker-wire-body-begin-v1",
      requestId,
      frameId,
      bodyId: body.id,
      encoding: body.encoding,
      byteLength: body.byteLength,
      sha256: body.sha256,
    };
    assertDevelopmentTransportControl(bodyBegin, "Development IPC body header");
    send(bodyBegin);
    const hasher = new Bun.CryptoHasher("sha256");
    let written = 0;
    let sequence = 0;
    const chunks = spool
      ? spool.readChunks(developmentTransportRowKey(direction, frameId, "body", body.id))
      : body.source instanceof Blob
        ? productionBuildBlobChunks(body.source)
        : developmentTransportBodyChunks(body);

    for await (const bytes of chunks) {
      if (bytes.byteLength === 0 || bytes.byteLength > DEVELOPMENT_IPC_CHUNK_LIMIT)
        throw new TypeError("Development IPC body chunk is outside its bounded size");
      written += bytes.byteLength;
      if (written > body.byteLength)
        throw new TypeError("Development IPC body exceeds its declared length");
      hasher.update(bytes);
      const messageBytes = new Uint8Array(bytes);
      send({
        kind: "development-worker-wire-body-chunk-v1",
        requestId,
        frameId,
        bodyId: body.id,
        sequence,
        bytes: messageBytes,
      });
      await expectDevelopmentTransportAck(
        receive,
        requestId,
        frameId,
        "body-chunk",
        body.id,
        sequence,
      );
      sequence++;
    }

    const actualDigest = hasher.digest("hex");
    if (written !== body.byteLength || actualDigest !== body.sha256)
      throw new TypeError("Development IPC body changed while it was being sent");

    send({
      kind: "development-worker-wire-body-seal-v1",
      requestId,
      frameId,
      bodyId: body.id,
      byteLength: written,
      sha256: actualDigest,
    });
    await expectDevelopmentTransportAck(receive, requestId, frameId, "body-seal", body.id, -1);
  }

  let metadataSequence = 0;
  for (const bytes of developmentTransportJsonChunks(encoded.tree)) {
    if (bytes.byteLength === 0 || bytes.byteLength > DEVELOPMENT_IPC_CHUNK_LIMIT)
      throw new TypeError("Development IPC metadata chunk is outside its bounded size");
    const messageBytes = new Uint8Array(bytes);
    send({
      kind: "development-worker-wire-metadata-chunk-v1",
      requestId,
      frameId,
      sequence: metadataSequence,
      bytes: messageBytes,
    });
    await expectDevelopmentTransportAck(
      receive,
      requestId,
      frameId,
      "metadata-chunk",
      -1,
      metadataSequence,
    );
    metadataSequence++;
  }

  send({
    kind: "development-worker-wire-metadata-seal-v1",
    requestId,
    frameId,
    byteLength: metadata.byteLength,
    sha256: metadata.sha256,
  });
  await expectDevelopmentTransportAck(receive, requestId, frameId, "metadata-seal", -1, -1);
  send({ kind: "development-worker-wire-frame-end-v1", requestId, frameId });
  await expectDevelopmentTransportAck(receive, requestId, frameId, "frame-end", -1, -1);

  if (bodyTable)
    for (const body of encoded.bodies) {
      const reference = references.get(body.id);

      if (reference) {
        bodyTable.register({
          kind: "reference",
          direction,
          frameId,
          bodyId: body.id,
          encoding: body.encoding,
          byteLength: body.byteLength,
          sha256: body.sha256,
          sourceDirection: reference.direction,
          sourceFrameId: reference.frameId,
          sourceBodyId: reference.bodyId,
        });
      } else if (spool) {
        bodyTable.register({
          kind: "spool",
          direction,
          frameId,
          bodyId: body.id,
          encoding: body.encoding,
          byteLength: body.byteLength,
          sha256: body.sha256,
          spoolKey: developmentTransportRowKey(direction, frameId, "body", body.id),
        });
      } else {
        if (body.source instanceof Blob)
          throw new TypeError("Production build Blob escaped its one-shot response");

        bodyTable.register({
          kind: "source",
          direction,
          frameId,
          bodyId: body.id,
          encoding: body.encoding,
          byteLength: body.byteLength,
          sha256: body.sha256,
          source: body.source,
        });
      }
    }
}

const receivedProductionBuildBlobs = new WeakSet<Blob>();

class MissingDevelopmentBodyChunk extends TypeError {
  constructor(
    readonly requestId: string,
    readonly frameId: number,
    readonly bodyId: number,
    readonly sequence: number,
    readonly read: Promise<unknown | undefined>,
  ) {
    super("development IPC body chunk must be a record");
  }
}

class MissingDevelopmentMetadataSeal extends TypeError {
  constructor(
    readonly requestId: string,
    readonly frameId: number,
    readonly read: Promise<unknown | undefined>,
  ) {
    super("development IPC metadata seal must be a record");
  }
}

class IncompleteProductionWorkerResponse extends TypeError {
  constructor() {
    super("Production project worker disconnected before its response was complete");
  }
}

/** @internal Observe the identity of a pending development body chunk read. */
type DevelopmentWorkerBodyChunkPending = Readonly<{
  requestId: string;
  frameId: number;
  bodyId: number;
  sequence: number;
}>;

type DevelopmentWorkerBodyChunkObserver = (read: DevelopmentWorkerBodyChunkPending) => void;

type DevelopmentWorkerMetadataSealObserver = (
  read: Readonly<{
    requestId: string;
    frameId: number;
  }>,
) => void;

/** @internal Receive one bounded frame and seal its exact rows before resolving any references. */
export async function readDevelopmentWorkerIpcFrame(
  requestId: string,
  expectedFrameId: number,
  receiveNext: DevelopmentTransportReceive,
  send: DevelopmentTransportSend,
  spool: DevelopmentWorkerSpool | undefined,
  direction: DevelopmentTransportDirection,
  bodyTable?: DevelopmentWorkerIpcBodyTable,
  productionBuild = false,
  onBodyChunkPending?: DevelopmentWorkerBodyChunkObserver,
  onMetadataSealPending?: DevelopmentWorkerMetadataSealObserver,
): Promise<unknown | undefined> {
  if (productionBuild && (!spool || bodyTable || direction !== "worker" || expectedFrameId !== 0))
    throw new TypeError("Production build response requires its original parent-owned spool");

  const first = await receiveNext();
  if (first === undefined) return undefined;

  const receive = productionBuild
    ? async () => {
        const message = await receiveNext();
        if (message === undefined) throw new IncompleteProductionWorkerResponse();

        return message;
      }
    : receiveNext;

  const begin = workerFrameFields(
    first,
    ["kind", "requestId", "frameId", "bodyCount", "metadataByteLength", "metadataSha256"],
    [],
    "development IPC frame header",
  );
  assertDevelopmentTransportControl(first as object, "Development IPC frame header");
  const bodyCount = begin.get("bodyCount");
  const metadataByteLength = begin.get("metadataByteLength");
  const metadataSha256 = begin.get("metadataSha256");

  if (
    begin.get("kind") !== "development-worker-wire-begin-v1" ||
    begin.get("requestId") !== requestId ||
    begin.get("frameId") !== expectedFrameId ||
    typeof bodyCount !== "number" ||
    !Number.isSafeInteger(bodyCount) ||
    bodyCount < 0 ||
    typeof metadataByteLength !== "number" ||
    !Number.isSafeInteger(metadataByteLength) ||
    metadataByteLength < 0 ||
    typeof metadataSha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(metadataSha256)
  )
    throw new TypeError("Development IPC frame header has an invalid identity or size");

  const bodies = new Map<number, DevelopmentReceivedBody>();
  const memoryBodies = new Map<number, Uint8Array[]>();
  const bodyLengths = new Map<number, number>();
  const bodyLocations = new Map<number, DevelopmentTransportBodyLocation>();

  for (let expectedBodyId = 0; expectedBodyId < bodyCount; expectedBodyId++) {
    const bodyStart = await receive();

    if (bodyStart === undefined && expectedBodyId === 0) throw new MissingDevelopmentBodyHeader();

    if (isRecord(bodyStart) && bodyStart.kind === "development-worker-wire-body-reference-v1") {
      const referenceFields = workerFrameFields(
        bodyStart,
        [
          "kind",
          "requestId",
          "frameId",
          "bodyId",
          "sourceDirection",
          "sourceFrameId",
          "sourceBodyId",
          "encoding",
          "byteLength",
          "sha256",
        ],
        [],
        "development IPC body reference",
      );
      assertDevelopmentTransportControl(bodyStart, "Development IPC body reference");
      const sourceDirection = referenceFields.get("sourceDirection");
      const sourceFrameId = referenceFields.get("sourceFrameId");
      const sourceBodyId = referenceFields.get("sourceBodyId");
      const encoding = referenceFields.get("encoding");
      const byteLength = referenceFields.get("byteLength");
      const sha256 = referenceFields.get("sha256");
      const source =
        bodyTable &&
        (sourceDirection === "parent" || sourceDirection === "worker") &&
        typeof sourceFrameId === "number" &&
        Number.isSafeInteger(sourceFrameId) &&
        sourceFrameId >= 0 &&
        typeof sourceBodyId === "number" &&
        Number.isSafeInteger(sourceBodyId) &&
        sourceBodyId >= 0
          ? bodyTable.get(sourceDirection, sourceFrameId, sourceBodyId)
          : undefined;

      if (
        referenceFields.get("kind") !== "development-worker-wire-body-reference-v1" ||
        referenceFields.get("requestId") !== requestId ||
        referenceFields.get("frameId") !== expectedFrameId ||
        referenceFields.get("bodyId") !== expectedBodyId ||
        (sourceDirection !== "parent" && sourceDirection !== "worker") ||
        typeof sourceFrameId !== "number" ||
        !Number.isSafeInteger(sourceFrameId) ||
        sourceFrameId < 0 ||
        typeof sourceBodyId !== "number" ||
        !Number.isSafeInteger(sourceBodyId) ||
        sourceBodyId < 0 ||
        (sourceDirection === direction && sourceFrameId >= expectedFrameId) ||
        (encoding !== "bytes" && encoding !== "utf16le") ||
        typeof byteLength !== "number" ||
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        typeof sha256 !== "string" ||
        !/^[0-9a-f]{64}$/u.test(sha256) ||
        (encoding === "utf16le" && byteLength % 2 !== 0) ||
        !source ||
        source.encoding !== encoding ||
        source.byteLength !== byteLength ||
        source.sha256 !== sha256
      )
        throw new TypeError(
          "Development IPC body reference crossed its request or sealed source row",
        );

      const location: DevelopmentTransportBodyLocation = {
        kind: "reference",
        direction,
        frameId: expectedFrameId,
        bodyId: expectedBodyId,
        encoding,
        byteLength,
        sha256,
        sourceDirection,
        sourceFrameId,
        sourceBodyId,
      };
      bodies.set(expectedBodyId, {
        encoding,
        byteLength,
        sha256,
        reference: { direction: sourceDirection, frameId: sourceFrameId, bodyId: sourceBodyId },
      });
      bodyLocations.set(expectedBodyId, location);
      bodyLengths.set(expectedBodyId, byteLength);
      sendDevelopmentTransportAck(
        send,
        requestId,
        expectedFrameId,
        "body-reference",
        expectedBodyId,
        -1,
      );
      continue;
    }

    const fields = workerFrameFields(
      bodyStart,
      ["kind", "requestId", "frameId", "bodyId", "encoding", "byteLength", "sha256"],
      [],
      "development IPC body header",
    );
    assertDevelopmentTransportControl(bodyStart as object, "Development IPC body header");
    const encoding = fields.get("encoding");
    const byteLength = fields.get("byteLength");
    const sha256 = fields.get("sha256");

    if (
      fields.get("kind") !== "development-worker-wire-body-begin-v1" ||
      fields.get("requestId") !== requestId ||
      fields.get("frameId") !== expectedFrameId ||
      fields.get("bodyId") !== expectedBodyId ||
      (encoding !== "bytes" && encoding !== "utf16le") ||
      typeof byteLength !== "number" ||
      !Number.isSafeInteger(byteLength) ||
      byteLength < 0 ||
      typeof sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(sha256) ||
      (encoding === "utf16le" && byteLength % 2 !== 0)
    )
      throw new TypeError(
        "Development IPC body header crossed its frame or declared invalid bytes",
      );

    const spoolKey = developmentTransportRowKey(direction, expectedFrameId, "body", expectedBodyId);
    const row = spool ? await spool.createRow(spoolKey) : undefined;
    const chunks: Uint8Array[] = [];
    const hasher = new Bun.CryptoHasher("sha256");
    let read = 0;
    let sequence = 0;

    while (read < byteLength) {
      const chunkRead = receive();
      if (
        onBodyChunkPending &&
        direction === "worker" &&
        !productionBuild &&
        Bun.peek.status(chunkRead) === "pending"
      )
        onBodyChunkPending(
          Object.freeze({ requestId, frameId: expectedFrameId, bodyId: expectedBodyId, sequence }),
        );
      const chunkValue = await chunkRead;
      if (chunkValue === undefined)
        throw new MissingDevelopmentBodyChunk(
          requestId,
          expectedFrameId,
          expectedBodyId,
          sequence,
          chunkRead,
        );
      const chunkFields = workerFrameFields(
        chunkValue,
        ["kind", "requestId", "frameId", "bodyId", "sequence", "bytes"],
        [],
        "development IPC body chunk",
      );
      const bytes = chunkFields.get("bytes");
      if (
        chunkFields.get("kind") !== "development-worker-wire-body-chunk-v1" ||
        chunkFields.get("requestId") !== requestId ||
        chunkFields.get("frameId") !== expectedFrameId ||
        chunkFields.get("bodyId") !== expectedBodyId ||
        chunkFields.get("sequence") !== sequence ||
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength === 0 ||
        bytes.byteLength > DEVELOPMENT_IPC_CHUNK_LIMIT
      )
        throw new TypeError(
          "Development IPC body chunk crossed its sealed row or exceeded its bound",
        );

      read += bytes.byteLength;
      if (read > byteLength)
        throw new TypeError("Development IPC body chunk exceeded its declared length");
      hasher.update(bytes);
      if (row) await row.write(bytes);
      else chunks.push(new Uint8Array(bytes));
      sendDevelopmentTransportAck(
        send,
        requestId,
        expectedFrameId,
        "body-chunk",
        expectedBodyId,
        sequence,
      );
      sequence++;
    }

    const actualDigest = hasher.digest("hex");
    const sealValue = await receive();
    const seal = workerFrameFields(
      sealValue,
      ["kind", "requestId", "frameId", "bodyId", "byteLength", "sha256"],
      [],
      "development IPC body seal",
    );
    assertDevelopmentTransportControl(sealValue as object, "Development IPC body seal");

    if (
      seal.get("kind") !== "development-worker-wire-body-seal-v1" ||
      seal.get("requestId") !== requestId ||
      seal.get("frameId") !== expectedFrameId ||
      seal.get("bodyId") !== expectedBodyId ||
      seal.get("byteLength") !== byteLength ||
      seal.get("sha256") !== sha256 ||
      actualDigest !== sha256
    )
      throw new TypeError("Development IPC body failed its exact length or digest seal");

    if (row) await row.seal();
    bodies.set(expectedBodyId, { encoding, byteLength, sha256 });
    bodyLengths.set(expectedBodyId, byteLength);
    if (!row) memoryBodies.set(expectedBodyId, chunks);
    else
      bodyLocations.set(expectedBodyId, {
        kind: "spool",
        direction,
        frameId: expectedFrameId,
        bodyId: expectedBodyId,
        encoding,
        byteLength,
        sha256,
        spoolKey,
      });
    sendDevelopmentTransportAck(send, requestId, expectedFrameId, "body-seal", expectedBodyId, -1);
  }

  const metadataKey = developmentTransportRowKey(direction, expectedFrameId, "metadata");
  const metadataRow = spool ? await spool.createRow(metadataKey) : undefined;
  const metadataChunks: Uint8Array[] = [];
  const metadataHasher = new Bun.CryptoHasher("sha256");
  let metadataRead = 0;
  let metadataSequence = 0;

  while (metadataRead < metadataByteLength) {
    const chunkValue = await receive();
    const fields = workerFrameFields(
      chunkValue,
      ["kind", "requestId", "frameId", "sequence", "bytes"],
      [],
      "development IPC metadata chunk",
    );
    const bytes = fields.get("bytes");
    if (
      fields.get("kind") !== "development-worker-wire-metadata-chunk-v1" ||
      fields.get("requestId") !== requestId ||
      fields.get("frameId") !== expectedFrameId ||
      fields.get("sequence") !== metadataSequence ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength === 0 ||
      bytes.byteLength > DEVELOPMENT_IPC_CHUNK_LIMIT
    )
      throw new TypeError("Development IPC metadata chunk crossed its frame or exceeded its bound");

    metadataRead += bytes.byteLength;
    if (metadataRead > metadataByteLength)
      throw new TypeError("Development IPC metadata exceeded its declared length");
    metadataHasher.update(bytes);
    if (metadataRow) await metadataRow.write(bytes);
    else metadataChunks.push(new Uint8Array(bytes));
    sendDevelopmentTransportAck(
      send,
      requestId,
      expectedFrameId,
      "metadata-chunk",
      -1,
      metadataSequence,
    );
    metadataSequence++;
  }

  const metadataActualDigest = metadataHasher.digest("hex");
  const metadataSealRead = receive();
  if (
    onMetadataSealPending &&
    direction === "worker" &&
    !productionBuild &&
    Bun.peek.status(metadataSealRead) === "pending"
  )
    onMetadataSealPending(Object.freeze({ requestId, frameId: expectedFrameId }));
  const metadataSealValue = await metadataSealRead;
  if (metadataSealValue === undefined)
    throw new MissingDevelopmentMetadataSeal(requestId, expectedFrameId, metadataSealRead);
  const metadataSeal = workerFrameFields(
    metadataSealValue,
    ["kind", "requestId", "frameId", "byteLength", "sha256"],
    [],
    "development IPC metadata seal",
  );
  assertDevelopmentTransportControl(metadataSealValue as object, "Development IPC metadata seal");

  if (
    metadataSeal.get("kind") !== "development-worker-wire-metadata-seal-v1" ||
    metadataSeal.get("requestId") !== requestId ||
    metadataSeal.get("frameId") !== expectedFrameId ||
    metadataSeal.get("byteLength") !== metadataByteLength ||
    metadataSeal.get("sha256") !== metadataSha256 ||
    metadataActualDigest !== metadataSha256
  )
    throw new TypeError("Development IPC metadata failed its exact length or digest seal");

  if (metadataRow) await metadataRow.seal();
  sendDevelopmentTransportAck(send, requestId, expectedFrameId, "metadata-seal", -1, -1);

  const endValue = await receive();
  const end = workerFrameFields(
    endValue,
    ["kind", "requestId", "frameId"],
    [],
    "development IPC frame end",
  );
  assertDevelopmentTransportControl(endValue as object, "Development IPC frame end");

  if (
    end.get("kind") !== "development-worker-wire-frame-end-v1" ||
    end.get("requestId") !== requestId ||
    end.get("frameId") !== expectedFrameId
  )
    throw new TypeError("Development IPC frame end crossed its exact transfer");

  sendDevelopmentTransportAck(send, requestId, expectedFrameId, "frame-end", -1, -1);
  const metadataBytes = metadataRow
    ? await spool!.read(metadataKey)
    : Buffer.concat(metadataChunks.map((chunk) => Buffer.from(chunk)));
  const bodyLocationTable = bodyTable ?? createDevelopmentWorkerIpcBodyTable();
  let tree: unknown;

  try {
    tree = JSON.parse(metadataBytes.toString("utf8"));
  } catch (cause) {
    throw new TypeError("Development IPC transport metadata is invalid JSON", { cause });
  }

  const resolvedBodies = new Map<number, Uint8Array>();
  const productionBlobs = productionBuild ? new Set<Blob>() : undefined;
  const result = await decodeDevelopmentTransportValue(tree, bodies, async (id) => {
    const received = bodies.get(id);
    if (!received) throw new TypeError("Development IPC transport body is missing");

    const location = bodyLocations.get(id);
    if (location) {
      const bytes = await readDevelopmentTransportBodyLocation(location, bodyLocationTable, spool);

      if (productionBlobs && received.encoding === "bytes") {
        const blob = new Blob([new Uint8Array(bytes).buffer]);

        productionBlobs.add(blob);
        return blob;
      }

      if (bodyTable) resolvedBodies.set(id, bytes);
      return bytes;
    }

    const chunks = memoryBodies.get(id);
    const expected = bodyLengths.get(id);
    if (!chunks || expected === undefined)
      throw new TypeError("Development IPC transport body is missing");
    const bytes = Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk)),
      expected,
    );

    if (
      bytes.byteLength !== received.byteLength ||
      new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== received.sha256
    )
      throw new TypeError("Development IPC in-memory body changed after its seal");
    resolvedBodies.set(id, bytes);
    return bytes;
  });

  if (productionBlobs?.size) {
    const value = isRecord(result) && result.ok === true ? result.value : undefined;
    const build = isRecord(value) && isRecord(value.build) ? value.build : undefined;

    for (const key of ["files", "publicFiles", "serverFiles", "staticFiles"] as const) {
      const entries = build?.[key];
      if (!Array.isArray(entries)) continue;

      for (const entry of entries) {
        if (
          Array.isArray(entry) &&
          entry.length === 3 &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "string" &&
          productionBlobs.delete(entry[2])
        )
          receivedProductionBuildBlobs.add(entry[2]);
      }
    }

    if (productionBlobs.size)
      throw new TypeError("Production build binary body is outside its asset inventory");
  }

  if (bodyTable) {
    for (const [bodyId, body] of bodies) {
      const location = bodyLocations.get(bodyId);

      if (location) {
        bodyTable.register(location);
        continue;
      }

      const source = resolvedBodies.get(bodyId);
      if (!source) throw new TypeError("Development IPC body table lost a sealed receive row");
      bodyTable.register({
        kind: "source",
        direction,
        frameId: expectedFrameId,
        bodyId,
        encoding: body.encoding,
        byteLength: body.byteLength,
        sha256: body.sha256,
        source,
      });
    }
  }

  return result;
}

type EncodedBlobEntry = readonly [string, string, string | Uint8Array];

interface EncodedDevelopmentPluginFileV1 {
  readonly filename: string;
  readonly digest: string;
  /** Legacy base64 string on the JSON lane; exact bytes on the development IPC lane. */
  readonly bytesBase64: string | Uint8Array;
}

type EncodeConfigurationSource<T> = T extends { readonly source: infer Source }
  ? Omit<T, "source"> & {
      readonly source: Omit<Source, "bytesBase64"> & { readonly bytesBase64: string | Uint8Array };
    }
  : T;
type EncodedProjectConfigurationSourceEvidenceV1 =
  EncodeConfigurationSource<ProjectConfigurationSourceEvidenceV1>;

interface EncodedDevelopmentBuildSourceCaptureV2 {
  readonly version: 2;
  readonly configuration: EncodedProjectConfigurationSourceEvidenceV1;
  readonly pluginCaptureDigest: string;
  readonly pluginCaptureUses: readonly PluginCaptureUseV1[];
  readonly pluginFiles: readonly EncodedDevelopmentPluginFileV1[];
  readonly originalInputWitness: DevelopmentOriginalInputWitnessV1;
}

type ProjectWorkerProfile = "default" | "development";

interface SelectedProjectWorker {
  readonly filename: string;
  readonly url: string;
  readonly profile: ProjectWorkerProfile;
}

type EncodedBuild<Build> = Build extends PreparedBuild
  ? Omit<Build, "files" | "publicFiles" | "serverFiles" | "staticFiles"> & {
      readonly files: readonly EncodedBlobEntry[];
    } & (Build extends { readonly publicFiles: ReadonlyMap<string, Blob> }
        ? { readonly publicFiles: readonly EncodedBlobEntry[] }
        : { readonly publicFiles?: never }) &
      (Build extends { readonly serverFiles: ReadonlyMap<string, Blob> }
        ? { readonly serverFiles: readonly EncodedBlobEntry[] }
        : { readonly serverFiles?: never }) &
      (Build extends { readonly staticFiles: ReadonlyMap<string, Blob> }
        ? { readonly staticFiles: readonly EncodedBlobEntry[] }
        : { readonly staticFiles?: never })
  : never;

/** The prepared-build variants with only their Blob maps encoded for the worker wire. */
export type EncodedPreparedBuild = EncodedBuild<PreparedBuild>;

type DevelopmentUpdateReason =
  | "unknown-types"
  | "project-policy"
  | "incomplete-evidence"
  | "unsafe-evaluation"
  | "definitions-unavailable";

/** Exact emitted module closure copied between the configured worker and its caller.
 * This inert association identifies bytes from one build; it grants no route, reload, or
 * publication authority by itself.
 */
export interface DevelopmentDefinitionsAssociationV1 {
  /** Schema version for the private worker association. */
  readonly version: 1;
  /** Canonical managed asset key of the project definitions entry module. */
  readonly entry: string;
  /** Every reachable emitted module with its exact bytes and media type. */
  readonly outputs: readonly {
    /** Canonical managed asset key from this candidate build. */
    readonly key: string;
    /** Bare lowercase SHA-256 digest of the exact Blob bytes. */
    readonly sha256: string;
    /** Exact content type recorded for the candidate's managed asset. */
    readonly mediaType: string;
  }[];
  /** Resolved literal imports; cycles are allowed, unresolved edges are not. */
  readonly imports: readonly {
    /** Managed output that contains the import. */
    readonly from: string;
    /** Exact emitted module specifier retained for edge identity. */
    readonly specifier: string;
    /** Whether the emitted edge is loaded statically or dynamically. */
    readonly kind: "static" | "dynamic";
    /** Managed output selected by the candidate's emitted import graph. */
    readonly to: string;
  }[];
  /** Domain-separated digest of entry and canonically ordered outputs and imports. */
  readonly graphDigest: string;
}

type LocalDevelopmentUpdateCapture = NonNullable<ReturnType<typeof developmentUpdateCapture>>;
type WorkerDevelopmentUpdateCapture = Omit<
  LocalDevelopmentUpdateCapture,
  "factoryCohort" | "definitionsAssociation"
> & {
  readonly definitionsAssociation?: DevelopmentDefinitionsAssociationV1;
};
type CheckedStaticProjectPolicy = Extract<
  StaticProjectPolicyEvidence,
  { readonly kind: "checked" }
>;

interface WorkerDevelopmentUpdateProvenance {
  readonly requestId: string;
  readonly capture: WorkerDevelopmentUpdateCapture;
  readonly buildProvenance: NonNullable<ReturnType<typeof developmentUpdateProvenance>>;
}

const workerDevelopmentUpdates = new WeakMap<object, WorkerDevelopmentUpdateProvenance>();

interface WorkerDevelopmentSourceCapture {
  readonly requestId: string;
  readonly capture: DevelopmentBuildSourceCaptureV2;
  readonly buildProvenance: NonNullable<ReturnType<typeof developmentUpdateProvenance>>;
}

const workerDevelopmentSourceCaptures = new WeakMap<object, WorkerDevelopmentSourceCapture>();

export interface EncodedWorkerBuildResult {
  readonly kind: "hesperia-project-build-v1";
  readonly requestId: string;
  readonly build: EncodedPreparedBuild;
  readonly developmentUpdate?: WorkerDevelopmentUpdateCapture;
  readonly developmentSourceCapture?: EncodedDevelopmentBuildSourceCaptureV2;
}

/** Stage 1 data-only projection; original producer authority stays in Tooling's private build record. */
export interface ManagedBrowserPreparationV1 {
  readonly version: 1;
  readonly requestId: string;
  readonly assetAttemptId: string;
  readonly startupAsset: string;
  readonly runtimeEntry: {
    readonly artifactPath: string;
    readonly mediaType: string;
    readonly sha256: string;
    readonly source: { readonly filename: string; readonly digest: string };
  };
}

/** Closed wire wrapper for the complete inert observation issued by the worker Compiler. */
export interface EncodedManagedDevelopmentOutputObservationV1 {
  readonly kind: "managed-worker-development-output-sidecar-v1";
  readonly version: 1;
  readonly sha256: string;
  readonly observation: ManagedDevelopmentOutputObservation;
}

/** Main-only Host objects remain in this owner; only finalizationData crosses worker stdin. */
export interface ManagedBrowserHostArtifactsBundleV1 {
  readonly host: object;
  readonly artifacts: object;
}

export interface DevelopmentBrowserPreparedInputV1 {
  readonly requestId: string;
  /** Data-only Stage 1 frame, authenticated by the Worker reader and bound to the original build by the child Project finalizer. */
  readonly preparation: ManagedBrowserPreparationV1;
  readonly build: DevelopmentBuild;
  readonly attempt: MainIssuedDevelopmentSsrSelectionV1["attempt"];
  readonly signal?: AbortSignal;
}

export interface DevelopmentBrowserPreparedOutputV1 {
  readonly hostArtifactsBundle: ManagedBrowserHostArtifactsBundleV1;
  /** Opaque data-only frame payload; the actual worker issuer must validate every relation. */
  readonly finalizationData: Readonly<Record<string, unknown>>;
}

export interface EncodedDevelopmentBrowserPayloadV1 {
  readonly kind: "development-browser-finalization-payload-v1";
  readonly version: 1;
  readonly sha256: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface DevelopmentBrowserFinalizeFrameV1 {
  readonly kind: "browser-finalize";
  readonly requestId: string;
  readonly assetAttemptId: string;
  readonly preparedFrameDigest: string;
  readonly payload: EncodedDevelopmentBrowserPayloadV1;
}

export interface DevelopmentBrowserPreparedFrameV1 {
  readonly kind: "browser-prepared";
  readonly requestId: string;
  readonly preparation: ManagedBrowserPreparationV1;
  readonly result: EncodedWorkerBuildResult;
}

export interface DevelopmentBrowserFinalizedFrameV1 {
  readonly kind: "browser-finalized";
  readonly requestId: string;
  readonly assetAttemptId: string;
  readonly preparedFrameDigest: string;
  readonly legacyResult: IssueCompiledUpdateFactsResult;
  readonly managedOutputObservation?: EncodedManagedDevelopmentOutputObservationV1;
}

/** Worker-finalized bytes and Host bundle, before any main-process finalized receipt exists. */
export interface DevelopmentBrowserWorkerFinalizedResultV1 {
  readonly kind: "browser-worker-finalized";
  readonly requestId: string;
  readonly attempt: MainIssuedDevelopmentSsrSelectionV1["attempt"];
  readonly preparedFrameDigest: string;
  readonly finalizationFrameDigest: string;
  readonly build: DevelopmentBuild;
  readonly preparation: ManagedBrowserPreparationV1;
  readonly hostArtifactsBundle: ManagedBrowserHostArtifactsBundleV1;
  readonly legacyResult: IssueCompiledUpdateFactsResult;
  readonly managedOutputObservation?: ManagedDevelopmentOutputObservation;
}

/** Exact first prepared frame and first late finalization frame retained behind the private result reader. */
export interface DevelopmentBrowserWorkerFinalizationV1 {
  readonly result: DevelopmentBrowserWorkerFinalizedResultV1;
  readonly preparedFrame: DevelopmentBrowserPreparedFrameV1;
  readonly finalizationFrame: DevelopmentBrowserFinalizeFrameV1;
  readonly budget: {
    readonly signal: AbortSignal;
    close(): void;
  };
}

interface DevelopmentBrowserWorkerPreparationState {
  readonly input: DevelopmentBrowserPreparedInputV1;
  readonly preparedFrame: DevelopmentBrowserPreparedFrameV1;
  readonly preparedFrameDigest: string;
  readonly browserLease: object;
  readonly buildProvenance: NonNullable<ReturnType<typeof developmentUpdateProvenance>>;
  readonly sourceCapture: NonNullable<ReturnType<typeof developmentWorkerSourceCapture>>;
  readonly update: ReturnType<typeof developmentWorkerUpdateCapture>;
  readonly transportSignal: AbortSignal;
  deadlineSignal?: AbortSignal;
  hostArtifactsBundle?: ManagedBrowserHostArtifactsBundleV1;
  finalization?: DevelopmentBrowserWorkerFinalizationV1;
  sealed: boolean;
  revoked: boolean;
}

const metadataKeys = [
  "sources",
  "diagnostics",
  "styles",
  "styleRevision",
  "developmentDependencies",
  "watch",
] as const;

type BuildMetadata = Pick<PreparedBuild, (typeof metadataKeys)[number]>;

const buildKeys = [
  "files",
  "hosting",
  "publicFiles",
  "serverFiles",
  "staticFiles",
  "buildKind",
  "control",
  ...metadataKeys,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDevelopmentBuild(build: PreparedBuild): build is DevelopmentBuild {
  return (
    build.hosting.mode === "development" &&
    build.buildKind === undefined &&
    build.control === undefined
  );
}

function projectWorkerProfile(filename: string): ProjectWorkerProfile {
  const path = filename.replaceAll("\\", "/").toLowerCase();

  if (path.endsWith("/dist/development/project-worker.js")) return "development";
  if (path.endsWith("/dist/project-worker.js")) return "default";

  throw new TypeError("The private project worker import selected an unsupported package target");
}

async function selectProjectWorker(request: {
  readonly kind:
    | "check"
    | "check-command"
    | "check-lint-selection"
    | "editor"
    | "build"
    | "development";
  readonly development?: boolean;
}): Promise<SelectedProjectWorker> {
  const resolvedUrl = import.meta.resolve("#hesperia-project-worker");
  const resolved = new URL(resolvedUrl);

  if (resolved.protocol !== "file:")
    throw new TypeError("The private project worker must resolve to a package-owned file URL");

  const filename = await realpath(fileURLToPath(resolved));
  const profile = projectWorkerProfile(filename);

  // A one-shot build selects its output mode after the worker's startup profile is fixed.
  if (request.kind === "build" && typeof request.development !== "boolean")
    throw new TypeError("A project worker build requires a boolean development flag");

  if (request.kind === "development" && profile !== "development")
    throw new TypeError(
      "The private project worker profile does not match the development request",
    );

  const packageRoot =
    profile === "development"
      ? resolve(dirname(filename), "..", "..")
      : resolve(dirname(filename), "..");
  const manifest = JSON.parse(
    await readFile(resolve(packageRoot, "package.json"), "utf8"),
  ) as unknown;

  if (!isRecord(manifest) || manifest.name !== "@hesperia/tooling" || !isRecord(manifest.imports))
    throw new TypeError("The selected project worker has no matching Tooling package manifest");

  const selected = manifest.imports["#hesperia-project-worker"];

  if (
    !isRecord(selected) ||
    JSON.stringify(Object.keys(selected)) !== JSON.stringify(["types", "development", "default"]) ||
    selected.types !== "./dist/project-worker.d.ts" ||
    selected.development !== "./dist/development/project-worker.js" ||
    selected.default !== "./dist/project-worker.js"
  )
    throw new TypeError(
      "The Tooling worker import map does not match its selected private targets",
    );

  const target = profile === "development" ? selected.development : selected.default;

  if (typeof target !== "string")
    throw new TypeError("The selected Tooling worker import target is not a string");

  const targetPath = await realpath(resolve(packageRoot, target));

  if (targetPath !== filename)
    throw new TypeError(
      "The private project worker URL does not match its package import-map target",
    );

  return Object.freeze({
    filename,
    url: pathToFileURL(filename).href,
    profile,
  });
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  label: string,
): void {
  const keys = Reflect.ownKeys(value);

  if (
    keys.some((key) => typeof key !== "string" || !allowed.includes(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  )
    throw new TypeError(`${label} has unsupported or missing fields`);
}

type ManagedOutputSchema =
  | {
      readonly kind:
        | "string"
        | "string-or-null"
        | "boolean"
        | "integer"
        | "bytes"
        | "json"
        | "json-record";
    }
  | { readonly kind: "literal"; readonly value: string | number | boolean | null }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "union"; readonly variants: readonly ManagedOutputSchema[] }
  | { readonly kind: "array"; readonly item: ManagedOutputSchema }
  | {
      readonly kind: "record";
      readonly required: Readonly<Record<string, ManagedOutputSchema>>;
      readonly optional?: Readonly<Record<string, ManagedOutputSchema>>;
    };

const managedString: ManagedOutputSchema = { kind: "string" };
const managedNullableString: ManagedOutputSchema = { kind: "string-or-null" };
const managedBoolean: ManagedOutputSchema = { kind: "boolean" };
const managedInteger: ManagedOutputSchema = { kind: "integer" };
const managedBytes: ManagedOutputSchema = { kind: "bytes" };
const managedJsonRecord: ManagedOutputSchema = { kind: "json-record" };
const managedStringArray: ManagedOutputSchema = { kind: "array", item: managedString };
const managedJsonPath: ManagedOutputSchema = {
  kind: "array",
  item: { kind: "union", variants: [managedString, managedInteger] },
};
const managedSpan: ManagedOutputSchema = {
  kind: "record",
  required: { start: managedInteger, end: managedInteger },
};
const managedProducerKind: ManagedOutputSchema = {
  kind: "enum",
  values: [
    "compiler-emission",
    "compatible-definitions",
    "route-table",
    "route-guard",
    "style-plan",
    "style-bundle",
    "native-css",
    "plugin-css",
    "startup",
    "runtime-entry",
  ],
};
const managedResolutionPath: ManagedOutputSchema = {
  kind: "record",
  required: { requested: managedString, canonical: managedString },
};
const managedResolutionTerminal: ManagedOutputSchema = {
  kind: "union",
  variants: [
    {
      kind: "record",
      required: {
        kind: { kind: "literal", value: "manifest" },
        path: managedResolutionPath,
        digest: managedString,
      },
    },
    {
      kind: "record",
      required: {
        kind: { kind: "literal", value: "unavailable-manifest" },
        path: managedResolutionPath,
      },
    },
    {
      kind: "record",
      required: {
        kind: { kind: "enum", values: ["node_modules", "filesystem-root"] },
        path: managedResolutionPath,
      },
    },
  ],
};
const managedPackageImportSelection: ManagedOutputSchema = {
  kind: "union",
  variants: [
    { kind: "record", required: { kind: { kind: "literal", value: "none" } } },
    {
      kind: "record",
      required: {
        kind: { kind: "literal", value: "key" },
        key: managedString,
        conditionPath: managedStringArray,
      },
    },
    {
      kind: "record",
      required: {
        kind: { kind: "literal", value: "target" },
        key: managedString,
        conditionPath: managedStringArray,
        targetPath: {
          kind: "union",
          variants: [managedResolutionPath, { kind: "literal", value: null }],
        },
      },
    },
  ],
};
const managedPackageImportScope: ManagedOutputSchema = {
  kind: "union",
  variants: [
    {
      kind: "record",
      required: {
        issuer: managedResolutionPath,
        kind: { kind: "literal", value: "not-walked" },
        reason: {
          kind: "enum",
          values: [
            "invalid-specifier",
            "generated-entry-collision",
            "compiler-entry-collision",
            "uncaptured-issuer",
            "explicit-override",
          ],
        },
      },
    },
    {
      kind: "record",
      required: {
        issuer: managedResolutionPath,
        kind: { kind: "literal", value: "walked" },
        absent: { kind: "array", item: managedResolutionPath },
        terminal: managedResolutionTerminal,
        selection: managedPackageImportSelection,
      },
    },
  ],
};
const managedResolutionProvenance: ManagedOutputSchema = {
  kind: "union",
  variants: [
    {
      kind: "record",
      required: {
        conditions: managedStringArray,
        conditionPath: managedStringArray,
        packageManifest: managedString,
        packageSubpath: managedString,
      },
      optional: { packageName: managedString },
    },
    {
      kind: "record",
      required: {
        conditions: managedStringArray,
        conditionPath: managedStringArray,
        packageManifest: managedString,
        packageImport: managedString,
      },
      optional: { packageName: managedString },
    },
    {
      kind: "record",
      required: { conditions: managedStringArray, conditionPath: managedStringArray },
    },
  ],
};
const managedResolutionEdge: ManagedOutputSchema = {
  kind: "union",
  variants: [
    {
      kind: "record",
      required: {
        from: managedString,
        specifier: managedString,
        outcome: { kind: "literal", value: "resolved" },
        resolvedFilename: managedString,
        resolvedDigest: managedString,
        conditionPath: managedStringArray,
        provenance: managedResolutionProvenance,
      },
      optional: { packageImportScope: managedPackageImportScope },
    },
    {
      kind: "record",
      required: {
        from: managedString,
        specifier: managedString,
        outcome: { kind: "literal", value: "failed" },
        failureCode: {
          kind: "enum",
          values: [
            "HOST_IMPORT",
            "PACKAGE_IMPORT_UNSUPPORTED",
            "MODULE_NOT_FOUND",
            "PACKAGE_NOT_FOUND",
            "INVALID_PACKAGE",
            "INVALID_PACKAGE_TARGET",
            "EXPORTS_NO_MATCH",
            "EXPORTS_BLOCKED",
            "IMPORTS_NO_MATCH",
            "IMPORTS_BLOCKED",
          ],
        },
      },
      optional: { packageImportScope: managedPackageImportScope },
    },
  ],
};
const managedRuntimeSourceIdentity: ManagedOutputSchema = {
  kind: "record",
  required: {
    filename: managedString,
    digest: managedString,
    incomingEdges: { kind: "array", item: managedResolutionEdge },
  },
};
const managedRuntimeSelection: ManagedOutputSchema = {
  kind: "record",
  required: {
    issuerFilename: managedString,
    issuerDigest: managedString,
    requestSpecifier: { kind: "literal", value: "hesperia/runtime" },
    resolvedFilename: managedString,
    resolvedDigest: managedString,
    packageName: { kind: "literal", value: "hesperia" },
    packageSubpath: { kind: "literal", value: "./runtime" },
    packageManifest: managedString,
    packageManifestDigest: managedString,
    effectiveConditions: managedStringArray,
    conditionPath: managedStringArray,
  },
};
const managedBootstrapSelection: ManagedOutputSchema = {
  kind: "record",
  required: {
    issuerFilename: managedString,
    issuerDigest: managedString,
    requestSpecifier: { kind: "enum", values: ["./application.js", "./application.ts"] },
    resolvedFilename: managedString,
    resolvedDigest: managedString,
    exportName: { kind: "literal", value: "bootstrapDevelopmentApplication" },
  },
};
const managedRuntimeClosure: ManagedOutputSchema = {
  kind: "record",
  required: {
    entry: {
      kind: "record",
      required: { artifactPath: managedString, moduleUrl: managedString },
    },
    modules: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          artifactPath: managedString,
          moduleUrl: managedString,
          byteDigest: managedString,
          sources: { kind: "array", item: managedRuntimeSourceIdentity },
        },
      },
    },
    imports: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          importerArtifactPath: managedString,
          importerUrl: managedString,
          kind: { kind: "enum", values: ["static", "re-export", "dynamic"] },
          span: managedSpan,
          targetUrls: managedStringArray,
        },
        optional: { specifier: managedString },
      },
    },
    managedLoader: {
      kind: "record",
      required: {
        importerArtifactPath: managedString,
        importerUrl: managedString,
        span: managedSpan,
        source: {
          kind: "record",
          required: { filename: managedString, sourceDigest: managedString, span: managedSpan },
        },
      },
    },
    packageSelection: managedRuntimeSelection,
    bootstrapPackageSelection: managedBootstrapSelection,
    closureHash: managedString,
  },
};
const managedPreloadedRuntimeImports: ManagedOutputSchema = {
  kind: "array",
  item: {
    kind: "record",
    required: {
      importerArtifactPath: managedString,
      importerUrl: managedString,
      kind: { kind: "enum", values: ["static", "re-export", "dynamic"] },
      specifier: managedString,
      span: managedSpan,
      targetUrl: managedString,
      target: {
        kind: "record",
        required: {
          artifactPath: managedString,
          byteDigest: managedString,
          sources: { kind: "array", item: managedRuntimeSourceIdentity },
        },
      },
    },
  },
};
const managedReferenceSite: ManagedOutputSchema = {
  kind: "record",
  required: {
    declarationKey: managedString,
    role: managedString,
    resourceOriginKey: managedString,
    sourceCoordinateUnit: { kind: "enum", values: ["byte", "utf16"] },
    span: managedSpan,
    decodedValue: managedString,
    producerKind: managedProducerKind,
    producerFilename: managedString,
    producerSpan: managedSpan,
    syntaxKind: {
      kind: "enum",
      values: ["js-string-literal", "js-import-specifier", "json-string", "css-url"],
    },
  },
  optional: {
    importSpan: managedSpan,
    jsonPath: managedJsonPath,
  },
};
const managedSourceMap: ManagedOutputSchema = {
  kind: "record",
  required: {
    resourceOriginKey: managedString,
    artifactPath: managedString,
    url: managedString,
    bytes: managedBytes,
    fields: managedJsonRecord,
    sourceBindings: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          index: managedInteger,
          sourceOriginKey: managedString,
          sourceKind: {
            kind: "enum",
            values: ["authored-source", "normalized-source", "emitted-code", "producer-source"],
          },
          producerKind: managedProducerKind,
          filename: managedString,
          sourcePath: managedString,
        },
        optional: { sourceText: managedNullableString },
      },
    },
    fieldReferences: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          jsonPath: managedJsonPath,
          tokenSpan: managedSpan,
          decodedValue: managedString,
          fieldKind: { kind: "enum", values: ["file", "source"] },
          resourceOriginKey: managedString,
        },
        optional: { index: managedInteger },
      },
    },
  },
  optional: {
    rawReferenceSites: { kind: "array", item: managedReferenceSite },
    servedReferenceSites: { kind: "array", item: managedReferenceSite },
  },
};
const managedOutputObservationSchema: ManagedOutputSchema = {
  kind: "record",
  required: {
    kind: { kind: "literal", value: "managed-worker-development-output" },
    version: { kind: "literal", value: 1 },
    assetAttemptId: managedString,
    complete: managedBoolean,
    unprovedReasons: managedStringArray,
    generatedProgram: {
      kind: "record",
      required: { filename: managedString, source: managedString },
    },
    physicalRuntimeProgram: {
      kind: "record",
      required: { filename: managedString, source: managedString },
    },
    sourceRows: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          producerKind: managedProducerKind,
          filename: managedString,
          source: managedString,
          siteSource: managedString,
          sourceCoordinateUnit: { kind: "literal", value: "utf16" },
          sites: {
            kind: "array",
            item: {
              kind: "record",
              required: {
                declarationKey: managedString,
                role: managedString,
                resourceOriginKey: managedString,
                sourceCoordinateUnit: { kind: "literal", value: "utf16" },
                span: managedSpan,
                decodedValue: managedString,
                resourceIndex: managedInteger,
              },
              optional: {
                tokenEncoding: { kind: "literal", value: "json-string" },
                nativeImportSpan: managedSpan,
                siteIdSpan: managedSpan,
                nativeUsePortName: managedString,
                nativeUseSpanName: managedString,
                nativeUsePermitName: managedString,
                callableIdentifier: managedString,
                callableSpan: managedSpan,
                nativeSiteId: managedString,
              },
            },
          },
        },
        optional: { metadata: managedJsonRecord, emissionIndex: managedInteger },
      },
    },
    emissions: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          filename: managedString,
          optionsEncoding: managedString,
          optionsComparisonEncoding: managedString,
          compileResultEncoding: managedString,
          compileResultComparisonEncoding: managedString,
          authoredSource: managedString,
          normalizedSource: managedString,
          emittedCode: managedString,
          emittedMapPresent: managedBoolean,
        },
        optional: {
          emittedMapEncoding: managedString,
          emittedMapBytes: managedBytes,
          emittedMapFields: managedJsonRecord,
          compatibleFactoryCode: managedString,
          nativeUseShape: {
            kind: "record",
            required: {
              factoryType: managedString,
              nativeSites: {
                kind: "array",
                item: {
                  kind: "record",
                  required: {
                    siteId: managedString,
                    sourceSpan: managedSpan,
                    specifier: managedString,
                    assetAttemptId: managedString,
                    callableIndex: managedInteger,
                  },
                },
              },
              callables: {
                kind: "array",
                item: {
                  kind: "record",
                  required: {
                    sourceSpan: managedSpan,
                    name: managedString,
                    async: managedBoolean,
                    generator: managedBoolean,
                    completion: {
                      kind: "enum",
                      values: ["synchronous", "async", "generator", "unproved"],
                    },
                    nativeSiteIds: managedStringArray,
                  },
                },
              },
              capturesAndCalls: {
                kind: "array",
                item: {
                  kind: "record",
                  required: {
                    fromSpan: managedSpan,
                    toSpan: managedSpan,
                    kind: { kind: "enum", values: ["capture", "call"] },
                    span: managedSpan,
                  },
                },
              },
              qualifiedCalls: {
                kind: "array",
                item: {
                  kind: "record",
                  required: {
                    edgeId: managedString,
                    portName: managedString,
                    parentSpanName: managedString,
                    callerName: managedString,
                    calleeName: managedString,
                    callSpan: managedSpan,
                    callerSpan: managedSpan,
                    calleeSpan: managedSpan,
                    wrapperSpan: managedSpan,
                    markerSpan: managedSpan,
                    invocationSpan: managedSpan,
                    callerFunctionSpan: managedSpan,
                    calleeFunctionSpan: managedSpan,
                    emittedCoordinateUnit: { kind: "literal", value: "utf8-byte" },
                  },
                },
              },
              complete: managedBoolean,
              unprovedReasons: managedStringArray,
            },
            optional: {
              factoryBoundary: {
                kind: "record",
                required: {
                  factoryName: managedString,
                  portName: managedString,
                  spanName: managedString,
                  functionSpan: managedSpan,
                  enterCallSpan: managedSpan,
                  leaveCallSpan: managedSpan,
                },
              },
            },
          },
        },
      },
    },
    resources: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          resourceOriginKey: managedString,
          producerKind: managedProducerKind,
          artifactPath: managedString,
          url: managedString,
          mediaType: managedString,
          rawBytes: managedBytes,
          servedBytes: managedBytes,
        },
        optional: {
          assetAttemptId: managedString,
          rawMap: managedSourceMap,
          servedMap: managedSourceMap,
          rawReferenceSites: { kind: "array", item: managedReferenceSite },
          servedReferenceSites: { kind: "array", item: managedReferenceSite },
          metadata: managedJsonRecord,
        },
      },
    },
    finalModules: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          artifactPath: managedString,
          moduleUrl: managedString,
          byteDigest: managedString,
          evaluation: { kind: "enum", values: ["inert", "unproved"] },
        },
      },
    },
    finalImports: {
      kind: "array",
      item: {
        kind: "record",
        required: {
          importerArtifactPath: managedString,
          importerUrl: managedString,
          kind: { kind: "enum", values: ["static", "re-export", "dynamic"] },
          span: managedSpan,
          targetUrls: managedStringArray,
          sourceSiteTextMatch: managedBoolean,
        },
        optional: { specifier: managedString },
      },
    },
    hostFrame: {
      kind: "array",
      item: {
        kind: "record",
        required: { artifactPath: managedString, url: managedString, bytes: managedBytes },
      },
    },
    runtimeClosure: managedRuntimeClosure,
    preloadedRuntimeImports: managedPreloadedRuntimeImports,
  },
  optional: { definitionsImportSiteId: managedString },
};

function assertManagedOutputValue(
  value: unknown,
  schema: ManagedOutputSchema,
  label: string,
): void {
  if (schema.kind === "string") {
    if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
    return;
  }

  if (schema.kind === "string-or-null") {
    if (value !== null && typeof value !== "string")
      throw new TypeError(`${label} must be a string or null`);
    return;
  }

  if (schema.kind === "boolean") {
    if (typeof value !== "boolean") throw new TypeError(`${label} must be a boolean`);
    return;
  }

  if (schema.kind === "integer") {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new TypeError(`${label} must be a non-negative safe integer`);
    return;
  }

  if (schema.kind === "bytes") {
    if (!(value instanceof Uint8Array)) throw new TypeError(`${label} must be an exact byte array`);
    return;
  }

  if (schema.kind === "literal") {
    if (value !== schema.value) throw new TypeError(`${label} has an unsupported value`);
    return;
  }

  if (schema.kind === "enum") {
    if (typeof value !== "string" || !schema.values.includes(value))
      throw new TypeError(`${label} has an unsupported value`);
    return;
  }

  if (schema.kind === "union") {
    for (const variant of schema.variants) {
      try {
        assertManagedOutputValue(value, variant, label);
        return;
      } catch {
        // Try the next closed variant; none can add fields to another variant.
      }
    }

    throw new TypeError(`${label} does not match a supported closed variant`);
  }

  if (schema.kind === "json") {
    assertManagedJson(value, label);
    return;
  }

  if (schema.kind === "json-record") {
    if (!isRecord(value)) throw new TypeError(`${label} must be a JSON record`);
    assertManagedJson(value, label);
    return;
  }

  if (schema.kind === "array") {
    if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
    const fields = ownDataFields(value, label);
    const length = fields.length;

    if (
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      Reflect.ownKeys(fields).length !== length + 1 ||
      Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
    )
      throw new TypeError(`${label} must be dense and contain no extra fields`);

    for (let index = 0; index < length; index++)
      assertManagedOutputValue(fields[index], schema.item, `${label}[${index}]`);
    return;
  }

  if (schema.kind !== "record")
    throw new TypeError(label + " has an invalid managed output schema");

  if (!isRecord(value)) throw new TypeError(`${label} must be a record`);
  const fields = ownDataFields(value, label);
  const required = Object.keys(schema.required);
  const optional = Object.keys(schema.optional ?? {});
  assertOnlyKeys(fields, [...required, ...optional], required, label);

  for (const key of required)
    assertManagedOutputValue(fields[key], schema.required[key]!, `${label}.${key}`);

  for (const key of optional)
    if (Object.hasOwn(fields, key))
      assertManagedOutputValue(fields[key], schema.optional![key]!, `${label}.${key}`);
}

function assertManagedJson(value: unknown, label: string, ancestors = new Set<object>()): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;

  if (typeof value !== "object" || value === null)
    throw new TypeError(`${label} must contain only finite JSON data`);
  if (value instanceof Uint8Array)
    throw new TypeError(`${label} cannot contain an untyped byte array`);
  if (ancestors.has(value)) throw new TypeError(`${label} cannot contain cycles`);
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype)
        throw new TypeError(`${label} must use the standard array prototype`);
      if (Object.getOwnPropertySymbols(value).length !== 0)
        throw new TypeError(`${label} cannot contain symbol keys`);
      const fields = ownDataFields(value, label);
      const length = fields.length;

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        Reflect.ownKeys(fields).length !== length + 1 ||
        Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
      )
        throw new TypeError(`${label} must be dense JSON data`);

      for (let index = 0; index < length; index++)
        assertManagedJson(fields[index], `${label}[${index}]`, ancestors);
      return;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError(`${label} must use a plain record`);
    const fields = ownDataFields(value, label);
    for (const [key, field] of Object.entries(fields))
      assertManagedJson(field, `${label}.${key}`, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

function snapshotManagedOutputValue(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof value !== "object")
    throw new TypeError("Managed output data contains a non-data value");
  if (ancestors.has(value)) throw new TypeError("Managed output data cannot contain cycles");
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype)
        throw new TypeError("Managed output arrays must use the standard prototype");
      const fields = ownDataFields(value, "Managed output array");
      const length = fields.length;

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        Reflect.ownKeys(fields).length !== length + 1 ||
        Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
      )
        throw new TypeError("Managed output arrays must be dense");

      return Object.freeze(
        Array.from({ length }, (_, index) => snapshotManagedOutputValue(fields[index], ancestors)),
      );
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("Managed output records must be plain data records");
    const fields = ownDataFields(value, "Managed output record");
    return Object.freeze(
      Object.fromEntries(
        Object.entries(fields).map(([key, field]) => [
          key,
          snapshotManagedOutputValue(field, ancestors),
        ]),
      ),
    );
  } finally {
    ancestors.delete(value);
  }
}

function encodeManagedOutputObservationSidecar(
  observation: ManagedDevelopmentOutputObservation,
): EncodedManagedDevelopmentOutputObservationV1 {
  assertManagedOutputValue(
    observation,
    managedOutputObservationSchema,
    "Managed output observation",
  );
  assertManagedOutputObservationIdentity(observation);

  return Object.freeze({
    kind: "managed-worker-development-output-sidecar-v1",
    version: 1,
    sha256: developmentTransportValueDigest(observation),
    observation,
  });
}

/** @internal Read and encode only an observation issued for this exact Compiler result in this worker. */
export function encodeIssuedManagedDevelopmentOutputObservation(
  actualIssuedResult: IssueCompiledUpdateFactsResult,
): EncodedManagedDevelopmentOutputObservationV1 | undefined {
  const observation = readIssuedManagedDevelopmentOutputObservation(actualIssuedResult);
  return observation ? encodeManagedOutputObservationSidecar(observation) : undefined;
}

/** @internal Decode a closed inert sidecar; decoding cannot reconstruct the Compiler-issued result. */
export function decodeManagedDevelopmentOutputObservation(
  value: unknown,
  expectedAssetAttemptId: string,
): ManagedDevelopmentOutputObservation {
  if (!isRecord(value)) throw new TypeError("Managed output sidecar must be a record");
  const fields = ownDataFields(value, "Managed output sidecar");
  assertOnlyKeys(
    fields,
    ["kind", "version", "sha256", "observation"],
    ["kind", "version", "sha256", "observation"],
    "Managed output sidecar",
  );

  if (
    fields.kind !== "managed-worker-development-output-sidecar-v1" ||
    fields.version !== 1 ||
    typeof fields.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(fields.sha256)
  )
    throw new TypeError("Managed output sidecar has invalid envelope fields");

  const observation = snapshotManagedOutputValue(fields.observation);
  assertManagedOutputValue(
    observation,
    managedOutputObservationSchema,
    "Managed output observation",
  );
  const checkedObservation = observation as ManagedDevelopmentOutputObservation;
  assertManagedOutputObservationIdentity(checkedObservation);

  if (checkedObservation.assetAttemptId !== expectedAssetAttemptId)
    throw new TypeError("Managed output sidecar crossed its exact asset attempt");
  if (developmentTransportValueDigest(checkedObservation) !== fields.sha256)
    throw new TypeError("Managed output sidecar failed its exact transport digest");

  return checkedObservation;
}

function assertManagedOutputObservationIdentity(
  observation: ManagedDevelopmentOutputObservation,
): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      observation.assetAttemptId,
    ) ||
    (observation.definitionsImportSiteId !== undefined &&
      !/^[0-9a-f]{64}$/u.test(observation.definitionsImportSiteId)) ||
    !/^[0-9a-f]{64}$/u.test(observation.runtimeClosure.closureHash) ||
    (observation.complete &&
      (observation.definitionsImportSiteId === undefined || observation.unprovedReasons.length > 0))
  )
    throw new TypeError(
      "Managed output observation has inconsistent attempt, Runtime, or completeness fields",
    );
}

function snapshotProjectConfigurationSourceEvidence(
  value: unknown,
): ProjectConfigurationSourceEvidenceV1 {
  if (!isRecord(value)) throw new TypeError("Development configuration evidence must be a record");
  assertOnlyKeys(
    value,
    ["version", "kind", "root", "candidates", "source"],
    ["version", "kind", "root", "candidates"],
    "Development configuration evidence",
  );

  if (
    value.version !== 1 ||
    (value.kind !== "default" && value.kind !== "json" && value.kind !== "typescript") ||
    typeof value.root !== "string" ||
    !isAbsolute(value.root) ||
    !Array.isArray(value.candidates)
  )
    throw new TypeError("Development configuration evidence has invalid identity fields");

  const candidates = value.candidates.map((candidate, index) => {
    const label = `Development configuration candidate[${index}]`;

    if (!isRecord(candidate)) throw new TypeError(`${label} must be a record`);
    assertOnlyKeys(candidate, ["filename", "status", "realpath"], ["filename", "status"], label);
    const status = candidate.status;

    if (
      typeof candidate.filename !== "string" ||
      isAbsolute(candidate.filename) ||
      (status !== "missing" && status !== "non-file" && status !== "file") ||
      (Object.hasOwn(candidate, "realpath") &&
        (typeof candidate.realpath !== "string" || !isAbsolute(candidate.realpath)))
    )
      throw new TypeError(`${label} has invalid path observations`);

    return Object.freeze({
      filename: candidate.filename,
      status,
      ...(typeof candidate.realpath === "string" ? { realpath: candidate.realpath } : {}),
    });
  });

  if (
    candidates.length !== 2 ||
    candidates[0]?.filename !== "hesperia.config.json" ||
    candidates[1]?.filename !== "hesperia.config.ts"
  )
    throw new TypeError("Development configuration evidence does not retain both candidate paths");

  if (value.kind === "default") {
    if (
      Object.hasOwn(value, "source") ||
      candidates.some((candidate) => candidate.status === "file")
    )
      throw new TypeError("Default configuration evidence must retain two non-file observations");

    return Object.freeze({
      version: 1,
      kind: "default",
      root: value.root,
      candidates: Object.freeze(candidates),
    });
  }

  if (!isRecord(value.source))
    throw new TypeError("Captured project configuration bytes are missing");
  assertOnlyKeys(
    value.source,
    ["filename", "source", "sourceDigest", "bytesBase64", "importObservation"],
    ["filename", "source", "sourceDigest", "bytesBase64"],
    "Captured project configuration source",
  );

  const expectedFilename = value.kind === "json" ? "hesperia.config.json" : "hesperia.config.ts";
  const expectedOtherFilename =
    value.kind === "json" ? "hesperia.config.ts" : "hesperia.config.json";
  const filename = value.source.filename;
  const sourceBody = value.source.bytesBase64;
  const sourceBytes =
    typeof sourceBody === "string"
      ? Buffer.from(sourceBody, "base64")
      : sourceBody instanceof Uint8Array
        ? Buffer.from(sourceBody)
        : undefined;

  if (
    typeof filename !== "string" ||
    filename !== expectedFilename ||
    typeof value.source.source !== "string" ||
    typeof value.source.sourceDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(value.source.sourceDigest) ||
    sourceBytes === undefined ||
    (typeof sourceBody === "string" && sourceBytes.toString("base64") !== sourceBody) ||
    candidates.find((candidate) => candidate.filename === expectedFilename)?.status !== "file" ||
    candidates.find((candidate) => candidate.filename === expectedOtherFilename)?.status === "file"
  )
    throw new TypeError(
      "Captured project configuration source does not match its observed candidate",
    );

  const source = value.source.source;

  if (
    typeof source !== "string" ||
    sourceBytes.toString("utf8") !== source ||
    new Bun.CryptoHasher("sha256").update(sourceBytes).digest("hex") !== value.source.sourceDigest
  )
    throw new TypeError("Captured project configuration text does not match its exact bytes");

  const capturedSourceBase = {
    filename,
    source,
    sourceDigest: value.source.sourceDigest,
    bytesBase64: sourceBytes.toString("base64"),
  };

  if (value.kind === "json" && Object.hasOwn(value.source, "importObservation"))
    throw new TypeError("JSON configuration cannot carry a TypeScript module-import observation");

  if (value.kind === "json")
    return Object.freeze({
      version: 1,
      kind: value.kind,
      root: value.root,
      candidates: Object.freeze(candidates),
      source: Object.freeze(capturedSourceBase),
    });

  if (value.kind === "typescript") {
    const observation = value.source.importObservation;

    if (!isRecord(observation))
      throw new TypeError("TypeScript configuration must retain its import limitation record");
    assertOnlyKeys(
      observation,
      [
        "url",
        "firstReadByProjectGuard",
        "bytesUnchangedAfterImport",
        "evaluatedModuleBytes",
        "transitiveImportGraph",
      ],
      [
        "url",
        "firstReadByProjectGuard",
        "bytesUnchangedAfterImport",
        "evaluatedModuleBytes",
        "transitiveImportGraph",
      ],
      "TypeScript configuration import observation",
    );

    if (
      typeof observation.url !== "string" ||
      !observation.url.startsWith("file:") ||
      typeof observation.firstReadByProjectGuard !== "boolean" ||
      observation.bytesUnchangedAfterImport !== true ||
      observation.evaluatedModuleBytes !== "unobserved" ||
      observation.transitiveImportGraph !== "not-captured"
    )
      throw new TypeError("TypeScript configuration import limitation fields are invalid");

    const importObservation = Object.freeze({
      url: observation.url,
      firstReadByProjectGuard: observation.firstReadByProjectGuard,
      bytesUnchangedAfterImport: true as const,
      evaluatedModuleBytes: "unobserved" as const,
      transitiveImportGraph: "not-captured" as const,
    });

    return Object.freeze({
      version: 1,
      kind: value.kind,
      root: value.root,
      candidates: Object.freeze(candidates),
      source: Object.freeze({ ...capturedSourceBase, importObservation }),
    });
  }

  throw new TypeError("Captured project configuration has an unsupported kind");
}

function encodeProjectConfigurationSourceEvidence(
  value: ProjectConfigurationSourceEvidenceV1,
  rawBytes: boolean,
  expected?: EncodedProjectConfigurationSourceEvidenceV1,
): EncodedProjectConfigurationSourceEvidenceV1 {
  const snapshot = snapshotProjectConfigurationSourceEvidence(value);
  if (snapshot.kind === "default") return snapshot;
  const sourceBytes = Buffer.from(snapshot.source.bytesBase64, "base64");
  let encodedBytes: string | Uint8Array = rawBytes
    ? new Uint8Array(sourceBytes)
    : snapshot.source.bytesBase64;

  if (expected !== undefined) {
    if (
      expected.kind === "default" ||
      !(expected.source.bytesBase64 instanceof Uint8Array) ||
      !sameDevelopmentWireValue(sourceBytes, expected.source.bytesBase64)
    )
      throw new TypeError("Captured configuration bytes changed after the first development frame");
    encodedBytes = expected.source.bytesBase64;
  }

  return Object.freeze({
    ...snapshot,
    source: Object.freeze({ ...snapshot.source, bytesBase64: encodedBytes }),
  }) as EncodedProjectConfigurationSourceEvidenceV1;
}

function isPluginCaptureUseKind(value: unknown): value is PluginCaptureUseV1["kind"] {
  return (
    value === "authored-source" ||
    value === "plugin-project-source" ||
    value === "plugin-import" ||
    value === "plugin-transform-source" ||
    value === "builtin-import" ||
    value === "stylesheet-import" ||
    value === "markup-resource" ||
    value === "native-markup-style"
  );
}

function snapshotPluginCaptureUses(value: unknown): readonly PluginCaptureUseV1[] {
  if (!Array.isArray(value)) throw new TypeError("Plugin capture uses must be an array");

  return Object.freeze(
    value.map((entry, index) => {
      const label = `Plugin capture use[${index}]`;

      if (!isRecord(entry)) throw new TypeError(`${label} must be a record`);
      assertOnlyKeys(
        entry,
        [
          "version",
          "kind",
          "filename",
          "digest",
          "pluginName",
          "importer",
          "specifier",
          "inputDigest",
          "outputDigest",
          "outcome",
        ],
        ["version", "kind", "filename", "digest"],
        label,
      );

      if (
        entry.version !== 1 ||
        !isPluginCaptureUseKind(entry.kind) ||
        typeof entry.filename !== "string" ||
        !isAbsolute(entry.filename) ||
        typeof entry.digest !== "string" ||
        !/^sha256-[0-9a-f]{64}$/u.test(entry.digest)
      )
        throw new TypeError(`${label} has invalid file identity`);

      for (const key of ["pluginName", "importer", "specifier"] as const)
        if (Object.hasOwn(entry, key) && typeof entry[key] !== "string")
          throw new TypeError(`${label}.${key} must be a string`);

      for (const key of ["inputDigest", "outputDigest"] as const)
        if (
          Object.hasOwn(entry, key) &&
          (typeof entry[key] !== "string" || !/^[0-9a-f]{64}$/u.test(entry[key]))
        )
          throw new TypeError(`${label}.${key} must be a lowercase SHA-256 digest`);

      if (
        Object.hasOwn(entry, "outcome") &&
        entry.outcome !== "returned" &&
        entry.outcome !== "no-result" &&
        entry.outcome !== "threw"
      )
        throw new TypeError(`${label}.outcome is invalid`);

      if (
        (entry.kind === "plugin-project-source" && typeof entry.pluginName !== "string") ||
        (entry.kind === "plugin-import" &&
          (typeof entry.pluginName !== "string" ||
            typeof entry.importer !== "string" ||
            typeof entry.specifier !== "string")) ||
        (entry.kind === "plugin-transform-source" &&
          (typeof entry.pluginName !== "string" ||
            typeof entry.importer !== "string" ||
            typeof entry.inputDigest !== "string" ||
            typeof entry.outcome !== "string"))
      )
        throw new TypeError(`${label} omits its actual plugin or call-site owner`);

      const use: PluginCaptureUseV1 = {
        version: 1,
        kind: entry.kind,
        filename: entry.filename,
        digest: entry.digest,
        ...(typeof entry.pluginName === "string" ? { pluginName: entry.pluginName } : {}),
        ...(typeof entry.importer === "string" ? { importer: entry.importer } : {}),
        ...(typeof entry.specifier === "string" ? { specifier: entry.specifier } : {}),
        ...(typeof entry.inputDigest === "string" ? { inputDigest: entry.inputDigest } : {}),
        ...(typeof entry.outputDigest === "string" ? { outputDigest: entry.outputDigest } : {}),
        ...(entry.outcome === "returned" ||
        entry.outcome === "no-result" ||
        entry.outcome === "threw"
          ? { outcome: entry.outcome }
          : {}),
      };

      return Object.freeze(use);
    }),
  );
}

function developmentWitnessRecord(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(label + " must be a record");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError(label + " must be a plain data record");
  const fields = ownDataFields(value, label);
  assertOnlyKeys(fields, allowed, required, label);
  return fields;
}

function developmentWitnessArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError(label + " must be a standard array");
  const fields = ownDataFields(value, label);
  const length = fields.length;
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    Reflect.ownKeys(fields).length !== length + 1 ||
    Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
  )
    throw new TypeError(label + " must be a dense data array");
  return Array.from({ length }, (_, index) => fields[index]);
}

function developmentWitnessStrings(value: unknown, label: string): readonly string[] {
  const items = developmentWitnessArray(value, label);
  if (items.some((item) => typeof item !== "string"))
    throw new TypeError(label + " must contain only strings");
  return Object.freeze(items as string[]);
}

function developmentWitnessFilename(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.split("/").some((part) => part === "." || part === "..")
  )
    throw new TypeError(label + " has an invalid normalized filename");
  return value;
}

function developmentWitnessDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^sha256-[0-9a-f]{64}$/u.test(value))
    throw new TypeError(label + " must be a lowercase SHA-256 digest");
  return value;
}

function snapshotDevelopmentWitnessPath(
  value: unknown,
  label: string,
): {
  readonly requested: string;
  readonly canonical: string;
} {
  const fields = developmentWitnessRecord(
    value,
    ["requested", "canonical"],
    ["requested", "canonical"],
    label,
  );
  return Object.freeze({
    requested: developmentWitnessFilename(fields.requested, label + ".requested"),
    canonical: developmentWitnessFilename(fields.canonical, label + ".canonical"),
  });
}

function snapshotDevelopmentWitnessProvenance(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  const fields = developmentWitnessRecord(
    value,
    [
      "conditions",
      "conditionPath",
      "packageName",
      "packageSubpath",
      "packageImport",
      "packageManifest",
    ],
    ["conditions", "conditionPath"],
    label,
  );
  const conditions = developmentWitnessStrings(fields.conditions, label + ".conditions");
  const conditionPath = developmentWitnessStrings(fields.conditionPath, label + ".conditionPath");
  const hasPackageName = Object.hasOwn(fields, "packageName");
  const hasPackageManifest = Object.hasOwn(fields, "packageManifest");
  const hasPackageSubpath = Object.hasOwn(fields, "packageSubpath");
  const hasPackageImport = Object.hasOwn(fields, "packageImport");
  if (hasPackageName && typeof fields.packageName !== "string")
    throw new TypeError(label + ".packageName must be a string");
  if (hasPackageManifest)
    developmentWitnessFilename(fields.packageManifest, label + ".packageManifest");
  if (hasPackageSubpath && typeof fields.packageSubpath !== "string")
    throw new TypeError(label + ".packageSubpath must be a string");
  if (hasPackageImport && typeof fields.packageImport !== "string")
    throw new TypeError(label + ".packageImport must be a string");
  const hasPackageDecision =
    hasPackageName || hasPackageManifest || hasPackageSubpath || hasPackageImport;
  if (
    (hasPackageDecision && (!hasPackageManifest || hasPackageSubpath === hasPackageImport)) ||
    (hasPackageName && !hasPackageManifest)
  )
    throw new TypeError(label + " has an inconsistent package decision");
  return Object.freeze({
    conditions,
    conditionPath,
    ...(hasPackageName ? { packageName: fields.packageName as string } : {}),
    ...(hasPackageSubpath ? { packageSubpath: fields.packageSubpath as string } : {}),
    ...(hasPackageImport ? { packageImport: fields.packageImport as string } : {}),
    ...(hasPackageManifest ? { packageManifest: fields.packageManifest as string } : {}),
  });
}

function snapshotDevelopmentWitnessPackageImportScope(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new TypeError(label + " must be a record");
  const common = ownDataFields(value, label);
  const issuer = snapshotDevelopmentWitnessPath(common.issuer, label + ".issuer");
  if (common.kind === "not-walked") {
    const fields = developmentWitnessRecord(
      value,
      ["issuer", "kind", "reason"],
      ["issuer", "kind", "reason"],
      label,
    );
    if (
      fields.reason !== "invalid-specifier" &&
      fields.reason !== "generated-entry-collision" &&
      fields.reason !== "compiler-entry-collision" &&
      fields.reason !== "uncaptured-issuer" &&
      fields.reason !== "explicit-override"
    )
      throw new TypeError(label + ".reason is unsupported");
    return Object.freeze({ issuer, kind: "not-walked", reason: fields.reason });
  }
  const fields = developmentWitnessRecord(
    value,
    ["issuer", "kind", "absent", "terminal", "selection"],
    ["issuer", "kind", "absent", "terminal", "selection"],
    label,
  );
  if (fields.kind !== "walked") throw new TypeError(label + ".kind is unsupported");
  const absent = Object.freeze(
    developmentWitnessArray(fields.absent, label + ".absent").map((item, index) =>
      snapshotDevelopmentWitnessPath(item, label + ".absent[" + index + "]"),
    ),
  );
  const terminalFields = developmentWitnessRecord(
    fields.terminal,
    ["kind", "path", "digest"],
    ["kind", "path"],
    label + ".terminal",
  );
  const terminalKind = terminalFields.kind;
  if (
    terminalKind !== "manifest" &&
    terminalKind !== "unavailable-manifest" &&
    terminalKind !== "node_modules" &&
    terminalKind !== "filesystem-root"
  )
    throw new TypeError(label + ".terminal.kind is unsupported");
  if ((terminalKind === "manifest") !== Object.hasOwn(terminalFields, "digest"))
    throw new TypeError(label + ".terminal has inconsistent manifest digest fields");
  const terminal = Object.freeze({
    kind: terminalKind,
    path: snapshotDevelopmentWitnessPath(terminalFields.path, label + ".terminal.path"),
    ...(terminalKind === "manifest"
      ? { digest: developmentWitnessDigest(terminalFields.digest, label + ".terminal.digest") }
      : {}),
  });
  const selectionFields = developmentWitnessRecord(
    fields.selection,
    ["kind", "key", "conditionPath", "targetPath"],
    ["kind"],
    label + ".selection",
  );
  const selectionKind = selectionFields.kind;
  let selection: Readonly<Record<string, unknown>>;
  if (selectionKind === "none") {
    assertOnlyKeys(selectionFields, ["kind"], ["kind"], label + ".selection");
    selection = Object.freeze({ kind: "none" });
  } else if (selectionKind === "key") {
    assertOnlyKeys(
      selectionFields,
      ["kind", "key", "conditionPath"],
      ["kind", "key", "conditionPath"],
      label + ".selection",
    );
    if (typeof selectionFields.key !== "string")
      throw new TypeError(label + ".selection.key must be a string");
    selection = Object.freeze({
      kind: "key",
      key: selectionFields.key,
      conditionPath: developmentWitnessStrings(
        selectionFields.conditionPath,
        label + ".selection.conditionPath",
      ),
    });
  } else if (selectionKind === "target") {
    assertOnlyKeys(
      selectionFields,
      ["kind", "key", "conditionPath", "targetPath"],
      ["kind", "key", "conditionPath", "targetPath"],
      label + ".selection",
    );
    if (typeof selectionFields.key !== "string")
      throw new TypeError(label + ".selection.key must be a string");
    selection = Object.freeze({
      kind: "target",
      key: selectionFields.key,
      conditionPath: developmentWitnessStrings(
        selectionFields.conditionPath,
        label + ".selection.conditionPath",
      ),
      targetPath:
        selectionFields.targetPath === null
          ? null
          : snapshotDevelopmentWitnessPath(
              selectionFields.targetPath,
              label + ".selection.targetPath",
            ),
    });
  } else {
    throw new TypeError(label + ".selection.kind is unsupported");
  }
  return Object.freeze({ issuer, kind: "walked", absent, terminal, selection });
}

function snapshotDevelopmentWitnessResolver(
  value: unknown,
): DevelopmentOriginalInputWitnessV1["resolver"] {
  const label = "Development original-input resolver";
  const fields = developmentWitnessRecord(
    value,
    [
      "mode",
      "activeConditions",
      "overrides",
      "runtimeKeyRegistry",
      "capturedSources",
      "capturedManifests",
      "edges",
    ],
    [
      "mode",
      "activeConditions",
      "overrides",
      "runtimeKeyRegistry",
      "capturedSources",
      "capturedManifests",
      "edges",
    ],
    label,
  );
  if (fields.mode !== "development" && fields.mode !== "production")
    throw new TypeError(label + ".mode is unsupported");
  const activeConditions = developmentWitnessStrings(
    fields.activeConditions,
    label + ".activeConditions",
  );
  if (!isRecord(fields.overrides)) throw new TypeError(label + ".overrides must be a record");
  const overridePrototype = Object.getPrototypeOf(fields.overrides);
  if (overridePrototype !== Object.prototype && overridePrototype !== null)
    throw new TypeError(label + ".overrides must be a plain data record");
  const overrideFields = ownDataFields(fields.overrides, label + ".overrides");
  const overrideEntries: [string, string][] = [];

  for (const [key, item] of Object.entries(overrideFields)) {
    if (typeof item !== "string")
      throw new TypeError(label + ".overrides must map strings to strings");

    overrideEntries.push([key, item]);
  }

  const overrides = Object.freeze(Object.fromEntries(overrideEntries));
  const registryFields = developmentWitnessRecord(
    fields.runtimeKeyRegistry,
    ["source", "revision", "digest"],
    ["source", "revision", "digest"],
    label + ".runtimeKeyRegistry",
  );
  const registry = Object.freeze({
    source: registryFields.source,
    revision: registryFields.revision,
    digest: registryFields.digest,
  });
  if (!sameDevelopmentWireValue(registry, runtimeKeyRegistry))
    throw new TypeError(label + ".runtimeKeyRegistry differs from the selected compiler registry");
  const capturedSources = Object.freeze(
    developmentWitnessArray(fields.capturedSources, label + ".capturedSources").map(
      (item, index) => {
        const rowLabel = label + ".capturedSources[" + index + "]";
        const row = developmentWitnessRecord(
          item,
          ["filename", "digest"],
          ["filename", "digest"],
          rowLabel,
        );
        return Object.freeze({
          filename: developmentWitnessFilename(row.filename, rowLabel + ".filename"),
          digest: developmentWitnessDigest(row.digest, rowLabel + ".digest"),
        });
      },
    ),
  );
  const capturedManifests = Object.freeze(
    developmentWitnessArray(fields.capturedManifests, label + ".capturedManifests").map(
      (item, index) => {
        const rowLabel = label + ".capturedManifests[" + index + "]";
        const row = developmentWitnessRecord(
          item,
          ["filename", "digest", "packageName", "exportsPresent", "importsPresent"],
          ["filename", "digest", "exportsPresent", "importsPresent"],
          rowLabel,
        );
        const packageName = row.packageName;
        if (
          typeof row.exportsPresent !== "boolean" ||
          typeof row.importsPresent !== "boolean" ||
          (Object.hasOwn(row, "packageName") && typeof packageName !== "string")
        )
          throw new TypeError(rowLabel + " has invalid manifest fields");

        return Object.freeze({
          filename: developmentWitnessFilename(row.filename, rowLabel + ".filename"),
          digest: developmentWitnessDigest(row.digest, rowLabel + ".digest"),
          ...(Object.hasOwn(row, "packageName") && typeof packageName === "string"
            ? { packageName }
            : {}),
          exportsPresent: row.exportsPresent,
          importsPresent: row.importsPresent,
        });
      },
    ),
  );
  if (
    new Set(capturedSources.map((row) => row.filename)).size !== capturedSources.length ||
    new Set(capturedManifests.map((row) => row.filename)).size !== capturedManifests.length
  )
    throw new TypeError(label + " contains duplicate captured paths");
  const edges = Object.freeze(
    developmentWitnessArray(fields.edges, label + ".edges").map((item, index) => {
      const edgeLabel = label + ".edges[" + index + "]";
      const edgeKeys = [
        "from",
        "specifier",
        "outcome",
        "resolvedFilename",
        "conditionPath",
        "failureCode",
        "resolvedDigest",
        "provenance",
        "packageImportScope",
      ];
      const edge = developmentWitnessRecord(
        item,
        edgeKeys,
        ["from", "specifier", "outcome"],
        edgeLabel,
      );
      if (typeof edge.from !== "string" || typeof edge.specifier !== "string")
        throw new TypeError(edgeLabel + " has invalid request identity");
      const packageImportScope = Object.hasOwn(edge, "packageImportScope")
        ? snapshotDevelopmentWitnessPackageImportScope(
            edge.packageImportScope,
            edgeLabel + ".packageImportScope",
          )
        : undefined;
      if (edge.outcome === "resolved") {
        assertOnlyKeys(
          edge,
          [
            "from",
            "specifier",
            "outcome",
            "resolvedFilename",
            "conditionPath",
            "resolvedDigest",
            "provenance",
            "packageImportScope",
          ],
          [
            "from",
            "specifier",
            "outcome",
            "resolvedFilename",
            "conditionPath",
            "resolvedDigest",
            "provenance",
          ],
          edgeLabel,
        );
        return Object.freeze({
          from: developmentWitnessFilename(edge.from, edgeLabel + ".from"),
          specifier: edge.specifier,
          outcome: "resolved",
          resolvedFilename: developmentWitnessFilename(
            edge.resolvedFilename,
            edgeLabel + ".resolvedFilename",
          ),
          conditionPath: developmentWitnessStrings(
            edge.conditionPath,
            edgeLabel + ".conditionPath",
          ),
          resolvedDigest: developmentWitnessDigest(
            edge.resolvedDigest,
            edgeLabel + ".resolvedDigest",
          ),
          provenance: snapshotDevelopmentWitnessProvenance(
            edge.provenance,
            edgeLabel + ".provenance",
          ),
          ...(packageImportScope === undefined ? {} : { packageImportScope }),
        });
      }
      assertOnlyKeys(
        edge,
        ["from", "specifier", "outcome", "failureCode", "packageImportScope"],
        ["from", "specifier", "outcome", "failureCode"],
        edgeLabel,
      );
      const failureCodes = [
        "HOST_IMPORT",
        "PACKAGE_IMPORT_UNSUPPORTED",
        "MODULE_NOT_FOUND",
        "PACKAGE_NOT_FOUND",
        "INVALID_PACKAGE",
        "INVALID_PACKAGE_TARGET",
        "EXPORTS_NO_MATCH",
        "EXPORTS_BLOCKED",
        "IMPORTS_NO_MATCH",
        "IMPORTS_BLOCKED",
      ] as const;
      const failureCode = failureCodes.find((candidate) => candidate === edge.failureCode);

      if (edge.outcome !== "failed" || failureCode === undefined)
        throw new TypeError(edgeLabel + " has an unsupported failure outcome");

      return Object.freeze({
        from: developmentWitnessFilename(edge.from, edgeLabel + ".from"),
        specifier: edge.specifier,
        outcome: "failed",
        failureCode,
        ...(packageImportScope === undefined ? {} : { packageImportScope }),
      });
    }),
  );
  const edgeKeys = new Set<string>();
  for (const edge of edges) {
    const key = edge.from + "\0" + edge.specifier;
    if (edgeKeys.has(key)) throw new TypeError(label + " contains duplicate resolver edges");
    edgeKeys.add(key);
  }
  return Object.freeze({
    mode: fields.mode,
    activeConditions,
    overrides,
    runtimeKeyRegistry,
    capturedSources,
    capturedManifests,
    edges,
  });
}

function snapshotDevelopmentOriginalInputWitness(
  value: unknown,
): DevelopmentOriginalInputWitnessV1 {
  const label = "Development original-input witness";
  const fields = developmentWitnessRecord(
    value,
    ["version", "authoredInputs", "checkingInputs", "resolver"],
    ["version", "authoredInputs", "checkingInputs", "resolver"],
    label,
  );
  if (fields.version !== 1) throw new TypeError(label + " has an unsupported version");
  const authoredInputs = Object.freeze(
    developmentWitnessArray(fields.authoredInputs, label + ".authoredInputs").map((item, index) => {
      const rowLabel = label + ".authoredInputs[" + index + "]";
      const row = developmentWitnessRecord(
        item,
        ["filename", "digest"],
        ["filename", "digest"],
        rowLabel,
      );
      return Object.freeze({
        filename: developmentWitnessFilename(row.filename, rowLabel + ".filename"),
        digest: developmentWitnessDigest(row.digest, rowLabel + ".digest"),
      });
    }),
  );
  const checkingInputs = Object.freeze(
    developmentWitnessArray(fields.checkingInputs, label + ".checkingInputs").map((item, index) => {
      const rowLabel = label + ".checkingInputs[" + index + "]";
      const row = developmentWitnessRecord(
        item,
        ["filename", "digest", "root", "analyzed"],
        ["filename", "digest", "root", "analyzed"],
        rowLabel,
      );
      if (typeof row.root !== "boolean" || typeof row.analyzed !== "boolean")
        throw new TypeError(rowLabel + " has invalid checking flags");
      return Object.freeze({
        filename: developmentWitnessFilename(row.filename, rowLabel + ".filename"),
        digest: developmentWitnessDigest(row.digest, rowLabel + ".digest"),
        root: row.root,
        analyzed: row.analyzed,
      });
    }),
  );
  for (const rows of [authoredInputs, checkingInputs]) {
    const filenames = new Set<string>();
    for (const row of rows) {
      if (filenames.has(row.filename))
        throw new TypeError(label + " contains duplicate input filenames");
      filenames.add(row.filename);
    }
  }
  return Object.freeze({
    version: 1,
    authoredInputs,
    checkingInputs,
    resolver: snapshotDevelopmentWitnessResolver(fields.resolver),
  });
}

async function snapshotDevelopmentBuildSourceCapture(
  value: unknown,
): Promise<DevelopmentBuildSourceCaptureV2> {
  const fields = developmentWitnessRecord(
    value,
    [
      "version",
      "configuration",
      "pluginCaptureDigest",
      "pluginCaptureUses",
      "pluginFiles",
      "originalInputWitness",
    ],
    [
      "version",
      "configuration",
      "pluginCaptureDigest",
      "pluginCaptureUses",
      "pluginFiles",
      "originalInputWitness",
    ],
    "Development source capture",
  );

  if (
    fields.version !== 2 ||
    typeof fields.pluginCaptureDigest !== "string" ||
    !/^sha256-[0-9a-f]{64}$/u.test(fields.pluginCaptureDigest)
  )
    throw new TypeError("Development source capture has invalid version or digest fields");

  const configuration = snapshotProjectConfigurationSourceEvidence(fields.configuration);
  const pluginCaptureUses = snapshotPluginCaptureUses(fields.pluginCaptureUses);
  const originalInputWitness = snapshotDevelopmentOriginalInputWitness(fields.originalInputWitness);
  const pluginFileRows = developmentWitnessArray(fields.pluginFiles, "Development plugin files");
  const filenames = new Set<string>();
  const pluginFiles = Object.freeze(
    pluginFileRows.map((value, index) => {
      const label = `Development plugin file[${index}]`;

      const entry = developmentWitnessRecord(
        value,
        ["filename", "digest", "bytesBase64"],
        ["filename", "digest", "bytesBase64"],
        label,
      );

      if (
        typeof entry.filename !== "string" ||
        !isAbsolute(entry.filename) ||
        filenames.has(entry.filename) ||
        typeof entry.digest !== "string" ||
        !/^sha256-[0-9a-f]{64}$/u.test(entry.digest)
      )
        throw new TypeError(`${label} has invalid or duplicate captured bytes`);

      const encoded = entry.bytesBase64;
      let bytes: Uint8Array;
      if (typeof encoded === "string") {
        const decoded = Buffer.from(encoded, "base64");
        if (decoded.toString("base64") !== encoded)
          throw new TypeError(`${label} has invalid or duplicate captured bytes`);
        bytes = decoded;
      } else if (encoded instanceof Uint8Array) {
        bytes = encoded;
      } else {
        throw new TypeError(`${label} has invalid or duplicate captured bytes`);
      }
      const digest = `sha256-${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;

      if (digest !== entry.digest)
        throw new TypeError(`${label} bytes do not match their captured digest`);

      filenames.add(entry.filename);

      return Object.freeze({
        filename: entry.filename,
        digest,
        blob: new Blob([new Uint8Array(bytes).buffer]),
      });
    }),
  );
  const capturedByFilename = new Map(
    pluginFiles.map((item) => [item.filename, item.digest] as const),
  );

  for (const use of pluginCaptureUses)
    if (capturedByFilename.get(use.filename) !== use.digest)
      throw new TypeError(
        `Plugin capture use is not joined to its original file bytes: ${use.filename}`,
      );

  const expectedCaptureDigest = digestPluginCapture(
    configuration.root,
    pluginFiles,
    pluginCaptureUses,
  );

  if (expectedCaptureDigest !== fields.pluginCaptureDigest)
    throw new TypeError(
      "Development plugin input capture does not match its file and consumer inventory",
    );

  return Object.freeze({
    version: 2,
    configuration,
    pluginCaptureDigest: fields.pluginCaptureDigest,
    pluginCaptureUses,
    pluginFiles,
    originalInputWitness,
  });
}

function snapshotWorkerStaticProjectPolicy(value: unknown): CheckedStaticProjectPolicy {
  if (!isRecord(value)) throw new TypeError("Project worker static policy must be a record");

  const evidence = ownDataFields(value, "Project worker static policy evidence");
  assertOnlyKeys(
    evidence,
    ["kind", "policy"],
    ["kind", "policy"],
    "Project worker static policy evidence",
  );

  if (evidence.kind !== "checked" || !isRecord(evidence.policy))
    throw new TypeError("Project worker static policy evidence is unsupported");

  const policyFields = ownDataFields(evidence.policy, "Project worker static policy");
  assertOnlyKeys(
    policyFields,
    ["allowUnsafeEmbed", "channelDefaults"],
    ["allowUnsafeEmbed", "channelDefaults"],
    "Project worker static policy",
  );

  if (typeof policyFields.allowUnsafeEmbed !== "boolean" || !isRecord(policyFields.channelDefaults))
    throw new TypeError("Project worker static policy fields are invalid");

  const channelFields = ownDataFields(
    policyFields.channelDefaults,
    "Project worker channel defaults",
  );
  assertOnlyKeys(
    channelFields,
    ["sendTimeoutMs", "maxPendingSends"],
    ["sendTimeoutMs", "maxPendingSends"],
    "Project worker channel defaults",
  );
  const channelDefaults = snapshotChannelProjectDefaults(
    channelFields as unknown as ChannelProjectDefaults,
  );
  const policy: CompiledProjectPolicy = Object.freeze({
    allowUnsafeEmbed: policyFields.allowUnsafeEmbed,
    channelDefaults,
  });

  return Object.freeze({ kind: "checked" as const, policy });
}

function snapshotWorkerDevelopmentUpdate(value: unknown): WorkerDevelopmentUpdateCapture {
  if (!isRecord(value)) throw new TypeError("Project worker update result must be a record");

  const fields = ownDataFields(value, "Project worker update result");
  assertOnlyKeys(
    fields,
    ["kind", "reason", "staticProjectPolicy", "definitionsAssociation"],
    ["kind", "reason"],
    "Project worker update result",
  );

  const reasons: readonly DevelopmentUpdateReason[] = [
    "unknown-types",
    "project-policy",
    "incomplete-evidence",
    "unsafe-evaluation",
    "definitions-unavailable",
  ];

  if (fields.kind !== "reload-only" || !reasons.includes(fields.reason as DevelopmentUpdateReason))
    throw new TypeError("Project worker update state must remain inert reload-only metadata");

  const definitionsAssociation = Object.hasOwn(fields, "definitionsAssociation")
    ? snapshotWorkerDefinitionsAssociation(fields.definitionsAssociation)
    : undefined;

  return Object.freeze({
    kind: "reload-only" as const,
    reason: fields.reason as DevelopmentUpdateReason,
    ...(Object.hasOwn(fields, "staticProjectPolicy")
      ? { staticProjectPolicy: snapshotWorkerStaticProjectPolicy(fields.staticProjectPolicy) }
      : {}),
    ...(definitionsAssociation ? { definitionsAssociation } : {}),
  });
}

function snapshotWorkerDefinitionsAssociation(value: unknown): DevelopmentDefinitionsAssociationV1 {
  const snapshot = snapshotData(value, "Project worker definitions association");

  if (!isRecord(snapshot))
    throw new TypeError("Project worker definitions association must be a record");

  const fields = ownDataFields(snapshot, "Project worker definitions association");
  assertOnlyKeys(
    fields,
    ["version", "entry", "outputs", "imports", "graphDigest"],
    ["version", "entry", "outputs", "imports", "graphDigest"],
    "Project worker definitions association",
  );

  if (
    fields.version !== 1 ||
    typeof fields.entry !== "string" ||
    !isCanonicalDevelopmentAssetKey(fields.entry) ||
    !Array.isArray(fields.outputs) ||
    fields.outputs.length === 0 ||
    !Array.isArray(fields.imports) ||
    typeof fields.graphDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(fields.graphDigest)
  )
    throw new TypeError("Project worker definitions association has invalid identity fields");

  const outputs = fields.outputs.map((value, index) => {
    const label = `Project worker definitions output[${index}]`;

    if (!isRecord(value)) throw new TypeError(`${label} must be a record`);

    const output = ownDataFields(value, label);
    assertOnlyKeys(output, ["key", "sha256", "mediaType"], ["key", "sha256", "mediaType"], label);

    if (
      typeof output.key !== "string" ||
      !isCanonicalDevelopmentAssetKey(output.key) ||
      typeof output.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(output.sha256) ||
      typeof output.mediaType !== "string" ||
      output.mediaType.length === 0 ||
      output.mediaType.trim() !== output.mediaType ||
      hasAsciiControlCharacter(output.mediaType)
    )
      throw new TypeError(`${label} has invalid output identity`);

    return Object.freeze({
      key: output.key,
      sha256: output.sha256,
      mediaType: output.mediaType,
    });
  });

  const outputKeys = new Set<string>();
  let previousOutput: string | undefined;

  for (const output of outputs) {
    if (
      outputKeys.has(output.key) ||
      (previousOutput !== undefined && previousOutput >= output.key)
    )
      throw new TypeError(
        "Project worker definitions outputs must be unique and canonically ordered",
      );

    outputKeys.add(output.key);
    previousOutput = output.key;
  }

  if (!outputKeys.has(fields.entry))
    throw new TypeError("Project worker definitions entry is absent from its output closure");

  const imports = fields.imports.map((value, index) => {
    const label = `Project worker definitions import[${index}]`;

    if (!isRecord(value)) throw new TypeError(`${label} must be a record`);

    const edge = ownDataFields(value, label);
    assertOnlyKeys(
      edge,
      ["from", "specifier", "kind", "to"],
      ["from", "specifier", "kind", "to"],
      label,
    );

    if (
      typeof edge.from !== "string" ||
      !isCanonicalDevelopmentAssetKey(edge.from) ||
      typeof edge.specifier !== "string" ||
      edge.specifier.length === 0 ||
      hasAsciiControlCharacter(edge.specifier) ||
      (edge.kind !== "static" && edge.kind !== "dynamic") ||
      typeof edge.to !== "string" ||
      !isCanonicalDevelopmentAssetKey(edge.to) ||
      !outputKeys.has(edge.from) ||
      !outputKeys.has(edge.to)
    )
      throw new TypeError(`${label} has an unresolved or invalid output edge`);

    return Object.freeze({
      from: edge.from,
      specifier: edge.specifier,
      kind: edge.kind,
      to: edge.to,
    });
  });

  for (let index = 1; index < imports.length; index++) {
    const previous = imports[index - 1]!;
    const current = imports[index]!;

    if (compareDefinitionsImport(previous, current) >= 0)
      throw new TypeError(
        "Project worker definitions imports must be unique and canonically ordered",
      );

    if (
      previous.from === current.from &&
      previous.specifier === current.specifier &&
      previous.kind === current.kind &&
      previous.to !== current.to
    )
      throw new TypeError("Project worker definitions import identity has ambiguous targets");
  }

  const reachable = new Set<string>();
  const pending = [fields.entry];

  while (pending.length) {
    const key = pending.pop()!;

    if (reachable.has(key)) continue;

    reachable.add(key);

    for (const edge of imports)
      if (edge.from === key && !reachable.has(edge.to)) pending.push(edge.to);
  }

  if (reachable.size !== outputs.length)
    throw new TypeError("Project worker definitions outputs include unreachable files");

  const association: DevelopmentDefinitionsAssociationV1 = {
    version: 1,
    entry: fields.entry,
    outputs: Object.freeze(outputs),
    imports: Object.freeze(imports),
    graphDigest: fields.graphDigest,
  };

  if (definitionsGraphDigest(association) !== association.graphDigest)
    throw new TypeError(
      "Project worker definitions graph digest does not match its exact edges and outputs",
    );

  return Object.freeze(association);
}

function isCanonicalDevelopmentAssetKey(value: string): boolean {
  if (
    !value.startsWith("/assets/") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    hasAsciiControlCharacter(value)
  )
    return false;

  try {
    const segments = value
      .slice(1)
      .split("/")
      .map((segment) => {
        const decoded = decodeURIComponent(segment);

        if (
          !decoded ||
          decoded === "." ||
          decoded === ".." ||
          decoded.includes("/") ||
          decoded.includes("\\") ||
          hasAsciiControlCharacter(decoded)
        )
          throw new TypeError();

        encodeURIComponent(decoded);

        return decoded.replaceAll("%", "%25");
      });
    const url = new URL("https://hesperia.invalid");
    url.pathname = `/${segments.join("/")}`;

    return url.pathname === value;
  } catch {
    return false;
  }
}

function hasAsciiControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
}

function compareDefinitionsImport(
  left: DevelopmentDefinitionsAssociationV1["imports"][number],
  right: DevelopmentDefinitionsAssociationV1["imports"][number],
): number {
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

  return (
    compare(left.from, right.from) ||
    compare(left.specifier, right.specifier) ||
    compare(left.kind, right.kind) ||
    compare(left.to, right.to)
  );
}

function definitionsGraphDigest(association: DevelopmentDefinitionsAssociationV1): string {
  const source = JSON.stringify([
    "hesperia-development-definitions-graph-v1",
    association.entry,
    association.outputs.map((output) => [output.key, output.sha256, output.mediaType]),
    association.imports.map((edge) => [edge.from, edge.specifier, edge.kind, edge.to]),
  ]);

  return new Bun.CryptoHasher("sha256").update(source).digest("hex");
}

async function verifyWorkerDefinitionsBytes(
  association: DevelopmentDefinitionsAssociationV1,
  build: Pick<DevelopmentBuild, "files" | "hosting">,
): Promise<void> {
  if (
    !(build.files instanceof Map) ||
    Reflect.getPrototypeOf(build.files) !== Map.prototype ||
    Reflect.ownKeys(build.files).length !== 0
  )
    throw new TypeError("Project worker definitions require the canonical hydrated files map");

  const assets = new Map<string, DevelopmentBuild["hosting"]["assets"][number]>();

  for (const asset of build.hosting.assets) {
    if (assets.has(asset.path))
      throw new TypeError("Project worker has duplicate hosting asset paths");
    assets.set(asset.path, asset);
  }

  for (const output of association.outputs) {
    const asset = assets.get(output.key);
    const blob = Map.prototype.get.call(build.files, output.key) as Blob | undefined;

    if (
      !asset ||
      !blob ||
      asset.sha256 !== output.sha256 ||
      asset.contentType !== output.mediaType ||
      blob.type !== output.mediaType
    )
      throw new TypeError(
        `Project worker definitions output does not match its hydrated asset ${output.key}`,
      );

    const digest = new Bun.CryptoHasher("sha256")
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest("hex");

    if (digest !== output.sha256)
      throw new TypeError(
        `Project worker definitions bytes changed during hydration: ${output.key}`,
      );
  }
}

/** @internal Read the validated update reply and request identity for one exact hydrated worker build. */
export function developmentWorkerUpdateCapture(
  build: BrowserBuild,
): WorkerDevelopmentUpdateProvenance | undefined {
  const update = workerDevelopmentUpdates.get(build);
  const buildProvenance = developmentUpdateProvenance(build);

  return update &&
    buildProvenance &&
    buildProvenance === update.buildProvenance &&
    buildProvenance.requestId === update.requestId
    ? update
    : undefined;
}

/** @internal Read the decoded original input capture for one exact worker build object. */
export function developmentWorkerSourceCapture(
  build: BrowserBuild,
): DevelopmentBuildSourceCaptureV2 | undefined {
  const capture = workerDevelopmentSourceCaptures.get(build);
  const buildProvenance = developmentUpdateProvenance(build);

  return capture &&
    buildProvenance &&
    buildProvenance === capture.buildProvenance &&
    buildProvenance.requestId === capture.requestId
    ? capture.capture
    : undefined;
}

function ownDataFields(value: object, label: string): Record<string, unknown> {
  const fields: [string, unknown][] = [];

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(`${label} cannot contain symbol keys`);

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`${label}.${key} must be an own data property`);

    fields.push([key, descriptor.value]);
  }

  return Object.fromEntries(fields);
}

function ownBuildFields(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError("Project worker build result must be a record");

  const result = ownDataFields(value, "Project worker build");

  assertOnlyKeys(
    result,
    buildKeys,
    ["files", "hosting", "sources", "diagnostics"],
    "Project worker build result",
  );

  return result;
}

function snapshotData(value: unknown, label: string, ancestors = new Set<object>()): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  )
    return value;

  if (typeof value !== "object") throw new TypeError(`${label} must contain only data`);

  if (ancestors.has(value)) throw new TypeError(`${label} cannot contain cycles`);

  ancestors.add(value);

  try {
    const fields = ownDataFields(value, label);

    if (Array.isArray(value)) {
      const length = fields.length;

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        Reflect.ownKeys(fields).length !== length + 1 ||
        Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
      )
        throw new TypeError(`${label} must be a dense data array without extra fields`);

      return Array.from({ length }, (_, index) =>
        snapshotData(fields[index], `${label}[${index}]`, ancestors),
      );
    }

    return Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [
        key,
        snapshotData(field, `${label}.${key}`, ancestors),
      ]),
    );
  } finally {
    ancestors.delete(value);
  }
}

function freezeManagedData(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
  if (ancestors.has(value)) throw new TypeError("Worker frame data cannot contain cycles");
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype)
        throw new TypeError("Worker frame arrays must use the standard prototype");
      const fields = ownDataFields(value, "Worker frame array");
      const length = fields.length;

      if (
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        Reflect.ownKeys(fields).length !== length + 1 ||
        Array.from({ length }, (_, index) => index).some((index) => !Object.hasOwn(fields, index))
      )
        throw new TypeError("Worker frame arrays must be dense");

      for (let index = 0; index < length; index++) freezeManagedData(fields[index], ancestors);
      return Object.freeze(value);
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("Worker frame records must be plain objects");

    const fields = ownDataFields(value, "Worker frame record");
    for (const field of Object.values(fields)) freezeManagedData(field, ancestors);
    return Object.freeze(value);
  } finally {
    ancestors.delete(value);
  }
}

function snapshotMetadata(fields: Record<string, unknown>): BuildMetadata {
  const metadata = snapshotData(
    Object.fromEntries(
      metadataKeys.filter((key) => Object.hasOwn(fields, key)).map((key) => [key, fields[key]]),
    ),
    "Project worker metadata",
  ) as BuildMetadata;

  if (
    !Array.isArray(metadata.sources) ||
    metadata.sources.some((source) => typeof source !== "string")
  )
    throw new TypeError("Project worker sources must be an array of filenames");

  if (!Array.isArray(metadata.diagnostics))
    throw new TypeError("Project worker diagnostics must be an array");

  return metadata;
}

function snapshotBlobMap(value: unknown, label: string): Map<string, Blob> {
  if (
    typeof value !== "object" ||
    value === null ||
    !(Symbol.iterator in value) ||
    typeof value[Symbol.iterator] !== "function"
  )
    throw new TypeError(`${label} must be a ReadonlyMap`);

  const files = new Map<string, Blob>();

  for (const entry of value as Iterable<unknown>) {
    if (!Array.isArray(entry)) throw new TypeError(`${label} entries must be pairs`);

    const fields = ownDataFields(entry, `${label} entry`);

    assertOnlyKeys(fields, ["0", "1", "length"], ["0", "1", "length"], `${label} entry`);

    if (fields.length !== 2 || typeof fields[0] !== "string" || !(fields[1] instanceof Blob))
      throw new TypeError(`${label} entries must contain a path and Blob`);

    if (files.has(fields[0])) throw new TypeError(`${label} contains duplicate path ${fields[0]}`);

    files.set(fields[0], fields[1]);
  }

  return files;
}

function parseErrorWatch(value: unknown): readonly PluginWatch[] {
  if (!Array.isArray(value)) throw new TypeError("Project worker error.watch must be an array");

  return value.map((entry, index): PluginWatch => {
    const label = `Project worker error.watch[${index}]`;

    if (!isRecord(entry)) throw new TypeError(`${label} must be a record`);

    if (entry.kind === "file") {
      assertOnlyKeys(entry, ["kind", "file"], ["kind", "file"], label);

      if (typeof entry.file !== "string") throw new TypeError(`${label}.file must be a string`);

      return { kind: "file", file: entry.file };
    }

    if (entry.kind === "directory") {
      assertOnlyKeys(entry, ["kind", "dir", "glob"], ["kind", "dir"], label);

      if (typeof entry.dir !== "string") throw new TypeError(`${label}.dir must be a string`);

      if (Object.hasOwn(entry, "glob") && typeof entry.glob !== "string")
        throw new TypeError(`${label}.glob must be a string`);

      return {
        kind: "directory",
        dir: entry.dir,
        ...(typeof entry.glob === "string" ? { glob: entry.glob } : {}),
      };
    }

    throw new TypeError(`${label} has an unsupported kind`);
  });
}

function encodedEntries(value: unknown, label: string): readonly EncodedBlobEntry[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  const keys = new Set<string>();

  return value.map((entry, index) => {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string" ||
      !(typeof entry[2] === "string" || entry[2] instanceof Uint8Array)
    )
      throw new TypeError(`${label}[${index}] must contain a path, content type, and exact bytes`);

    if (keys.has(entry[0])) throw new TypeError(`${label} contains duplicate path ${entry[0]}`);

    if (
      typeof entry[2] === "string" &&
      Buffer.from(entry[2], "base64").toString("base64") !== entry[2]
    )
      throw new TypeError(`${label}[${index}] must contain canonical base64 bytes`);

    keys.add(entry[0]);

    return [
      entry[0],
      entry[1],
      typeof entry[2] === "string" ? entry[2] : new Uint8Array(entry[2]),
    ] as const;
  });
}

function assertMapFields(fields: Record<string, unknown>, version: 1 | 2 | 3): void {
  for (const [key, required] of [
    ["publicFiles", version !== 1],
    ["serverFiles", version === 3],
  ] as const) {
    if (Object.hasOwn(fields, key) !== required)
      throw new TypeError(
        `A V${version} worker result must ${required ? "include" : "omit"} ${key}`,
      );
  }
}

function isBrowserControl<Version extends 1 | 2>(
  control: TargetedControlRecordV3,
  version: Version,
): control is Extract<
  TargetedControlRecordV3,
  { readonly kind: "browser"; readonly hosting: { readonly version: Version } }
> {
  return control.kind === "browser" && control.hosting.version === version;
}

async function snapshotPreparedBuild(value: unknown, development: boolean): Promise<PreparedBuild> {
  const fields = ownBuildFields(value);
  const metadata = snapshotMetadata(fields);
  const files = snapshotBlobMap(fields.files, "files");

  if (development) {
    if (Object.hasOwn(fields, "buildKind") || Object.hasOwn(fields, "control"))
      throw new TypeError("Development worker result must omit buildKind and control");
    if (Object.hasOwn(fields, "staticFiles"))
      throw new TypeError("Development worker result must omit staticFiles");

    const hosting = snapshotData(
      fields.hosting,
      "Project worker hosting",
    ) as DevelopmentBuild["hosting"];

    if (
      !isRecord(hosting) ||
      hosting.mode !== "development" ||
      (hosting.version !== 1 && hosting.version !== 2)
    )
      throw new TypeError("Development worker result requires development browser hosting");

    assertMapFields(fields, hosting.version);

    const assets = new Map(files);
    const publicFiles =
      hosting.version === 2 ? snapshotBlobMap(fields.publicFiles, "publicFiles") : undefined;

    assets.delete("/hesperia-build.json");

    const input = captureInput(
      hosting.version === 1
        ? { hosting, files: assets }
        : { hosting, files: assets, publicFiles: publicFiles! },
    );

    resolveMountPath(input);

    const [verifiedAssets, verifiedPublic] = await Promise.all([
      validateAssets(input),
      validatePublicFiles(input),
    ]);
    const capturedFiles = new Map(
      [...files].map(
        ([path, blob]) =>
          [path, path === "/hesperia-build.json" ? blob : verifiedAssets.get(path)!.blob] as const,
      ),
    );

    if (hosting.version === 1) return { ...metadata, files: capturedFiles, hosting };

    return {
      ...metadata,
      files: capturedFiles,
      hosting,
      publicFiles: new Map([...verifiedPublic].map(([path, file]) => [path, file.blob])),
    };
  }

  if (!Object.hasOwn(fields, "buildKind") || !Object.hasOwn(fields, "control"))
    throw new TypeError("Production worker result requires a targeted buildKind and control");

  const control = snapshotTargetedControl(fields.control);
  const version = control.hosting.version;
  const staticBuild = control.kind === "static";
  const buildKind = staticBuild
    ? "production-static-v1"
    : version === 3
      ? "production-server-v3"
      : "production-browser-v" + version;

  if (fields.buildKind !== buildKind)
    throw new TypeError("Project worker buildKind does not match its typed control");

  if (staticBuild) {
    for (const key of ["publicFiles", "serverFiles", "staticFiles"])
      if (!Object.hasOwn(fields, key))
        throw new TypeError("Static worker result must include " + key);
  } else {
    assertMapFields(fields, version);
    if (Object.hasOwn(fields, "staticFiles"))
      throw new TypeError("A non-static worker result must omit staticFiles");
  }

  const publicFiles =
    version !== 1 || staticBuild ? snapshotBlobMap(fields.publicFiles, "publicFiles") : undefined;
  const serverFiles =
    version === 3 || staticBuild ? snapshotBlobMap(fields.serverFiles, "serverFiles") : undefined;
  const staticFiles = staticBuild ? snapshotBlobMap(fields.staticFiles, "staticFiles") : undefined;
  const controlBlob = files.get("/hesperia-build.json");

  if (!controlBlob) throw new TypeError("Production worker build requires /hesperia-build.json");

  const controlType = controlBlob.type;
  const expectedControl = Buffer.from(encodeTargetedControlRecord(control), "utf8");
  const assets = new Map(files);

  assets.delete("/hesperia-build.json");

  const targetedInput = {
    control,
    inventory: {
      hosting: fields.hosting,
      files: assets,
      ...(publicFiles !== undefined ? { publicFiles } : {}),
      ...(serverFiles !== undefined ? { serverFiles } : {}),
      ...(staticFiles !== undefined ? { staticFiles } : {}),
    },
  };

  const [verified, controlBytes] = await Promise.all([
    staticBuild
      ? validateTargetedStaticCapturedBuild(targetedInput)
      : validateTargetedCapturedBuild(targetedInput),
    controlBlob.arrayBuffer(),
  ]);

  if (!expectedControl.equals(Buffer.from(controlBytes)))
    throw new TypeError("Project worker control Blob does not match its typed control");

  const capturedFiles = new Map(
    [...files.keys()].map(
      (path) =>
        [
          path,
          path === "/hesperia-build.json"
            ? new Blob([expectedControl], { type: controlType })
            : verified.inventory.files.get(path)!,
        ] as const,
    ),
  );

  if (verified.control.kind === "static" && "staticFiles" in verified.inventory)
    return {
      ...metadata,
      files: capturedFiles,
      buildKind: "production-static-v1",
      control: verified.control,
      hosting: verified.control.hosting,
      publicFiles: verified.inventory.publicFiles,
      serverFiles: verified.inventory.serverFiles,
      staticFiles: verified.inventory.staticFiles,
    };

  if (verified.control.kind === "server" && "serverFiles" in verified.inventory)
    return {
      ...metadata,
      files: capturedFiles,
      buildKind: "production-server-v3",
      control: verified.control,
      hosting: verified.control.hosting,
      publicFiles: verified.inventory.publicFiles,
      serverFiles: verified.inventory.serverFiles,
    };

  if (isBrowserControl(verified.control, 1))
    return {
      ...metadata,
      files: capturedFiles,
      buildKind: "production-browser-v1",
      control: verified.control,
      hosting: verified.control.hosting,
    };

  if (isBrowserControl(verified.control, 2) && "publicFiles" in verified.inventory)
    return {
      ...metadata,
      files: capturedFiles,
      buildKind: "production-browser-v2",
      control: verified.control,
      hosting: verified.control.hosting,
      publicFiles: verified.inventory.publicFiles,
    };

  throw new TypeError("Project worker control and inventory variants do not match");
}

async function parseBuildValue(
  value: unknown,
  development: boolean,
  expectedRequestId: string,
  productionBuild = false,
): Promise<PreparedBuild> {
  if (!isRecord(value)) throw new TypeError("Project worker build result must be a record");
  assertOnlyKeys(
    value,
    ["kind", "requestId", "build", "developmentUpdate", "developmentSourceCapture"],
    ["kind", "requestId", "build"],
    "Project worker build result",
  );

  if (
    value.kind !== "hesperia-project-build-v1" ||
    value.requestId !== expectedRequestId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      expectedRequestId,
    )
  )
    throw new TypeError("Project worker build result does not match its owned request");

  let developmentUpdate: WorkerDevelopmentUpdateCapture | undefined;

  if (Object.hasOwn(value, "developmentUpdate")) {
    if (!development)
      throw new TypeError("Only a development worker result may carry update state");

    developmentUpdate = snapshotWorkerDevelopmentUpdate(value.developmentUpdate);
  }

  let developmentSourceCapture: DevelopmentBuildSourceCaptureV2 | undefined;

  if (Object.hasOwn(value, "developmentSourceCapture")) {
    if (!development)
      throw new TypeError("Only a development worker result may carry source-capture data");

    developmentSourceCapture = await snapshotDevelopmentBuildSourceCapture(
      value.developmentSourceCapture,
    );
  }

  if (development && !developmentSourceCapture)
    throw new TypeError("A development worker result requires its original source capture");

  const fields = ownBuildFields(value.build);
  const build = await snapshotPreparedBuild(
    {
      ...fields,
      files: hydrateBuildFiles(fields.files, "files", productionBuild),
      ...(Object.hasOwn(fields, "publicFiles")
        ? { publicFiles: hydrateBuildFiles(fields.publicFiles, "publicFiles", productionBuild) }
        : {}),
      ...(Object.hasOwn(fields, "serverFiles")
        ? { serverFiles: hydrateBuildFiles(fields.serverFiles, "serverFiles", productionBuild) }
        : {}),
      ...(Object.hasOwn(fields, "staticFiles")
        ? { staticFiles: hydrateBuildFiles(fields.staticFiles, "staticFiles", productionBuild) }
        : {}),
    },
    development,
  );

  if (developmentUpdate?.definitionsAssociation)
    await verifyWorkerDefinitionsBytes(
      developmentUpdate.definitionsAssociation,
      build as DevelopmentBuild,
    );

  if (development) {
    if (build.buildKind !== undefined)
      throw new TypeError("Development worker result must omit buildKind");

    recordDevelopmentUpdateProvenance(build, { requestId: expectedRequestId });
    const buildProvenance = developmentUpdateProvenance(build);

    if (!buildProvenance || buildProvenance.requestId !== expectedRequestId)
      throw new TypeError("Development worker build could not retain its exact request snapshot");

    if (developmentSourceCapture)
      workerDevelopmentSourceCaptures.set(
        build,
        Object.freeze({
          requestId: expectedRequestId,
          capture: developmentSourceCapture,
          buildProvenance,
        }),
      );

    if (developmentUpdate && buildProvenance.requestId === expectedRequestId)
      workerDevelopmentUpdates.set(
        build,
        Object.freeze({
          requestId: expectedRequestId,
          capture: developmentUpdate,
          buildProvenance,
        }),
      );
  }

  return build;
}

async function encodeBlobMap(
  files: ReadonlyMap<string, Blob>,
  rawBytes = false,
  expectedEntries?: readonly EncodedBlobEntry[],
): Promise<readonly EncodedBlobEntry[]> {
  if (expectedEntries !== undefined) {
    if (!rawBytes)
      throw new TypeError("Currentness comparison requires the original raw body table");
    const actualEntries = [...files];

    if (actualEntries.length !== expectedEntries.length)
      throw new TypeError("Prepared build changed its exact Blob map inventory");

    await Promise.all(
      actualEntries.map(async ([path, blob], index) => {
        const expected = expectedEntries[index];

        if (
          !expected ||
          expected[0] !== path ||
          expected[1] !== blob.type ||
          !(expected[2] instanceof Uint8Array)
        )
          throw new TypeError(`Prepared build changed its exact Blob map entry: ${path}`);

        await assertBlobMatchesBytes(blob, expected[2], `Prepared build Blob ${path}`);
      }),
    );

    return expectedEntries;
  }

  return Promise.all(
    [...files].map(
      async ([path, blob]) =>
        [
          path,
          blob.type,
          rawBytes
            ? new Uint8Array(await blob.arrayBuffer())
            : Buffer.from(await blob.arrayBuffer()).toString("base64"),
        ] as const,
    ),
  );
}

async function assertBlobMatchesBytes(
  blob: Blob,
  expectedBytes: Uint8Array,
  label: string,
  expectedSha256?: string,
): Promise<void> {
  const reader = blob.stream().getReader();
  const hasher = new Bun.CryptoHasher("sha256");
  let offset = 0;

  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;

      if (offset + chunk.byteLength > expectedBytes.byteLength)
        throw new TypeError(`${label} grew beyond its sealed first-frame body`);

      for (let index = 0; index < chunk.byteLength; index++)
        if (chunk[index] !== expectedBytes[offset + index])
          throw new TypeError(`${label} changed after its first-frame body seal`);

      hasher.update(chunk);
      offset += chunk.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  if (
    offset !== expectedBytes.byteLength ||
    (expectedSha256 !== undefined && hasher.digest("hex") !== expectedSha256)
  )
    throw new TypeError(`${label} changed after its first-frame body seal`);
}

function sameDevelopmentWireValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === "number" && typeof right === "number") return left === right;

  if (left instanceof Uint8Array || right instanceof Uint8Array) {
    if (
      !(left instanceof Uint8Array) ||
      !(right instanceof Uint8Array) ||
      left.byteLength !== right.byteLength
    )
      return false;
    for (let index = 0; index < left.byteLength; index++)
      if (left[index] !== right[index]) return false;
    return true;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => sameDevelopmentWireValue(item, right[index]));
  }

  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (
    leftKeys.length !== rightKeys.length ||
    leftKeys.some((key, index) => key !== rightKeys[index])
  )
    return false;

  return leftKeys.every((key) => {
    const leftField = Object.getOwnPropertyDescriptor(left, key);
    const rightField = Object.getOwnPropertyDescriptor(right, key);
    return Boolean(
      leftField &&
      rightField &&
      "value" in leftField &&
      "value" in rightField &&
      sameDevelopmentWireValue(leftField.value, rightField.value),
    );
  });
}

/**
 * Snapshot one worker result before reading bytes, then encode only its selected maps.
 * Production controls and captured bytes use hosting's canonical validation.
 * Original Blob and digest failures retain their asynchronous rejection.
 * @param build - The completed prepared result and its exact control and byte maps.
 * @param development - The requested build mode, which must match the result.
 * @returns The corresponding prepared variant with its selected worker-wire Blob encoding.
 * @throws TypeError through rejection for missing, crossed or corrupt build fields.
 */
export async function encodePreparedBuild(
  build: PreparedBuild,
  development: boolean,
  requestId: string,
  rawBytes = false,
  expectedEncodedBuild?: EncodedWorkerBuildResult,
): Promise<EncodedWorkerBuildResult> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(requestId))
    throw new TypeError("Project worker build requires its exact request identity");

  if (
    expectedEncodedBuild !== undefined &&
    (!rawBytes ||
      expectedEncodedBuild.kind !== "hesperia-project-build-v1" ||
      expectedEncodedBuild.requestId !== requestId)
  )
    throw new TypeError(
      "Prepared build currentness comparison crossed its original raw-byte frame",
    );

  const snapshot = await snapshotPreparedBuild(build, development);
  const expectedBuild = expectedEncodedBuild?.build;
  const [files, publicFiles, serverFiles, staticFiles] = await Promise.all([
    encodeBlobMap(snapshot.files, rawBytes, expectedBuild?.files),
    "publicFiles" in snapshot
      ? encodeBlobMap(snapshot.publicFiles, rawBytes, expectedBuild?.publicFiles)
      : undefined,
    "serverFiles" in snapshot
      ? encodeBlobMap(snapshot.serverFiles, rawBytes, expectedBuild?.serverFiles)
      : undefined,
    "staticFiles" in snapshot
      ? encodeBlobMap(snapshot.staticFiles, rawBytes, expectedBuild?.staticFiles)
      : undefined,
  ]);

  const encodedBuild = {
    ...snapshot,
    files,
    ...(publicFiles !== undefined ? { publicFiles } : {}),
    ...(serverFiles !== undefined ? { serverFiles } : {}),
    ...(staticFiles !== undefined ? { staticFiles } : {}),
  } as EncodedPreparedBuild;
  let developmentUpdate: EncodedWorkerBuildResult["developmentUpdate"];
  let developmentSourceCapture: EncodedDevelopmentBuildSourceCaptureV2 | undefined;

  if (development) {
    const preparation =
      expectedEncodedBuild && isDevelopmentBuild(build)
        ? currentBrowserPreparation(build)
        : undefined;

    if (
      expectedEncodedBuild &&
      (!preparation ||
        preparation.input.requestId !== requestId ||
        preparation.preparedFrame.result !== expectedEncodedBuild)
    )
      throw new TypeError("Browser build comparison lost its original worker preparation");

    const sourceCapture = preparation
      ? preparation.sourceCapture
      : developmentBuildSourceCapture(build as DevelopmentBuild);

    if (!sourceCapture)
      throw new TypeError("Development worker build has no exact source-capture association");

    const expectedSourceCapture = expectedEncodedBuild?.developmentSourceCapture;
    const originalInputWitness = snapshotDevelopmentOriginalInputWitness(
      sourceCapture.originalInputWitness,
    );

    if (
      expectedEncodedBuild &&
      (!expectedSourceCapture ||
        expectedSourceCapture.version !== 2 ||
        !sameDevelopmentWireValue(originalInputWitness, expectedSourceCapture.originalInputWitness))
    )
      throw new TypeError("Development original-input witness changed after the first frame");

    const expectedPluginFiles = expectedSourceCapture?.pluginFiles;

    if (
      expectedEncodedBuild &&
      (!expectedSourceCapture || expectedPluginFiles?.length !== sourceCapture.pluginFiles.length)
    )
      throw new TypeError(
        "Development source capture changed its exact first-frame file inventory",
      );

    const pluginFiles = await Promise.all(
      sourceCapture.pluginFiles.map(async (file, index) => {
        const expected = expectedPluginFiles?.[index];

        if (expectedEncodedBuild) {
          if (
            !expected ||
            expected.filename !== file.filename ||
            expected.digest !== file.digest ||
            !(expected.bytesBase64 instanceof Uint8Array)
          )
            throw new TypeError(
              `Development source capture changed its exact first-frame entry: ${file.filename}`,
            );
          await assertBlobMatchesBytes(
            file.blob,
            expected.bytesBase64,
            `Captured plugin ${file.filename}`,
            file.digest.slice("sha256-".length),
          );
          return expected;
        }

        const bytes = Buffer.from(await file.blob.arrayBuffer());
        const digest = `sha256-${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;

        if (digest !== file.digest)
          throw new TypeError(
            `Captured plugin bytes changed before worker transfer: ${file.filename}`,
          );

        return Object.freeze({
          filename: file.filename,
          digest,
          bytesBase64: rawBytes ? new Uint8Array(bytes) : bytes.toString("base64"),
        });
      }),
    );

    developmentSourceCapture = Object.freeze({
      version: 2,
      configuration: encodeProjectConfigurationSourceEvidence(
        sourceCapture.configuration,
        rawBytes,
        expectedSourceCapture?.configuration,
      ),
      pluginCaptureDigest: sourceCapture.pluginCaptureDigest,
      pluginCaptureUses: snapshotPluginCaptureUses(sourceCapture.pluginCaptureUses),
      pluginFiles: Object.freeze(pluginFiles),
      originalInputWitness,
    });

    const update = preparation
      ? preparation.update?.capture
      : developmentUpdateCapture(build as DevelopmentBuild);

    if (update?.kind === "reload-only") {
      let staticProjectPolicy: CheckedStaticProjectPolicy | undefined;

      if (update.staticProjectPolicy) {
        try {
          staticProjectPolicy = snapshotWorkerStaticProjectPolicy(update.staticProjectPolicy);
        } catch {
          staticProjectPolicy = undefined;
        }
      }

      const updateFields = ownDataFields(update, "Local development update result");
      const definitionsAssociation = Object.hasOwn(updateFields, "definitionsAssociation")
        ? snapshotWorkerDefinitionsAssociation(updateFields.definitionsAssociation)
        : undefined;

      if (definitionsAssociation)
        await verifyWorkerDefinitionsBytes(definitionsAssociation, snapshot as DevelopmentBuild);

      if (
        definitionsAssociation &&
        !preparation &&
        developmentUpdateCapture(build as DevelopmentBuild) !== update
      )
        throw new TypeError(
          "Development definitions association lost its exact source-build capture",
        );

      developmentUpdate = {
        kind: "reload-only",
        reason: update.reason,
        ...(staticProjectPolicy ? { staticProjectPolicy } : {}),
        ...(definitionsAssociation ? { definitionsAssociation } : {}),
      };
    }

    if (preparation && currentBrowserPreparation(preparation.input.build) !== preparation)
      throw new TypeError("Browser build lost its exact worker preparation during encoding");
  }

  return {
    kind: "hesperia-project-build-v1",
    requestId,
    build: encodedBuild,
    ...(developmentUpdate ? { developmentUpdate } : {}),
    ...(developmentSourceCapture ? { developmentSourceCapture } : {}),
  };
}

/** @internal Prepare one production result without base64 or eager file copies. */
export async function encodeProductionBuildForIpc(build: PreparedBuild, requestId: string) {
  const snapshot = await snapshotPreparedBuild(build, false);
  const bodies = new Map<Blob, string>();
  const encodeFiles = async (files: ReadonlyMap<string, Blob>) => {
    const entries: (readonly [string, string, Blob])[] = [];

    for (const [path, blob] of files) {
      if (!bodies.has(blob)) {
        const hasher = new Bun.CryptoHasher("sha256");

        for await (const chunk of productionBuildBlobChunks(blob)) hasher.update(chunk);

        bodies.set(blob, hasher.digest("hex"));
      }

      entries.push([path, blob.type, blob]);
    }

    return entries;
  };

  const value = {
    kind: "hesperia-project-build-v1",
    requestId,
    build: {
      ...snapshot,
      files: await encodeFiles(snapshot.files),
      ...("publicFiles" in snapshot
        ? { publicFiles: await encodeFiles(snapshot.publicFiles) }
        : {}),
      ...("serverFiles" in snapshot
        ? { serverFiles: await encodeFiles(snapshot.serverFiles) }
        : {}),
      ...("staticFiles" in snapshot
        ? { staticFiles: await encodeFiles(snapshot.staticFiles) }
        : {}),
    },
  };

  return { value, bodies };
}

function hydrateBuildFiles(
  value: unknown,
  label: string,
  productionBuild: boolean,
): ReadonlyMap<string, Blob> {
  if (!productionBuild) return hydrateBlobMap(encodedEntries(value, label));
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);

  const files = new Map<string, Blob>();

  for (const [index, entry] of value.entries()) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string" ||
      !(entry[2] instanceof Blob) ||
      !receivedProductionBuildBlobs.has(entry[2])
    )
      throw new TypeError(
        `${label}[${index}] must contain a path, content type, and sealed build bytes`,
      );

    if (files.has(entry[0])) throw new TypeError(`${label} contains duplicate path ${entry[0]}`);

    files.set(entry[0], entry[2].slice(0, entry[2].size, entry[1]));
  }

  return files;
}

function hydrateBlobMap(entries: readonly EncodedBlobEntry[]): ReadonlyMap<string, Blob> {
  return new Map(
    entries.map(([path, contentType, encodedBytes]) => [
      path,
      new Blob(
        [
          new Uint8Array(
            typeof encodedBytes === "string" ? Buffer.from(encodedBytes, "base64") : encodedBytes,
          ).buffer,
        ],
        { type: contentType },
      ),
    ]),
  );
}

function parseProductionProjectWorkerError(value: unknown): Error {
  const fields = workerFrameFields(
    value,
    ["name", "message"],
    ["diagnostics", "watch"],
    "Production project worker error",
  );
  const name = fields.get("name");
  const message = fields.get("message");

  if (typeof name !== "string" || typeof message !== "string")
    throw new TypeError("Production project worker error name and message must be strings");

  const diagnostics = fields.has("diagnostics")
    ? parseProjectDiagnostics(fields.get("diagnostics"))
    : undefined;

  if (name === "ProjectError") {
    const watch = fields.has("watch") ? parseErrorWatch(fields.get("watch")) : undefined;

    return new ProjectError(message, diagnostics, watch === undefined ? undefined : { watch });
  }

  if (fields.has("watch"))
    throw new TypeError("Only a production ProjectError may carry a watch inventory");

  return new Error(message);
}

/** Run one project revision in a fresh project-root Bun process. */
export async function runProjectWorker(
  root: string,
  request:
    | { readonly kind: "check" | "check-command" | "check-lint-selection" }
    | {
        readonly kind: "build";
        readonly development: boolean;
        readonly requestId: string;
        readonly adapter?: CloudflareAdapterBuildInputV1;
      }
    | { readonly kind: "editor"; readonly sources: readonly (readonly [string, string])[] },
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();

  const launcher = await createProjectWorkerLauncher(import.meta.url);
  signal?.throwIfAborted();
  const selectedWorker = await selectProjectWorker(request);
  signal?.throwIfAborted();
  const productionRequest =
    request.kind === "build" && request.development === false ? request : undefined;
  const spool = productionRequest ? await createDevelopmentWorkerSpool() : undefined;
  let child: Awaited<ReturnType<typeof launcher.spawn>>;
  let ipc: Awaited<ReturnType<typeof launcher.spawnDevelopment>>["ipc"] | undefined;

  try {
    if (productionRequest) {
      const launched = await launcher.spawnDevelopment(resolve(root), signal);

      child = launched.child;
      ipc = launched.ipc;
    } else child = await launcher.spawn(resolve(root), signal);
  } catch (error) {
    try {
      await spool?.cleanup();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Project worker launch and spool cleanup failed", {
        cause: error,
      });
    }

    throw error;
  }

  const retirementFailures: unknown[] = [];
  let stopRequested = false;
  let abortedOpenProductionChannel = false;
  const stop = (fromAbort: boolean) => {
    if (stopRequested) return;
    const interruptsProduction = fromAbort && ipc?.isOpen() === true;

    try {
      child.kill();
      stopRequested = true;
      abortedOpenProductionChannel = interruptsProduction;
    } catch (error) {
      retirementFailures.push(error);
    }
  };
  const abort = () => stop(true);
  const exit = Promise.resolve().then(() => child.exited);
  const stdout = Promise.resolve().then(() =>
    ipc ? readWorkerDiagnosticTail(child.stdout) : new Response(child.stdout).text(),
  );
  const stderr = Promise.resolve().then(() =>
    ipc ? readWorkerDiagnosticTail(child.stderr) : new Response(child.stderr).text(),
  );
  const retirement = Promise.allSettled([exit, stdout, stderr, ipc?.disconnected]);
  let productionWork: Promise<PromiseSettledResult<unknown>[]> | undefined;
  let completed = false;
  let operationFailed = false;
  let operationFailure: unknown;
  let value: unknown;

  try {
    signal?.addEventListener("abort", abort, { once: true });
    signal?.throwIfAborted();

    const input = (async () => {
      child.stdin.write(
        JSON.stringify({
          ...request,
          selectedWorkerUrl: selectedWorker.url,
          workerProfile: selectedWorker.profile,
        }),
      );

      return child.stdin.end();
    })();
    const response =
      productionRequest && ipc
        ? readDevelopmentWorkerIpcFrame(
            productionRequest.requestId,
            0,
            ipc.receiveFrame,
            ipc.send,
            spool,
            "worker",
            undefined,
            true,
          )
        : undefined;

    if (response) productionWork = Promise.allSettled([input, response]);

    const [, code, stdoutText, stderrText, frame] = await Promise.all([
      input,
      exit,
      stdout,
      stderr,
      response,
      ipc?.disconnected,
    ]);
    completed = true;

    signal?.throwIfAborted();

    let valueFromWorker: unknown;

    if (productionRequest) {
      if (frame === undefined)
        throw new Error(
          `Project worker returned no production result (exit ${code}): ${stderrText || stdoutText}`,
        );

      if (!isRecord(frame) || typeof frame.ok !== "boolean")
        throw new TypeError("Production project worker response is invalid");

      workerFrameFields(
        frame,
        frame.ok ? ["ok", "workerUrl", "value"] : ["ok", "error"],
        frame.ok ? [] : ["workerUrl"],
        "production project worker response",
      );
      valueFromWorker = frame;
    } else {
      const line = stdoutText.split(/\r?\n/u).findLast((item) => item.startsWith(PREFIX));

      if (!line)
        throw new Error(
          `Project worker returned no result (exit ${code}): ${stderrText || stdoutText}`,
        );

      valueFromWorker = JSON.parse(line.slice(PREFIX.length));
    }

    const result = valueFromWorker as {
      readonly ok: boolean;
      readonly workerUrl?: unknown;
      readonly value?: unknown;
      readonly error?: {
        readonly name: string;
        readonly message: string;
        readonly diagnostics?: ProjectError["diagnostics"];
        readonly watch?: unknown;
      };
    };

    if (result.workerUrl !== selectedWorker.url)
      throw new Error("Project worker did not return from its exact selected package URL");

    if (!result.ok) {
      if (productionRequest) throw parseProductionProjectWorkerError(result.error);
      const error = result.error;

      if (error?.name === "ProjectError") {
        const watch = error.watch === undefined ? undefined : parseErrorWatch(error.watch);

        throw new ProjectError(
          error.message,
          error.diagnostics,
          watch === undefined ? undefined : { watch },
        );
      }

      throw new Error(error?.message ?? `Project worker exited ${code}`);
    }

    if (code !== 0) throw new Error(`Project worker exited ${code}: ${stderrText}`);

    value = result.value;
  } catch (error) {
    operationFailed = true;
    operationFailure = signal?.aborted ? signal.reason : error;
  } finally {
    try {
      signal?.removeEventListener("abort", abort);
    } catch (error) {
      retirementFailures.push(error);
    }

    if (!completed) stop(false);

    const retired = await retirement;
    const [inputOutcome, responseOutcome] = (await productionWork) ?? [];
    const interruptedResponse =
      abortedOpenProductionChannel &&
      signal?.aborted &&
      Object.is(operationFailure, signal.reason) &&
      responseOutcome?.status === "rejected" &&
      (responseOutcome.reason instanceof IncompleteProductionWorkerResponse ||
        ipc?.isClosedSendRefusal(responseOutcome.reason) === true);

    for (const outcome of [
      ...retired,
      inputOutcome,
      interruptedResponse ? undefined : responseOutcome,
    ])
      if (
        outcome?.status === "rejected" &&
        (!operationFailed || !Object.is(outcome.reason, operationFailure)) &&
        !retirementFailures.includes(outcome.reason)
      )
        retirementFailures.push(outcome.reason);

    if (ipc) {
      try {
        ipc.retireAfterChildExit();
      } catch (error) {
        if (!Object.is(error, operationFailure) && !retirementFailures.includes(error))
          retirementFailures.push(error);
      }
    }

    if (spool) {
      try {
        await spool.cleanup();
      } catch (error) {
        retirementFailures.push(error);
      }
    }
  }

  if (!operationFailed && productionRequest && signal?.aborted) {
    operationFailed = true;
    operationFailure = signal.reason;
  }

  if (operationFailed && retirementFailures.length)
    throw new AggregateError(
      [operationFailure, ...retirementFailures],
      "Project worker operation and retirement failed",
      {
        cause: operationFailure,
      },
    );

  if (operationFailed) throw operationFailure;

  if (retirementFailures.length)
    throw new AggregateError(retirementFailures, "Project worker retirement failed");

  return value;
}

export type DevelopmentProjectWorkerResultV1 =
  | { readonly kind: "browser"; readonly build: DevelopmentBuild }
  | DevelopmentBrowserWorkerFinalizedResultV1
  | {
      readonly kind: "server";
      readonly build: DevelopmentSsrBuildResultV1;
      readonly selection: MainIssuedDevelopmentSsrSelectionV1;
      readonly lease: DevelopmentProjectWorkerLeaseV1;
    };

export interface DevelopmentProjectWorkerLeaseV1 {
  finish(mode: "handoff" | "cancel"): Promise<void>;
}

const developmentProjectWorkerLeases = new WeakMap<object, DevelopmentProjectWorkerLeaseV1>();
const developmentBrowserWorkerFinalizations = new WeakMap<
  object,
  {
    readonly finalization: DevelopmentBrowserWorkerFinalizationV1;
    readonly preparationState: DevelopmentBrowserWorkerPreparationState;
    readonly buildProvenance: NonNullable<ReturnType<typeof developmentUpdateProvenance>>;
    readonly sourceCapture: NonNullable<ReturnType<typeof developmentWorkerSourceCapture>>;
    readonly update: ReturnType<typeof developmentWorkerUpdateCapture>;
  }
>();
const developmentBrowserWorkerPreparations = new WeakMap<
  object,
  DevelopmentBrowserWorkerPreparationState
>();

async function readWorkerDiagnosticTail(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let tail = "";

  try {
    for (;;) {
      const next = await reader.read();

      if (next.done) return (tail + decoder.decode()).slice(-DEVELOPMENT_IPC_CONTROL_LIMIT);

      tail = (tail + decoder.decode(next.value, { stream: true })).slice(
        -DEVELOPMENT_IPC_CONTROL_LIMIT,
      );
    }
  } finally {
    reader.releaseLock();
  }
}

async function drainDevelopmentWorkerDiagnostics(
  stream: ReadableStream<Uint8Array>,
): Promise<void> {
  const reader = stream.getReader();

  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

function awaitDevelopmentSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  label: string,
): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error(label));

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason ?? new Error(label));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

/** @internal Read a worker-finalized browser association only from its exact post-retirement result object. */
export function developmentBrowserWorkerFinalization(
  result: unknown,
): DevelopmentBrowserWorkerFinalizationV1 | undefined {
  if (!((typeof result === "object" && result !== null) || typeof result === "function"))
    return undefined;

  const binding = developmentBrowserWorkerFinalizations.get(result as object);
  const candidate = result as Partial<DevelopmentBrowserWorkerFinalizedResultV1>;

  return binding &&
    binding.finalization.result === result &&
    binding.preparationState.sealed &&
    !binding.preparationState.revoked &&
    binding.preparationState.finalization === binding.finalization &&
    binding.preparationState.hostArtifactsBundle ===
      binding.finalization.result.hostArtifactsBundle &&
    binding.finalization.budget.signal === binding.preparationState.deadlineSignal &&
    candidate.kind === "browser-worker-finalized" &&
    candidate.build === binding.finalization.result.build &&
    candidate.attempt === binding.finalization.result.attempt &&
    candidate.requestId === binding.finalization.result.requestId &&
    candidate.preparedFrameDigest ===
      developmentBrowserPreparedFrameDigest(binding.finalization.preparedFrame) &&
    candidate.finalizationFrameDigest ===
      developmentTransportValueDigest(binding.finalization.finalizationFrame) &&
    developmentUpdateProvenance(binding.finalization.result.build) === binding.buildProvenance &&
    developmentWorkerSourceCapture(binding.finalization.result.build) === binding.sourceCapture &&
    developmentWorkerUpdateCapture(binding.finalization.result.build) === binding.update
    ? binding.finalization
    : undefined;
}

function currentBrowserPreparation(
  build: DevelopmentBuild,
): DevelopmentBrowserWorkerPreparationState | undefined {
  const state = developmentBrowserWorkerPreparations.get(build);
  if (!state || state.revoked || state.input.build !== build) return undefined;

  const current =
    state.input.requestId === state.preparedFrame.requestId &&
    state.input.requestId === state.input.preparation.requestId &&
    state.input.requestId === state.input.preparation.assetAttemptId &&
    state.input.attempt.kind === "worker" &&
    ownDataFields(state.input.attempt.owner, "Development browser worker owner").requestId ===
      state.input.requestId &&
    state.preparedFrame.preparation === state.input.preparation &&
    state.preparedFrameDigest === developmentBrowserPreparedFrameDigest(state.preparedFrame) &&
    developmentUpdateProvenance(build) === state.buildProvenance &&
    developmentWorkerSourceCapture(build) === state.sourceCapture &&
    developmentWorkerUpdateCapture(build) === state.update;

  if (!current) {
    state.revoked = true;
    return undefined;
  }

  return state;
}

/** @internal Read the exact main-issued preparation input for its hydrated worker build. */
export function readDevelopmentWorkerBrowserPreparation(
  build: DevelopmentBuild,
): DevelopmentBrowserPreparedInputV1 | undefined {
  const state = currentBrowserPreparation(build);

  if (!state) return undefined;

  if (
    !state.sealed &&
    (state.input.signal?.aborted || state.deadlineSignal?.aborted || state.transportSignal.aborted)
  ) {
    state.revoked = true;
    return undefined;
  }

  if (state.sealed) {
    const finalization = state.finalization;
    if (
      !finalization ||
      !state.hostArtifactsBundle ||
      finalization.result.build !== build ||
      finalization.result.preparation !== state.input.preparation ||
      finalization.result.hostArtifactsBundle !== state.hostArtifactsBundle ||
      finalization.preparedFrame !== state.preparedFrame ||
      finalization.result.preparedFrameDigest !== state.preparedFrameDigest ||
      finalization.result.finalizationFrameDigest !==
        developmentTransportValueDigest(finalization.finalizationFrame) ||
      developmentBrowserWorkerFinalization(finalization.result) !== finalization
    ) {
      state.revoked = true;
      return undefined;
    }
  }

  return state.input;
}

export function takeDevelopmentProjectWorkerLease(
  error: unknown,
): DevelopmentProjectWorkerLeaseV1 | undefined {
  if (!((typeof error === "object" && error !== null) || typeof error === "function"))
    return undefined;
  const lease = developmentProjectWorkerLeases.get(error as object);
  developmentProjectWorkerLeases.delete(error as object);
  return lease;
}

type DevelopmentWorkerStop = "controller" | "operation" | "finalization-deadline" | "ipc-failure";

type DevelopmentWorkerObservation =
  | { readonly phase: "worker-spawn" | "worker-prepared-frame"; readonly workerPid: number }
  | {
      readonly phase: "worker-stop";
      readonly workerPid: number;
      readonly stop: DevelopmentWorkerStop;
    }
  | {
      readonly phase: "worker-joined";
      readonly workerPid: number;
      readonly stop: DevelopmentWorkerStop | null;
      readonly exitCode: number | null;
      readonly signal: "SIGTERM" | "other" | null;
      readonly ownerKillRequested: boolean;
      readonly stdout: "fulfilled" | "rejected";
      readonly stderr: "fulfilled" | "rejected";
      readonly ipcDisconnected: boolean;
    };

type DevelopmentWorkerCancellationObservation =
  | {
      readonly phase: "kill";
      readonly ownerAbort: boolean;
      readonly ipcOpenBeforeTransportAbort: boolean | undefined;
      readonly ipcOpenAtKill: boolean;
      readonly childExitedAtKill: boolean;
      readonly statusPublishedAtKill: boolean;
      readonly killedBeforeKill: boolean;
      readonly canAttributeKill: boolean;
      readonly receivePending: boolean;
      readonly capturedRead: boolean;
      readonly killedAfterKill: boolean;
      readonly ownerKillRequested: boolean;
    }
  | {
      readonly phase: "missing-read";
      readonly kind: "body-chunk" | "metadata-seal";
      readonly requestMatches: boolean;
      readonly frameMatches: boolean;
      readonly sameRead: boolean;
      readonly signalAborted: boolean;
      readonly frameState: ReturnType<DevelopmentProjectWorkerIpcV1["frameStateAfter"]>;
    };

export async function runDevelopmentProjectWorker(
  root: string,
  requestId: string,
  continueWithSelection: (
    frame: DevelopmentSsrPreparedFrameV1,
    attempt: MainIssuedDevelopmentSsrSelectionV1["attempt"],
  ) => Promise<{
    readonly selection: MainIssuedDevelopmentSsrSelectionV1;
    readonly continuation: DevelopmentSsrContinuationFrameV1;
  }>,
  signal?: AbortSignal,
  onPluginWatch?: (watch: PluginWatch) => Promise<void>,
  prepareManagedBrowser?: (
    input: DevelopmentBrowserPreparedInputV1,
  ) => Promise<DevelopmentBrowserPreparedOutputV1>,
  onBodyChunkPending?: DevelopmentWorkerBodyChunkObserver,
  onMetadataSealPending?: DevelopmentWorkerMetadataSealObserver,
  observeLifecycle?: (event: DevelopmentWorkerObservation) => void,
  observeCancellation?: (event: DevelopmentWorkerCancellationObservation) => void,
): Promise<DevelopmentProjectWorkerResultV1> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(requestId))
    throw new TypeError("Development project worker requires its exact request identity");

  signal?.throwIfAborted();
  const launcher = await createProjectWorkerLauncher(import.meta.url);
  signal?.throwIfAborted();
  const selectedWorker = await selectProjectWorker({ kind: "development" });
  signal?.throwIfAborted();
  const spool = await createDevelopmentWorkerSpool();
  const bodyTable = createDevelopmentWorkerIpcBodyTable();
  let launched: Awaited<ReturnType<typeof launcher.spawnDevelopment>>;
  const observe =
    observeLifecycle &&
    ((event: DevelopmentWorkerObservation) => {
      try {
        observeLifecycle(event);
      } catch {
        // Observation cannot change the work or its retirement.
      }
    });
  const reportCancellation =
    observeCancellation &&
    ((event: DevelopmentWorkerCancellationObservation) => {
      try {
        observeCancellation(event);
      } catch {
        // Observation cannot change the work or its retirement.
      }
    });
  let firstStop: DevelopmentWorkerStop | null = null;
  const observeStop =
    observe &&
    ((stop: DevelopmentWorkerStop, workerPid: number) => {
      if (firstStop !== null) return;
      firstStop = stop;
      observe({ phase: "worker-stop", workerPid, stop });
    });

  try {
    launched = await launcher.spawnDevelopment(
      resolve(root),
      signal,
      observeStop ? (pid) => observeStop("ipc-failure", pid) : undefined,
    );
  } catch (error) {
    try {
      await spool.cleanup();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        "Development worker launch and spool cleanup failed",
        { cause: error },
      );
    }

    throw error;
  }

  const { child, ipc } = launched;

  observe?.({ phase: "worker-spawn", workerPid: child.pid });

  const transportAbortController = new AbortController();
  const owner = Object.freeze({ requestId, workerURL: selectedWorker.url });
  const attempt: MainIssuedDevelopmentSsrSelectionV1["attempt"] = Object.freeze({
    kind: "worker",
    owner,
    child,
  });
  const exit = child.exited;
  let childExited = false;
  void exit.then(
    () => {
      childExited = true;
      transportAbortController.abort(new Error("Development project worker retired"));
    },
    (error) => transportAbortController.abort(error),
  );
  const stdout = drainDevelopmentWorkerDiagnostics(child.stdout);
  const stderr = drainDevelopmentWorkerDiagnostics(child.stderr);
  const retirementFailures: unknown[] = [];
  let inputEnded = false;
  let cancelSent = false;
  let ownerKillRequested = false;
  const ownerTerminatedWorker = (): boolean =>
    ownerKillRequested && child.killed && child.signalCode === "SIGTERM";
  let joinedObserved = false;
  const observeJoin =
    observe &&
    ((
      settled: readonly [
        PromiseSettledResult<number>,
        PromiseSettledResult<unknown>,
        PromiseSettledResult<unknown>,
        PromiseSettledResult<void>,
      ],
    ) => {
      if (joinedObserved) return;
      joinedObserved = true;
      const [status, out, err, disconnected] = settled;
      const signalCode = child.signalCode;

      observe({
        phase: "worker-joined",
        workerPid: child.pid,
        stop: firstStop,
        exitCode: status.status === "fulfilled" ? status.value : null,
        signal: signalCode === "SIGTERM" ? "SIGTERM" : signalCode === null ? null : "other",
        ownerKillRequested,
        stdout: out.status,
        stderr: err.status,
        ipcDisconnected: disconnected.status === "fulfilled",
      });
    });
  let cancelledAfterWatches: number | undefined;
  let cancelledBeforeFirstBody: number | undefined;
  let lastWorkerReceive: Promise<unknown | undefined> | undefined;
  let cancelledChunkRead: Promise<unknown | undefined> | undefined;
  let acknowledgedWatches = 0;
  let cancelTask: Promise<void> | undefined;
  let managedBrowserFinalizationPending = false;
  let lastWatchId = 0;
  let handoffPending = false;
  let operationFailure: unknown;
  let operationFailed = false;
  let output: DevelopmentProjectWorkerResultV1 | undefined;
  let browserPreparedFrame: DevelopmentBrowserPreparedFrameV1 | undefined;
  let browserPreparationState: DevelopmentBrowserWorkerPreparationState | undefined;
  let browserFinalizationFrame: DevelopmentBrowserFinalizeFrameV1 | undefined;
  let workerLease: DevelopmentProjectWorkerLeaseV1 | undefined;
  let workerLeaseFinish: Promise<void> | undefined;
  let nextWorkerFrameId = 0;
  let nextParentFrameId = 0;
  let parentFrameWrite: Promise<void> = Promise.resolve();
  let parentFrameWriteFailed = false;
  let parentFrameWriteFailure: unknown;
  const activeWorkerFrameReads = new Set<Promise<unknown | undefined>>();
  let spoolCleanupStarted = false;
  let spoolCleanupFailure: unknown;
  let spoolCleanupFailureReported = false;
  type BrowserFinalizationDeadline = {
    readonly controller: AbortController;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly relayAbort: () => void;
  };
  let browserFinalizationDeadline: BrowserFinalizationDeadline | undefined;
  let browserFinalizationDeadlineExpired = false;

  const cleanupSpool = async (failures: unknown[]): Promise<void> => {
    if (!spoolCleanupStarted) {
      spoolCleanupStarted = true;

      try {
        await parentFrameWrite;
      } catch (error) {
        failures.push(error);
      }
      if (
        parentFrameWriteFailed &&
        parentFrameWriteFailure !== operationFailure &&
        !failures.includes(parentFrameWriteFailure)
      )
        failures.push(parentFrameWriteFailure);

      const workerReads = await Promise.allSettled(activeWorkerFrameReads);
      for (const outcome of workerReads)
        if (
          outcome.status === "rejected" &&
          outcome.reason !== operationFailure &&
          !failures.includes(outcome.reason)
        )
          failures.push(outcome.reason);

      try {
        ipc.retireAfterChildExit();
      } catch (error) {
        if (error !== operationFailure && !failures.includes(error)) failures.push(error);
      }

      try {
        await spool.cleanup();
      } catch (error) {
        spoolCleanupFailure = error;
      }
    }

    bodyTable.clear();

    if (spoolCleanupFailure !== undefined && !spoolCleanupFailureReported) {
      spoolCleanupFailureReported = true;
      failures.push(spoolCleanupFailure);
    }
  };

  const stopBrowserFinalizationDeadline = (expected?: BrowserFinalizationDeadline): void => {
    const deadline = browserFinalizationDeadline;
    if (!deadline || (expected !== undefined && deadline !== expected)) return;
    clearTimeout(deadline.timer);
    signal?.removeEventListener("abort", deadline.relayAbort);
    browserFinalizationDeadline = undefined;
  };

  const startBrowserFinalizationDeadline = (): AbortSignal => {
    if (browserFinalizationDeadline) return browserFinalizationDeadline.controller.signal;
    const controller = new AbortController();
    const relayAbort = (): void => {
      controller.abort(signal?.reason ?? new Error("Managed browser finalization was cancelled"));
    };
    signal?.addEventListener("abort", relayAbort, { once: true });
    if (signal?.aborted) relayAbort();
    const timer = setTimeout(() => {
      const error = new Error("Managed browser finalization exceeded its 60-second deadline");
      browserFinalizationDeadlineExpired = true;

      if (!controller.signal.aborted || !childExited) retirementFailures.push(error);

      controller.abort(error);
      if (childExited) return;
      observeStop?.("finalization-deadline", child.pid);
      transportAbortController.abort(error);

      try {
        child.kill();
      } catch (error) {
        retirementFailures.push(error);
      }
    }, DEVELOPMENT_BROWSER_FINALIZATION_DEADLINE_MS);
    browserFinalizationDeadline = { controller, timer, relayAbort };
    return controller.signal;
  };

  const writeFrame = (frame: unknown): Promise<void> => {
    const frameId = nextParentFrameId++;
    const task = parentFrameWrite.then(() =>
      writeDevelopmentWorkerIpcFrame(
        requestId,
        frameId,
        frame,
        ipc.send,
        ipc.receiveAcknowledgement,
        spool,
        "parent",
        bodyTable,
      ),
    );
    parentFrameWrite = task.catch((error) => {
      if (!parentFrameWriteFailed) {
        parentFrameWriteFailed = true;
        parentFrameWriteFailure = error;
      }
    });
    return task;
  };

  const endInput = async (): Promise<void> => {
    if (inputEnded) return;
    inputEnded = true;
    await child.stdin.end();
  };

  const cancel = (): void => {
    if (cancelSent) return;
    cancelSent = true;
    const error = signal?.reason ?? new Error("Development project worker operation was cancelled");
    const ownerAbort =
      signal?.aborted === true &&
      !childExited &&
      !child.killed &&
      child.exitCode === null &&
      child.signalCode === null;
    const ipcOpenBeforeTransportAbort = reportCancellation ? ipc.isOpen() : undefined;
    transportAbortController.abort(error);

    try {
      const betweenFrames = ownerAbort && ipc.frameStateAfter(acknowledgedWatches) === "pending";
      const firstBodyPending =
        ownerAbort &&
        nextWorkerFrameId === acknowledgedWatches &&
        ipc.frameStateAfter(acknowledgedWatches + 1) === "pending";

      const canAttributeKill =
        ownerAbort &&
        !browserFinalizationDeadlineExpired &&
        !childExited &&
        !child.killed &&
        child.exitCode === null &&
        child.signalCode === null &&
        ipc.isOpen() &&
        ipc.frameStateAfter(nextWorkerFrameId) !== "failed";
      const pendingChunkRead =
        canAttributeKill && lastWorkerReceive && Bun.peek.status(lastWorkerReceive) === "pending"
          ? lastWorkerReceive
          : undefined;
      observeStop?.(signal?.aborted ? "controller" : "operation", child.pid);

      const atKill = reportCancellation && {
        ipcOpenAtKill: ipc.isOpen(),
        childExitedAtKill: childExited,
        statusPublishedAtKill: child.exitCode !== null || child.signalCode !== null,
        killedBeforeKill: child.killed,
        receivePending:
          lastWorkerReceive !== undefined && Bun.peek.status(lastWorkerReceive) === "pending",
      };

      child.kill();
      // Bun can publish killed after kill() returns.
      ownerKillRequested = canAttributeKill;

      if (atKill)
        reportCancellation?.({
          phase: "kill",
          ownerAbort,
          ipcOpenBeforeTransportAbort,
          ...atKill,
          canAttributeKill,
          capturedRead: pendingChunkRead !== undefined,
          killedAfterKill: child.killed,
          ownerKillRequested,
        });

      if (betweenFrames) cancelledAfterWatches = acknowledgedWatches;
      if (firstBodyPending) cancelledBeforeFirstBody = acknowledgedWatches + 1;
      if (pendingChunkRead) cancelledChunkRead = pendingChunkRead;
    } catch (killError) {
      retirementFailures.push(killError);
    }
    cancelTask = (async () => {
      try {
        await endInput();
      } catch (error) {
        retirementFailures.push(error);
      }
    })();
  };

  const abort = (): void => {
    cancel();
  };

  const receiveWorkerFrame = (): Promise<unknown | undefined> => {
    const read = ipc.receiveFrame();
    lastWorkerReceive = read;
    return read;
  };

  async function readWorkerTransportFrame(): Promise<unknown | undefined> {
    const task = readDevelopmentWorkerIpcFrame(
      requestId,
      nextWorkerFrameId,
      receiveWorkerFrame,
      ipc.send,
      spool,
      "worker",
      bodyTable,
      false,
      onBodyChunkPending,
      onMetadataSealPending,
    );
    activeWorkerFrameReads.add(task);
    try {
      return await task;
    } catch (error) {
      if (
        reportCancellation &&
        (error instanceof MissingDevelopmentBodyChunk ||
          error instanceof MissingDevelopmentMetadataSeal)
      )
        reportCancellation({
          phase: "missing-read",
          kind: error instanceof MissingDevelopmentBodyChunk ? "body-chunk" : "metadata-seal",
          requestMatches: error.requestId === requestId,
          frameMatches: error.frameId === nextWorkerFrameId,
          sameRead: error.read === cancelledChunkRead,
          signalAborted: signal?.aborted === true,
          frameState: ipc.frameStateAfter(error.frameId + 1),
        });

      if (
        (error instanceof MissingDevelopmentBodyChunk ||
          error instanceof MissingDevelopmentMetadataSeal) &&
        error.requestId === requestId &&
        error.frameId === nextWorkerFrameId &&
        error.read === cancelledChunkRead &&
        signal?.aborted &&
        ipc.frameStateAfter(error.frameId + 1) === "closed"
      ) {
        await exit;
        if (ownerTerminatedWorker()) throw signal.reason;
      }
      throw error;
    } finally {
      activeWorkerFrameReads.delete(task);
    }
  }

  async function readWorkerFrame(allowWatchFrames = true): Promise<unknown | undefined> {
    for (;;) {
      const frame = await readWorkerTransportFrame();
      if (frame === undefined) return undefined;
      nextWorkerFrameId++;

      if (isRecord(frame) && frame.kind === "watch") {
        if (!allowWatchFrames)
          throw new TypeError(
            "Development project worker emitted a watch declaration after final capture",
          );

        const fields = workerFrameFields(
          frame,
          ["kind", "requestId", "watchId", "watch"],
          [],
          "development worker watch frame",
        );
        const watchId = fields.get("watchId");

        if (
          fields.get("requestId") !== requestId ||
          typeof watchId !== "number" ||
          !Number.isSafeInteger(watchId) ||
          watchId !== lastWatchId + 1
        )
          throw new TypeError(
            "Development project worker watch frame crossed its request identity",
          );
        lastWatchId = watchId;

        const watch = parseErrorWatch([fields.get("watch")])[0];

        if (!watch)
          throw new TypeError("Development project worker watch frame has no valid watch record");

        try {
          if (!onPluginWatch)
            throw new Error("The development project worker sent a watch without an owner");
          await onPluginWatch(watch);
        } catch (error) {
          const reason = error instanceof Error ? error.message : error;

          await writeFrame({
            kind: "watch-ack",
            requestId,
            watchId,
            ok: false,
            message: reason === undefined ? "The parent rejected a plugin watch" : String(reason),
          });
          continue;
        }

        await writeFrame({ kind: "watch-ack", requestId, watchId, ok: true });
        acknowledgedWatches++;
        continue;
      }

      return frame;
    }
  }

  async function drainStdout(failures: unknown[] = retirementFailures): Promise<void> {
    try {
      await stdout;
    } catch (error) {
      failures.push(error);
    }
  }

  const createWorkerLease = (): DevelopmentProjectWorkerLeaseV1 => {
    if (workerLease) return workerLease;

    workerLease = Object.freeze({
      finish(mode: "handoff" | "cancel"): Promise<void> {
        if (workerLeaseFinish) return workerLeaseFinish;

        workerLeaseFinish = (async () => {
          const failures: unknown[] = [];

          try {
            await writeFrame({ kind: mode, requestId });
            const acknowledgement = await readWorkerFrame(false);

            if (acknowledgement === undefined)
              throw new Error(
                "Development project worker ended before acknowledging watcher handoff",
              );

            const fields = workerFrameFields(
              acknowledgement,
              ["kind", "requestId", "mode"],
              [],
              "development worker handoff acknowledgement",
            );

            if (
              fields.get("kind") !== "handoff-ack" ||
              fields.get("requestId") !== requestId ||
              fields.get("mode") !== mode
            )
              throw new Error(
                "Development project worker acknowledged a different watcher handoff",
              );
          } catch (error) {
            failures.push(error);
          }

          try {
            await endInput();
          } catch (error) {
            failures.push(error);
          }

          try {
            await drainStdout(failures);
          } catch (error) {
            failures.push(error);
          }

          const settled = await Promise.allSettled([exit, stdout, stderr, ipc.disconnected]);

          observeJoin?.(settled);
          for (const outcome of settled)
            if (outcome.status === "rejected") failures.push(outcome.reason);

          if (settled[0]?.status === "fulfilled" && settled[0].value !== 0)
            failures.push(
              new Error(
                `Development project worker exited ${settled[0].value} after watcher handoff`,
              ),
            );

          await cleanupSpool(failures);

          if (failures.length)
            throw new AggregateError(
              failures,
              "Development project worker watcher handoff and retirement failed",
            );
        })();

        return workerLeaseFinish;
      },
    });

    return workerLease;
  };

  async function finishQueuedCancel(): Promise<void> {
    const failures: unknown[] = [];

    if (cancelTask) await cancelTask;

    try {
      await endInput();
    } catch (error) {
      failures.push(error);
    }

    try {
      await drainStdout();
    } catch (error) {
      failures.push(error);
    }

    const settled = await Promise.allSettled([exit, stdout, stderr, ipc.disconnected]);

    observeJoin?.(settled);
    for (const outcome of settled) if (outcome.status === "rejected") failures.push(outcome.reason);

    if (settled[0]?.status === "fulfilled" && settled[0].value !== 0 && !ownerTerminatedWorker())
      failures.push(
        new Error(`Development project worker exited ${settled[0].value} after cancellation`),
      );

    await cleanupSpool(failures);

    if (failures.length)
      throw new AggregateError(
        failures,
        "Development project worker cancellation and retirement failed",
      );
  }

  const createBrowserWorkerLease = (
    preparedFrame: DevelopmentBrowserPreparedFrameV1,
    build: DevelopmentBuild,
  ) => {
    const preparedFrameDigest = developmentBrowserPreparedFrameDigest(preparedFrame);
    let finishTask: Promise<DevelopmentBrowserWorkerFinalizedResultV1> | undefined;
    let browserLease: {
      finish(
        preparedOutput: DevelopmentBrowserPreparedOutputV1,
      ): Promise<DevelopmentBrowserWorkerFinalizedResultV1>;
    };

    browserLease = Object.freeze({
      finish(
        preparedOutput: DevelopmentBrowserPreparedOutputV1,
      ): Promise<DevelopmentBrowserWorkerFinalizedResultV1> {
        if (finishTask) return finishTask;

        finishTask = (async () => {
          const preparationState = developmentBrowserWorkerPreparations.get(build);
          const browserSignal = browserFinalizationDeadline?.controller.signal;
          if (
            !preparationState ||
            !browserSignal ||
            preparationState.deadlineSignal !== browserSignal ||
            preparationState.revoked ||
            preparationState.browserLease !== browserLease ||
            preparationState.preparedFrame !== preparedFrame ||
            preparationState.preparedFrameDigest !== preparedFrameDigest
          )
            throw new TypeError(
              "Managed browser finalization lost its exact prepared-build reader association",
            );
          assertManagedBrowserHostArtifactsBundle(preparedOutput.hostArtifactsBundle);
          preparationState.hostArtifactsBundle = preparedOutput.hostArtifactsBundle;
          browserSignal.throwIfAborted();

          const finalizeFrame = createDevelopmentBrowserFinalizeFrame(
            requestId,
            preparedFrame.preparation.assetAttemptId,
            preparedFrameDigest,
            preparedOutput.finalizationData,
          );
          browserFinalizationFrame = finalizeFrame;
          await awaitDevelopmentSignal(
            writeFrame(finalizeFrame),
            browserSignal,
            "Managed browser finalization was cancelled",
          );

          const finalized = await awaitDevelopmentSignal(
            readWorkerFrame(false),
            browserSignal,
            "Managed browser finalization was cancelled",
          );

          if (finalized === undefined)
            throw new Error(
              "Development project worker ended before its browser finalization reply",
            );

          throwIfBrowserWorkerFailed(finalized, requestId);

          const validatedFinalized = validateDevelopmentBrowserFinalizedFrame(
            finalized,
            requestId,
            preparedFrame.preparation.assetAttemptId,
            preparedFrameDigest,
            preparedFrame.result,
          );
          const managedOutputObservation = validatedFinalized.managedOutputObservation;

          const observationDigest = validatedFinalized.managedOutputObservationSha256;
          const acknowledgement = {
            kind: "browser-finalize-ack",
            requestId,
            assetAttemptId: preparedFrame.preparation.assetAttemptId,
            preparedFrameDigest,
            ...(observationDigest === undefined
              ? {}
              : { managedOutputObservationSha256: observationDigest }),
          };
          await awaitDevelopmentSignal(
            writeFrame(acknowledgement),
            browserSignal,
            "Managed browser finalization was cancelled",
          );

          const confirmation = await awaitDevelopmentSignal(
            readWorkerFrame(false),
            browserSignal,
            "Managed browser finalization was cancelled",
          );

          if (confirmation === undefined)
            throw new Error(
              "Development project worker ended before acknowledging its browser finalization",
            );

          throwIfBrowserWorkerFailed(confirmation, requestId);

          assertDevelopmentBrowserFinalizationConfirmation(
            confirmation,
            requestId,
            preparedFrame.preparation.assetAttemptId,
            preparedFrameDigest,
            observationDigest,
          );

          browserSignal.throwIfAborted();

          return Object.freeze({
            kind: "browser-worker-finalized" as const,
            requestId,
            attempt,
            preparedFrameDigest,
            finalizationFrameDigest: developmentTransportValueDigest(finalizeFrame),
            build,
            preparation: preparedFrame.preparation,
            hostArtifactsBundle: preparedOutput.hostArtifactsBundle,
            legacyResult: validatedFinalized.legacyResult,
            ...(managedOutputObservation === undefined ? {} : { managedOutputObservation }),
          });
        })();

        return finishTask;
      },
    });

    return browserLease;
  };

  const awaitBrowserHostPreparation = async (
    input: DevelopmentBrowserPreparedInputV1,
  ): Promise<DevelopmentBrowserPreparedOutputV1> => {
    if (!prepareManagedBrowser)
      throw new Error("Managed browser preparation has no main Host constructor owner");

    const preparation = prepareManagedBrowser(input);
    const preparationSignal = input.signal ?? signal;
    if (!preparationSignal) return preparation;
    if (preparationSignal.aborted)
      throw preparationSignal.reason ?? new Error("Managed browser preparation was cancelled");

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () =>
        reject(preparationSignal.reason ?? new Error("Managed browser preparation was cancelled"));
      preparationSignal.addEventListener("abort", onAbort, { once: true });
      if (preparationSignal.aborted) onAbort();
    });

    try {
      return await Promise.race([preparation, aborted]);
    } finally {
      if (onAbort) preparationSignal.removeEventListener("abort", onAbort);
    }
  };

  const initialRequest = {
    kind: "development",
    requestId,
    selectedWorkerUrl: selectedWorker.url,
    workerProfile: selectedWorker.profile,
  };

  try {
    child.stdin.write(`${JSON.stringify(initialRequest)}\n`);
    await child.stdin.flush();
    signal?.addEventListener("abort", abort, { once: true });

    if (signal?.aborted) cancel();

    let frame = await readWorkerFrame().catch(async (error: unknown) => {
      if (
        error instanceof MissingDevelopmentBodyHeader &&
        cancelledBeforeFirstBody === nextWorkerFrameId + 1 &&
        signal?.aborted &&
        ipc.frameStateAfter(cancelledBeforeFirstBody) === "closed"
      ) {
        await exit;

        if (ownerTerminatedWorker()) throw signal.reason;
      }

      throw error;
    });

    if (frame === undefined) {
      if (
        cancelledAfterWatches !== undefined &&
        signal?.aborted &&
        ipc.frameStateAfter(cancelledAfterWatches) === "closed"
      ) {
        await exit;

        if (ownerTerminatedWorker()) throw signal.reason;
      }

      throw new Error("Development project worker returned no framed result");
    }

    const first = workerFrameFields(
      frame,
      ["kind", "requestId"],
      ["frame", "result", "preparation"],
      "development worker response",
    );

    if (first.get("requestId") !== requestId)
      throw new Error("Development project worker response crossed its request identity");

    if (first.get("kind") === "prepared") {
      assertOnlyKeys(
        frame as Record<string, unknown>,
        ["kind", "requestId", "frame"],
        ["kind", "requestId", "frame"],
        "development SSR prepared frame",
      );
      const preparedFrameValue = first.get("frame");
      assertDevelopmentPreparedFrame(preparedFrameValue);
      const preparedFrame = preparedFrameValue;
      const selected = await continueWithSelection(preparedFrame, attempt);

      if (signal?.aborted) {
        cancel();
        throw signal.reason ?? new Error("Development SSR preparation was cancelled");
      }

      if (
        selected.selection.attempt !== attempt ||
        selected.selection.requestId !== requestId ||
        selected.continuation.requestId !== requestId
      )
        throw new Error("The main-issued continuation crossed its original worker request");

      await writeFrame({ kind: "continue", requestId, continuation: selected.continuation });
      frame = await readWorkerFrame();

      if (frame === undefined)
        throw new Error("Development project worker ended before final capture");

      const completionFields = workerFrameFields(
        frame,
        ["kind", "requestId", "result"],
        [],
        "development worker completion",
      );

      if (completionFields.get("requestId") !== requestId)
        throw new Error("Development project worker completion crossed its request identity");

      if (completionFields.get("kind") === "complete") {
        handoffPending = true;
        const lease = createWorkerLease();
        const build = await decodeDevelopmentSsrBuildResult(
          completionFields.get("result"),
          requestId,
        );

        if (
          build.cutDigest !== selected.continuation.cutDigest ||
          build.inputSelectionIdentity !== selected.continuation.inputSelectionIdentity ||
          build.frameDigest !== selected.continuation.frameDigest ||
          build.continuationDigest !== selected.continuation.continuationDigest
        )
          throw new Error(
            "Development SSR completion differs from the exact main-selected continuation",
          );

        output = Object.freeze({ kind: "server", build, selection: selected.selection, lease });
      } else if (completionFields.get("kind") === "failed") {
        throw developmentWorkerError(completionFields.get("result"));
      } else {
        throw new Error("Development project worker returned an unsupported completion frame");
      }
    } else if (first.get("kind") === "browser-prepared") {
      managedBrowserFinalizationPending = true;
      assertDevelopmentBrowserPreparedFrame(frame, requestId);
      observe?.({ phase: "worker-prepared-frame", workerPid: child.pid });

      const preparation = snapshotManagedBrowserPreparation(frame.preparation, requestId);
      const preparedFrame: DevelopmentBrowserPreparedFrameV1 = Object.freeze({
        kind: "browser-prepared",
        requestId,
        preparation,
        result: freezeManagedData(frame.result) as EncodedWorkerBuildResult,
      });
      browserPreparedFrame = preparedFrame;
      const build = await parseBuildValue(preparedFrame.result, true, requestId);

      if (!isDevelopmentBuild(build))
        throw new TypeError("The development worker returned a non-development browser build");

      const buildProvenance = developmentUpdateProvenance(build);
      const sourceCapture = developmentWorkerSourceCapture(build);
      const update = developmentWorkerUpdateCapture(build);

      if (
        !buildProvenance ||
        buildProvenance.requestId !== requestId ||
        !sourceCapture ||
        (update !== undefined &&
          (update.requestId !== requestId || update.buildProvenance !== buildProvenance))
      )
        throw new TypeError(
          "Browser prepared build lost its exact worker source or request association",
        );

      if (developmentBrowserWorkerPreparations.has(build))
        throw new TypeError(
          "Browser prepared build already has a worker-owned preparation association",
        );

      const browserSignal = startBrowserFinalizationDeadline();
      const browserLease = createBrowserWorkerLease(preparedFrame, build);
      const preparationInput: DevelopmentBrowserPreparedInputV1 = Object.freeze({
        requestId,
        preparation,
        build,
        attempt,
        signal: browserSignal,
      });
      const preparationState: DevelopmentBrowserWorkerPreparationState = {
        input: preparationInput,
        preparedFrame,
        preparedFrameDigest: developmentBrowserPreparedFrameDigest(preparedFrame),
        browserLease,
        buildProvenance,
        sourceCapture,
        update,
        transportSignal: transportAbortController.signal,
        deadlineSignal: browserSignal,
        sealed: false,
        revoked: false,
      };
      browserPreparationState = preparationState;
      developmentBrowserWorkerPreparations.set(build, preparationState);

      const preparedOutput = await awaitBrowserHostPreparation(preparationInput);

      browserSignal.throwIfAborted();
      signal?.throwIfAborted();
      const currentEncodedBuild = await encodePreparedBuild(
        build,
        true,
        requestId,
        true,
        preparedFrame.result,
      );

      if (
        developmentUpdateProvenance(build) !== buildProvenance ||
        developmentWorkerSourceCapture(build) !== sourceCapture ||
        developmentWorkerUpdateCapture(build) !== update ||
        !sameDevelopmentWireValue(currentEncodedBuild, preparedFrame.result)
      )
        throw new TypeError(
          "Browser prepared build or source association changed during Host preparation",
        );

      browserSignal.throwIfAborted();
      signal?.throwIfAborted();
      output = await browserLease.finish(preparedOutput);
      managedBrowserFinalizationPending = false;
    } else if (first.get("kind") === "browser-complete") {
      assertOnlyKeys(
        frame as Record<string, unknown>,
        ["kind", "requestId", "result"],
        ["kind", "requestId", "result"],
        "browser worker completion",
      );
      if (first.has("frame") || first.has("preparation"))
        throw new Error("Browser worker completion has unexpected preparation fields");
      const build = await parseBuildValue(first.get("result"), true, requestId);

      if (!isDevelopmentBuild(build))
        throw new TypeError("The development worker returned a non-development browser build");

      output = Object.freeze({ kind: "browser", build });
    } else if (first.get("kind") === "failed") {
      assertOnlyKeys(
        frame as Record<string, unknown>,
        ["kind", "requestId", "result"],
        ["kind", "requestId", "result"],
        "development worker failure frame",
      );
      throw developmentWorkerError(first.get("result"));
    } else {
      throw new Error("Development project worker returned an unsupported first frame");
    }

    if (signal?.aborted && handoffPending) {
      if (cancelTask) await finishQueuedCancel();
      else if (workerLease) await workerLease.finish("cancel");
      handoffPending = false;
      workerLease = undefined;
      throw signal.reason ?? new Error("Development project worker was cancelled");
    }

    if (signal?.aborted)
      throw signal.reason ?? new Error("Development project worker was cancelled");
  } catch (error) {
    operationFailed = true;
    if (browserPreparationState) browserPreparationState.revoked = true;
    operationFailure =
      signal?.aborted && error !== signal.reason
        ? new AggregateError(
            [signal.reason ?? error, error],
            "Development project worker cancellation and operation failed",
            {
              cause: signal.reason ?? error,
            },
          )
        : signal?.aborted
          ? (signal.reason ?? error)
          : error;
    cancel();
  } finally {
    try {
      signal?.removeEventListener("abort", abort);
    } catch (error) {
      retirementFailures.push(error);
    }

    if (!handoffPending && !inputEnded) {
      try {
        await endInput();
      } catch (error) {
        retirementFailures.push(error);
      }
    }

    if (!handoffPending && cancelTask && managedBrowserFinalizationPending) {
      try {
        await finishQueuedCancel();
      } catch (error) {
        retirementFailures.push(error);
      }
    } else if (!handoffPending) {
      if (cancelTask) await cancelTask;

      try {
        await drainStdout();
      } catch (error) {
        retirementFailures.push(error);
      }

      const settled = await Promise.allSettled([exit, stdout, stderr, ipc.disconnected]);

      observeJoin?.(settled);
      for (const outcome of settled)
        if (outcome.status === "rejected") retirementFailures.push(outcome.reason);

      if (!operationFailed && settled[0]?.status === "fulfilled" && settled[0].value !== 0)
        retirementFailures.push(new Error(`Development project worker exited ${settled[0].value}`));

      await cleanupSpool(retirementFailures);
    }
  }

  if (output?.kind === "browser-worker-finalized" && signal?.aborted) {
    operationFailed = true;
    if (browserPreparationState) browserPreparationState.revoked = true;
    operationFailure =
      signal.reason ?? new Error("Development browser worker was cancelled during retirement");
  }

  if (operationFailed) {
    if (browserPreparationState) browserPreparationState.revoked = true;
    stopBrowserFinalizationDeadline();
    const failure = retirementFailures.length
      ? new AggregateError(
          [operationFailure, ...retirementFailures],
          "Development SSR operation and worker retirement failed",
          {
            cause: operationFailure,
          },
        )
      : operationFailure;

    if (
      handoffPending &&
      workerLease &&
      ((typeof failure === "object" && failure !== null) || typeof failure === "function")
    )
      developmentProjectWorkerLeases.set(failure as object, workerLease);

    throw failure;
  }

  if (retirementFailures.length) {
    if (browserPreparationState) browserPreparationState.revoked = true;
    stopBrowserFinalizationDeadline();
    const failure = new AggregateError(
      retirementFailures,
      "Development SSR worker retirement failed",
    );

    if (handoffPending && workerLease) developmentProjectWorkerLeases.set(failure, workerLease);

    throw failure;
  }
  if (!output) {
    if (browserPreparationState) browserPreparationState.revoked = true;
    stopBrowserFinalizationDeadline();
    throw new Error("Development project worker completed without an owned build result");
  }

  if (output.kind === "browser-worker-finalized") {
    try {
      if (!browserPreparedFrame)
        throw new TypeError(
          "Browser worker finalization lost its exact prepared build after retirement",
        );
      if (!browserFinalizationDeadline)
        throw new TypeError("Browser worker finalization lost its actual deadline boundary");
      browserFinalizationDeadline.controller.signal.throwIfAborted();

      const currentEncodedBuild = await awaitDevelopmentSignal(
        encodePreparedBuild(
          output.build,
          true,
          output.requestId,
          true,
          browserPreparedFrame.result,
        ),
        browserFinalizationDeadline.controller.signal,
        "Managed browser finalization was cancelled",
      );

      if (!sameDevelopmentWireValue(currentEncodedBuild, browserPreparedFrame.result))
        throw new TypeError(
          "Browser build bytes or metadata changed during finalization or worker retirement",
        );

      signal?.throwIfAborted();
      browserFinalizationDeadline.controller.signal.throwIfAborted();

      const buildProvenance = developmentUpdateProvenance(output.build);
      const sourceCapture = developmentWorkerSourceCapture(output.build);
      const update = developmentWorkerUpdateCapture(output.build);

      if (
        !buildProvenance ||
        buildProvenance.requestId !== output.requestId ||
        !sourceCapture ||
        (update !== undefined &&
          (update.requestId !== output.requestId || update.buildProvenance !== buildProvenance))
      )
        throw new TypeError(
          "Browser worker finalization lost its hydrated build association after retirement",
        );

      if (!browserFinalizationFrame)
        throw new TypeError("Browser worker finalization lost its exact prepared or late frame");

      if (
        !browserPreparationState ||
        browserPreparationState.revoked ||
        browserPreparationState.preparedFrame !== browserPreparedFrame ||
        browserPreparationState.preparedFrameDigest !== output.preparedFrameDigest ||
        browserPreparationState.input.attempt !== output.attempt ||
        browserPreparationState.hostArtifactsBundle !== output.hostArtifactsBundle ||
        browserPreparationState.deadlineSignal !== browserFinalizationDeadline.controller.signal
      )
        throw new TypeError(
          "Browser finalization lost its exact main preparation or Host bundle association",
        );

      const deadline = browserFinalizationDeadline;
      if (!deadline)
        throw new TypeError("Browser worker finalization lost its original deadline owner");
      const budget = Object.freeze({
        signal: deadline.controller.signal,
        close: (): void => stopBrowserFinalizationDeadline(deadline),
      });
      const finalization: DevelopmentBrowserWorkerFinalizationV1 = Object.freeze({
        result: output,
        preparedFrame: browserPreparedFrame,
        finalizationFrame: browserFinalizationFrame,
        budget,
      });

      developmentBrowserWorkerFinalizations.set(
        output,
        Object.freeze({
          finalization,
          preparationState: browserPreparationState,
          buildProvenance,
          sourceCapture,
          update,
        }),
      );
      browserPreparationState.finalization = finalization;
      browserPreparationState.sealed = true;
    } catch (error) {
      if (browserPreparationState) browserPreparationState.revoked = true;
      stopBrowserFinalizationDeadline();
      throw error;
    }
  }

  return output;
}

function workerFrameFields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): Map<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${label} must be a record`);
  assertOnlyKeys(value, [...required, ...optional], required, label);
  const fields = new Map<string, unknown>();

  for (const key of [...required, ...optional])
    if (Object.hasOwn(value, key)) fields.set(key, value[key]);

  return fields;
}

function sha256Utf8(value: string): string {
  return new Bun.CryptoHasher("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

function developmentTransportValueDigest(value: unknown): string {
  const encoded = encodeDevelopmentTransportValue(value);
  const metadata = measureDevelopmentTransportMetadata(encoded.tree);
  const hasher = new Bun.CryptoHasher("sha256")
    .update(Buffer.from("hesperia-development-transport-value-v1\0", "utf8"))
    .update(Buffer.from(`${metadata.byteLength}:${metadata.sha256}\0`, "utf8"));

  for (const body of encoded.bodies)
    hasher.update(
      Buffer.from(`${body.id}:${body.encoding}:${body.byteLength}:${body.sha256}\0`, "utf8"),
    );

  return hasher.digest("hex");
}

function assertManagedBrowserPreparation(
  value: unknown,
  expectedRequestId: string,
): asserts value is ManagedBrowserPreparationV1 {
  if (!isRecord(value)) throw new TypeError("Managed browser preparation must be a record");
  const fields = ownDataFields(value, "Managed browser preparation");
  assertOnlyKeys(
    fields,
    ["version", "requestId", "assetAttemptId", "startupAsset", "runtimeEntry"],
    ["version", "requestId", "assetAttemptId", "startupAsset", "runtimeEntry"],
    "Managed browser preparation",
  );

  if (
    fields.version !== 1 ||
    fields.requestId !== expectedRequestId ||
    fields.assetAttemptId !== expectedRequestId ||
    typeof fields.startupAsset !== "string" ||
    !fields.startupAsset
  )
    throw new TypeError("Managed browser preparation crossed its original request or attempt");

  if (!isRecord(fields.runtimeEntry))
    throw new TypeError("Managed browser preparation runtime entry must be a record");
  const runtimeEntry = ownDataFields(fields.runtimeEntry, "Managed browser runtime entry");
  assertOnlyKeys(
    runtimeEntry,
    ["artifactPath", "mediaType", "sha256", "source"],
    ["artifactPath", "mediaType", "sha256", "source"],
    "Managed browser runtime entry",
  );

  if (
    typeof runtimeEntry.artifactPath !== "string" ||
    !runtimeEntry.artifactPath ||
    typeof runtimeEntry.mediaType !== "string" ||
    !runtimeEntry.mediaType ||
    typeof runtimeEntry.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(runtimeEntry.sha256) ||
    !isRecord(runtimeEntry.source)
  )
    throw new TypeError("Managed browser preparation runtime entry has invalid fields");

  const source = ownDataFields(runtimeEntry.source, "Managed browser runtime entry source");
  assertOnlyKeys(
    source,
    ["filename", "digest"],
    ["filename", "digest"],
    "Managed browser runtime entry source",
  );

  if (
    typeof source.filename !== "string" ||
    !source.filename ||
    typeof source.digest !== "string" ||
    !source.digest
  )
    throw new TypeError("Managed browser preparation source identity is invalid");
}

function snapshotManagedBrowserPreparation(
  value: unknown,
  expectedRequestId: string,
): ManagedBrowserPreparationV1 {
  assertManagedBrowserPreparation(value, expectedRequestId);

  return Object.freeze({
    version: 1,
    requestId: value.requestId,
    assetAttemptId: value.assetAttemptId,
    startupAsset: value.startupAsset,
    runtimeEntry: Object.freeze({
      artifactPath: value.runtimeEntry.artifactPath,
      mediaType: value.runtimeEntry.mediaType,
      sha256: value.runtimeEntry.sha256,
      source: Object.freeze({
        filename: value.runtimeEntry.source.filename,
        digest: value.runtimeEntry.source.digest,
      }),
    }),
  });
}

function assertManagedBrowserHostArtifactsBundle(
  value: unknown,
): asserts value is ManagedBrowserHostArtifactsBundleV1 {
  if (!isRecord(value))
    throw new TypeError("Managed browser Host/artifacts bundle must be a record");
  const fields = ownDataFields(value, "Managed browser Host/artifacts bundle");
  assertOnlyKeys(
    fields,
    ["host", "artifacts"],
    ["host", "artifacts"],
    "Managed browser Host/artifacts bundle",
  );

  if (
    typeof fields.host !== "object" ||
    fields.host === null ||
    typeof fields.artifacts !== "object" ||
    fields.artifacts === null
  )
    throw new TypeError("Managed browser Host/artifacts bundle must retain its actual object pair");
}

/** @internal Return the digest of the first validated browser-prepared frame. */
export function developmentBrowserPreparedFrameDigest(
  frame: DevelopmentBrowserPreparedFrameV1,
): string {
  return developmentTransportValueDigest(frame);
}

/** @internal Build the first browser frame from a real prepared result and its Stage 1 projection. */
export function createDevelopmentBrowserPreparedFrame(
  requestId: string,
  preparation: ManagedBrowserPreparationV1,
  result: EncodedWorkerBuildResult,
): DevelopmentBrowserPreparedFrameV1 {
  const projectedPreparation = snapshotManagedBrowserPreparation(preparation, requestId);
  if (result.requestId !== requestId)
    throw new TypeError("Browser prepared result crossed its exact request");

  return Object.freeze({
    kind: "browser-prepared",
    requestId,
    preparation: projectedPreparation,
    result,
  });
}

function assertDevelopmentBrowserPreparedFrame(
  value: unknown,
  expectedRequestId: string,
): asserts value is DevelopmentBrowserPreparedFrameV1 {
  if (!isRecord(value)) throw new TypeError("Browser prepared frame must be a record");
  const fields = ownDataFields(value, "Browser prepared frame");
  assertOnlyKeys(
    fields,
    ["kind", "requestId", "preparation", "result"],
    ["kind", "requestId", "preparation", "result"],
    "Browser prepared frame",
  );

  if (fields.kind !== "browser-prepared" || fields.requestId !== expectedRequestId)
    throw new TypeError("Browser prepared frame crossed its exact request");

  assertManagedBrowserPreparation(fields.preparation, expectedRequestId);

  if (!isRecord(fields.result))
    throw new TypeError("Browser prepared frame result must be a record");
  const result = ownDataFields(fields.result, "Browser prepared frame result");
  assertOnlyKeys(
    result,
    ["kind", "requestId", "build", "developmentUpdate", "developmentSourceCapture"],
    ["kind", "requestId", "build"],
    "Browser prepared frame result",
  );

  if (result.kind !== "hesperia-project-build-v1" || result.requestId !== expectedRequestId)
    throw new TypeError("Browser prepared frame result crossed its exact build");
}

/** @internal Encode a real main-process finalization payload without interpreting its claims. */
export function encodeDevelopmentBrowserFinalizationPayload(
  finalizationData: Readonly<Record<string, unknown>>,
): EncodedDevelopmentBrowserPayloadV1 {
  if (!isRecord(finalizationData))
    throw new TypeError("Browser finalization data must be a plain record");
  const data = snapshotManagedOutputValue(finalizationData) as Readonly<Record<string, unknown>>;

  return Object.freeze({
    kind: "development-browser-finalization-payload-v1",
    version: 1,
    sha256: developmentTransportValueDigest(data),
    data,
  });
}

/** @internal Decode data only; the worker's actual issuer must join it to its original objects. */
export function decodeDevelopmentBrowserFinalizationPayload(
  value: unknown,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new TypeError("Browser finalization payload must be a record");
  const fields = ownDataFields(value, "Browser finalization payload");
  assertOnlyKeys(
    fields,
    ["kind", "version", "sha256", "data"],
    ["kind", "version", "sha256", "data"],
    "Browser finalization payload",
  );

  if (
    fields.kind !== "development-browser-finalization-payload-v1" ||
    fields.version !== 1 ||
    typeof fields.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(fields.sha256) ||
    !isRecord(fields.data)
  )
    throw new TypeError("Browser finalization payload has invalid fields");

  if (developmentTransportValueDigest(fields.data) !== fields.sha256)
    throw new TypeError("Browser finalization payload failed its byte check");

  return snapshotManagedOutputValue(fields.data) as Readonly<Record<string, unknown>>;
}

/** @internal Bind the finalize command to the first exact prepared frame and request. */
export function createDevelopmentBrowserFinalizeFrame(
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
  finalizationData: Readonly<Record<string, unknown>>,
): DevelopmentBrowserFinalizeFrameV1 {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(requestId) ||
    assetAttemptId !== requestId ||
    !/^[0-9a-f]{64}$/u.test(preparedFrameDigest)
  )
    throw new TypeError("Browser finalization frame has invalid attempt or first-frame identity");

  return Object.freeze({
    kind: "browser-finalize",
    requestId,
    assetAttemptId,
    preparedFrameDigest,
    payload: encodeDevelopmentBrowserFinalizationPayload(finalizationData),
  });
}

function assertDevelopmentBrowserFinalizeFrame(
  value: unknown,
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
): asserts value is DevelopmentBrowserFinalizeFrameV1 {
  if (!isRecord(value)) throw new TypeError("Browser finalization frame must be a record");
  const fields = ownDataFields(value, "Browser finalization frame");
  assertOnlyKeys(
    fields,
    ["kind", "requestId", "assetAttemptId", "preparedFrameDigest", "payload"],
    ["kind", "requestId", "assetAttemptId", "preparedFrameDigest", "payload"],
    "Browser finalization frame",
  );

  if (
    fields.kind !== "browser-finalize" ||
    fields.requestId !== requestId ||
    fields.assetAttemptId !== assetAttemptId ||
    fields.preparedFrameDigest !== preparedFrameDigest
  )
    throw new TypeError("Browser finalization frame crossed its prepared build or child");

  const payload = fields.payload;
  if (!isRecord(payload)) throw new TypeError("Browser finalization payload must be a record");
  const payloadFields = ownDataFields(payload, "Browser finalization payload");
  assertOnlyKeys(
    payloadFields,
    ["kind", "version", "sha256", "data"],
    ["kind", "version", "sha256", "data"],
    "Browser finalization payload",
  );

  if (
    payloadFields.kind !== "development-browser-finalization-payload-v1" ||
    payloadFields.version !== 1 ||
    typeof payloadFields.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(payloadFields.sha256) ||
    !isRecord(payloadFields.data) ||
    developmentTransportValueDigest(payloadFields.data) !== payloadFields.sha256
  )
    throw new TypeError("Browser finalization payload failed its exact data digest");
}

/** @internal Validate the transport frame before the worker's original issuer joins its payload. */
export function decodeDevelopmentBrowserFinalizeFrame(
  value: unknown,
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
): Readonly<Record<string, unknown>> {
  assertDevelopmentBrowserFinalizeFrame(value, requestId, assetAttemptId, preparedFrameDigest);
  if (!isRecord(value)) throw new TypeError("Browser finalization frame must be a record");
  const payload = ownDataFields(value, "Browser finalization frame").payload;
  if (!isRecord(payload)) throw new TypeError("Browser finalization payload must be a record");
  return snapshotManagedOutputValue(
    ownDataFields(payload, "Browser finalization payload").data,
  ) as Readonly<Record<string, unknown>>;
}

/** @internal Exact main-to-worker finalization ACK validator, including the optional issued sidecar digest. */
export function assertDevelopmentBrowserFinalizeAcknowledgement(
  value: unknown,
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
  managedOutputObservationSha256: string | undefined,
): void {
  const required = ["kind", "requestId", "assetAttemptId", "preparedFrameDigest"];
  const optional =
    managedOutputObservationSha256 === undefined ? [] : ["managedOutputObservationSha256"];
  const fields = workerFrameFields(
    value,
    [...required, ...optional],
    [],
    "browser finalization ACK",
  );

  if (
    fields.get("kind") !== "browser-finalize-ack" ||
    fields.get("requestId") !== requestId ||
    fields.get("assetAttemptId") !== assetAttemptId ||
    fields.get("preparedFrameDigest") !== preparedFrameDigest ||
    (managedOutputObservationSha256 !== undefined &&
      fields.get("managedOutputObservationSha256") !== managedOutputObservationSha256)
  )
    throw new TypeError("Browser finalization ACK crossed its exact worker lease");
}

/** @internal Exact worker-to-main confirmation validator for the finalization ACK. */
export function assertDevelopmentBrowserFinalizationConfirmation(
  value: unknown,
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
  managedOutputObservationSha256: string | undefined,
): void {
  const required = ["kind", "requestId", "assetAttemptId", "preparedFrameDigest"];
  const optional =
    managedOutputObservationSha256 === undefined ? [] : ["managedOutputObservationSha256"];
  const fields = workerFrameFields(
    value,
    [...required, ...optional],
    [],
    "browser finalization ACK confirmation",
  );

  if (
    fields.get("kind") !== "browser-finalized-acknowledged" ||
    fields.get("requestId") !== requestId ||
    fields.get("assetAttemptId") !== assetAttemptId ||
    fields.get("preparedFrameDigest") !== preparedFrameDigest ||
    (managedOutputObservationSha256 !== undefined &&
      fields.get("managedOutputObservationSha256") !== managedOutputObservationSha256)
  )
    throw new TypeError("Browser finalization confirmation crossed its exact worker lease");
}

/** @internal Finalize an actual Compiler result in the worker; no result means no sidecar. */
export function createDevelopmentBrowserFinalizedFrame(
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
  result: EncodedWorkerBuildResult,
  legacyResult: IssueCompiledUpdateFactsResult,
  expectedManagedOutputObservation?: ManagedDevelopmentOutputObservation,
): DevelopmentBrowserFinalizedFrameV1 {
  if (
    assetAttemptId !== requestId ||
    !/^[0-9a-f]{64}$/u.test(preparedFrameDigest) ||
    result.requestId !== requestId
  )
    throw new TypeError("Browser finalized frame crossed its original request or first frame");

  const managedOutputObservation = encodeIssuedManagedDevelopmentOutputObservation(legacyResult);
  const wireLegacyResult = snapshotManagedOutputValue(legacyResult);
  assertIssueCompiledUpdateFactsResult(wireLegacyResult);
  if (
    (managedOutputObservation === undefined) !== (expectedManagedOutputObservation === undefined) ||
    (managedOutputObservation !== undefined &&
      expectedManagedOutputObservation !== undefined &&
      managedOutputObservation.sha256 !==
        developmentTransportValueDigest(expectedManagedOutputObservation))
  )
    throw new TypeError(
      "Compiler finalization observation differs from its exact issued legacy result",
    );

  return Object.freeze({
    kind: "browser-finalized",
    requestId,
    assetAttemptId,
    preparedFrameDigest,
    legacyResult: wireLegacyResult,
    ...(managedOutputObservation ? { managedOutputObservation } : {}),
  });
}

function assertIssueCompiledUpdateFactsResult(
  value: unknown,
): asserts value is IssueCompiledUpdateFactsResult {
  if (!isRecord(value)) throw new TypeError("Compiler legacy result must be a record");
  const fields = ownDataFields(value, "Compiler legacy result");
  const kind = fields.kind;

  if (kind === "issued") {
    assertOnlyKeys(
      fields,
      ["kind", "facts", "runtimeClosure", "preloadedRuntimeImports"],
      ["kind", "facts", "runtimeClosure", "preloadedRuntimeImports"],
      "Compiler issued result",
    );
    if (
      !isRecord(fields.facts) ||
      !isRecord(fields.runtimeClosure) ||
      !Array.isArray(fields.preloadedRuntimeImports)
    )
      throw new TypeError("Compiler issued result has invalid data fields");
    return;
  }

  if (kind === "unproved") {
    assertOnlyKeys(fields, ["kind", "reasons"], ["kind", "reasons"], "Compiler unproved result");
    const allowedReasons = [
      "typing-capture",
      "type-query-capture",
      "browser-binding-capture",
      "route-role-capture",
      "route-admission-capture",
      "style-topology-capture",
      "managed-import-source",
      "runtime-semantic-abi",
      "project-policy",
      "final-host-binding",
      "final-byte-analysis",
    ];
    if (
      !Array.isArray(fields.reasons) ||
      fields.reasons.some(
        (reason) => typeof reason !== "string" || !allowedReasons.includes(reason),
      )
    )
      throw new TypeError("Compiler unproved result has invalid reasons");
    return;
  }

  throw new TypeError("Compiler legacy result has an unknown issue kind");
}

function validateDevelopmentBrowserFinalizedFrame(
  value: unknown,
  requestId: string,
  assetAttemptId: string,
  preparedFrameDigest: string,
  firstEncodedResult: EncodedWorkerBuildResult,
): {
  readonly legacyResult: IssueCompiledUpdateFactsResult;
  readonly managedOutputObservation?: ManagedDevelopmentOutputObservation;
  readonly managedOutputObservationSha256?: string;
} {
  if (!isRecord(value)) throw new TypeError("Browser finalized frame must be a record");
  const fields = ownDataFields(value, "Browser finalized frame");
  assertOnlyKeys(
    fields,
    [
      "kind",
      "requestId",
      "assetAttemptId",
      "preparedFrameDigest",
      "legacyResult",
      "managedOutputObservation",
    ],
    ["kind", "requestId", "assetAttemptId", "preparedFrameDigest", "legacyResult"],
    "Browser finalized frame",
  );

  if (
    fields.kind !== "browser-finalized" ||
    fields.requestId !== requestId ||
    fields.assetAttemptId !== assetAttemptId ||
    fields.preparedFrameDigest !== preparedFrameDigest ||
    !isRecord(firstEncodedResult) ||
    firstEncodedResult.requestId !== requestId
  )
    throw new TypeError("Browser finalized frame crossed its exact prepared build or first frame");

  const legacyResult = snapshotManagedOutputValue(fields.legacyResult);
  assertIssueCompiledUpdateFactsResult(legacyResult);

  let managedOutputObservation: ManagedDevelopmentOutputObservation | undefined;
  let managedOutputObservationSha256: string | undefined;

  if (Object.hasOwn(fields, "managedOutputObservation")) {
    const sidecar = fields.managedOutputObservation;

    if (!isRecord(sidecar)) throw new TypeError("Managed output sidecar must be a record");

    const sidecarFields = ownDataFields(sidecar, "Managed output sidecar");
    const sidecarSha256 = sidecarFields.sha256;

    if (typeof sidecarSha256 !== "string")
      throw new TypeError("Managed output sidecar has an invalid digest");

    managedOutputObservation = decodeManagedDevelopmentOutputObservation(sidecar, assetAttemptId);
    managedOutputObservationSha256 = sidecarSha256;
  }

  return Object.freeze({
    legacyResult,
    ...(managedOutputObservation === undefined ? {} : { managedOutputObservation }),
    ...(managedOutputObservationSha256 === undefined ? {} : { managedOutputObservationSha256 }),
  });
}

function assertDevelopmentPreparedFrame(
  value: unknown,
): asserts value is DevelopmentSsrPreparedFrameV1 {
  if (!isRecord(value)) throw new TypeError("Development SSR prepared frame must be a record");
  assertOnlyKeys(
    value,
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputCut",
      "identityInput",
      "inputSelectionIdentity",
      "frameDigest",
    ],
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputCut",
      "identityInput",
      "inputSelectionIdentity",
      "frameDigest",
    ],
    "Development SSR prepared frame",
  );

  if (
    value.kind !== "development-ssr-prepared-v1" ||
    typeof value.requestId !== "string" ||
    typeof value.cutDigest !== "string" ||
    typeof value.inputSelectionIdentity !== "string" ||
    typeof value.frameDigest !== "string" ||
    !isRecord(value.inputCut) ||
    !isRecord(value.identityInput)
  )
    throw new TypeError("Development SSR prepared frame has invalid fields");
}

function throwIfBrowserWorkerFailed(value: unknown, requestId: string): void {
  if (!isRecord(value)) return;
  const fields = ownDataFields(value, "Browser worker reply");

  if (fields.kind !== "failed") return;
  const keys = ["kind", "requestId", "result"];
  assertOnlyKeys(fields, keys, keys, "Browser worker failure");

  if (fields.requestId !== requestId)
    throw new TypeError("Browser worker failure crossed its original request");

  throw developmentWorkerError(fields.result);
}

function developmentWorkerError(value: unknown): Error {
  if (!isRecord(value))
    return new Error("Development project worker failed without an error record");
  const fields = workerFrameFields(
    value,
    ["name", "message"],
    ["diagnostics", "watch"],
    "development worker error",
  );
  const name = fields.get("name");
  const message = fields.get("message");

  if (typeof name !== "string" || typeof message !== "string")
    return new Error("Development project worker error has invalid name or message");

  if (name === "ProjectError") {
    const watch = fields.get("watch");
    const diagnostics = fields.has("diagnostics")
      ? parseProjectDiagnostics(fields.get("diagnostics"))
      : undefined;
    return new ProjectError(
      message,
      diagnostics,
      watch === undefined ? undefined : { watch: parseErrorWatch(watch) },
    );
  }

  return new Error(message);
}

function parseProjectDiagnostics(value: unknown): readonly ProjectDiagnostic[] {
  if (!Array.isArray(value)) throw new TypeError("Project worker diagnostics must be an array");

  return Object.freeze(
    value.map((item, index) => {
      if (!isRecord(item))
        throw new TypeError(`Project worker diagnostic[${index}] must be a record`);
      assertOnlyKeys(
        item,
        ["code", "severity", "message", "span", "filename"],
        ["code", "severity", "message"],
        `Project worker diagnostic[${index}]`,
      );

      if (
        typeof item.code !== "string" ||
        (item.severity !== "error" && item.severity !== "warning" && item.severity !== "info") ||
        typeof item.message !== "string" ||
        (Object.hasOwn(item, "filename") && typeof item.filename !== "string")
      )
        throw new TypeError(`Project worker diagnostic[${index}] has invalid fields`);

      let span: ProjectDiagnostic["span"];

      if (Object.hasOwn(item, "span")) {
        if (!isRecord(item.span))
          throw new TypeError(`Project worker diagnostic[${index}].span must be a record`);
        assertOnlyKeys(
          item.span,
          ["start", "end"],
          ["start", "end"],
          `Project worker diagnostic[${index}].span`,
        );

        if (
          typeof item.span.start !== "number" ||
          !Number.isSafeInteger(item.span.start) ||
          item.span.start < 0 ||
          typeof item.span.end !== "number" ||
          !Number.isSafeInteger(item.span.end) ||
          item.span.end < item.span.start
        )
          throw new TypeError(`Project worker diagnostic[${index}].span has invalid offsets`);

        span = Object.freeze({ start: item.span.start, end: item.span.end });
      }

      return Object.freeze({
        code: item.code,
        severity: item.severity,
        message: item.message,
        ...(span === undefined ? {} : { span }),
        ...(typeof item.filename === "string" ? { filename: item.filename } : {}),
      });
    }),
  );
}

async function decodeDevelopmentSsrBuildResult(
  value: unknown,
  expectedRequestId: string,
): Promise<DevelopmentSsrBuildResultV1> {
  if (!isRecord(value)) throw new TypeError("Development SSR build result must be a record");
  assertOnlyKeys(
    value,
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "frameDigest",
      "continuationDigest",
      "capture",
    ],
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "frameDigest",
      "continuationDigest",
      "capture",
    ],
    "Development SSR build result",
  );

  if (
    value.kind !== "development-ssr-build-v1" ||
    value.requestId !== expectedRequestId ||
    typeof value.cutDigest !== "string" ||
    typeof value.inputSelectionIdentity !== "string" ||
    typeof value.frameDigest !== "string" ||
    typeof value.continuationDigest !== "string" ||
    !isRecord(value.capture)
  )
    throw new TypeError("Development SSR build result does not match its exact worker request");

  const captureValue = value.capture;
  assertOnlyKeys(
    captureValue,
    [
      "version",
      "requestId",
      "inputSelectionIdentity",
      "browser",
      "serverPages",
      "serverArtifacts",
      "serverFiles",
      "checkedPair",
      "finalSession",
      "primary",
      "bootstrap",
      "closure",
      "browserOutput",
      "serverOutput",
    ],
    [
      "version",
      "requestId",
      "inputSelectionIdentity",
      "browser",
      "serverPages",
      "serverArtifacts",
      "serverFiles",
      "checkedPair",
      "finalSession",
      "primary",
      "bootstrap",
      "closure",
      "browserOutput",
      "serverOutput",
    ],
    "Development SSR capture",
  );

  if (!isRecord(captureValue.browser))
    throw new TypeError("Development SSR browser output must be a record");
  const browserFields = captureValue.browser;
  assertOnlyKeys(
    browserFields,
    ["hosting", "files", "publicFiles"],
    ["hosting", "files"],
    "Development SSR browser files",
  );

  if (!isRecord(browserFields.hosting))
    throw new TypeError("Development SSR browser Hosting record must be a record");
  const hostingVersion = browserFields.hosting.version;

  if (
    (hostingVersion === 1 && Object.hasOwn(browserFields, "publicFiles")) ||
    (hostingVersion === 2 && !Object.hasOwn(browserFields, "publicFiles")) ||
    (hostingVersion !== 1 && hostingVersion !== 2)
  )
    throw new TypeError(
      "Development SSR browser Blob maps do not match their Hosting record version",
    );

  const browserFiles = hydrateBlobMap(
    encodedEntries(browserFields.files, "Development SSR browser files"),
  );
  const publicFiles =
    hostingVersion === 2
      ? hydrateBlobMap(encodedEntries(browserFields.publicFiles, "Development SSR public files"))
      : undefined;
  const serverFiles = hydrateBlobMap(
    encodedEntries(captureValue.serverFiles, "Development SSR server files"),
  );
  const decodedCapture = {
    ...captureValue,
    browser: {
      ...browserFields,
      files: browserFiles,
      ...(publicFiles === undefined ? {} : { publicFiles }),
    },
    serverFiles,
  };
  const result = { ...value, capture: decodedCapture };

  assertDevelopmentSsrBuildResult(result);
  return result;
}

function assertDevelopmentSsrBuildResult(
  value: unknown,
): asserts value is DevelopmentSsrBuildResultV1 {
  if (!isRecord(value)) throw new TypeError("Development SSR build result must be a record");
  assertOnlyKeys(
    value,
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "frameDigest",
      "continuationDigest",
      "capture",
    ],
    [
      "kind",
      "requestId",
      "cutDigest",
      "inputSelectionIdentity",
      "frameDigest",
      "continuationDigest",
      "capture",
    ],
    "Development SSR build result",
  );

  if (
    value.kind !== "development-ssr-build-v1" ||
    typeof value.requestId !== "string" ||
    typeof value.cutDigest !== "string" ||
    typeof value.inputSelectionIdentity !== "string" ||
    typeof value.frameDigest !== "string" ||
    typeof value.continuationDigest !== "string" ||
    !isRecord(value.capture)
  )
    throw new TypeError("Development SSR build result has invalid correlation fields");

  const capture = value.capture;
  const captureKeys = [
    "version",
    "requestId",
    "inputSelectionIdentity",
    "browser",
    "serverPages",
    "serverArtifacts",
    "serverFiles",
    "checkedPair",
    "finalSession",
    "primary",
    "bootstrap",
    "closure",
    "browserOutput",
    "serverOutput",
  ];
  assertOnlyKeys(capture, captureKeys, captureKeys, "Development SSR capture");

  if (
    capture.version !== 1 ||
    capture.requestId !== value.requestId ||
    capture.inputSelectionIdentity !== value.inputSelectionIdentity ||
    !isRecord(capture.browser) ||
    !(capture.serverFiles instanceof Map) ||
    !Array.isArray(capture.serverPages) ||
    !Array.isArray(capture.serverArtifacts) ||
    !isRecord(capture.checkedPair) ||
    !isRecord(capture.finalSession) ||
    !isRecord(capture.primary) ||
    !isRecord(capture.bootstrap) ||
    !isRecord(capture.closure) ||
    !isRecord(capture.browserOutput) ||
    !isRecord(capture.serverOutput)
  )
    throw new TypeError("Development SSR capture has invalid correlation or container fields");

  const browser = capture.browser;

  if (!isRecord(browser.hosting) || !(browser.files instanceof Map))
    throw new TypeError("Development SSR browser capture has invalid Hosting or file maps");

  const version = browser.hosting.version;

  if (
    (version === 1 && Object.hasOwn(browser, "publicFiles")) ||
    (version === 2 && !(browser.publicFiles instanceof Map)) ||
    (version !== 1 && version !== 2)
  )
    throw new TypeError(
      "Development SSR browser file maps do not match the captured Hosting record",
    );
}

/** Check a complete project while its executable configuration stays in the worker. */
export async function checkInProjectProcess(
  root: string,
): Promise<readonly import("./project.ts").ProjectDiagnostic[]> {
  return (await runProjectWorker(root, {
    kind: "check",
  })) as readonly import("./project.ts").ProjectDiagnostic[];
}

function parseProjectLintEngine(value: unknown): ProjectLintEngine {
  if (value === "oxlint" || value === "eslint") return value;

  throw new TypeError("Project worker returned an unsupported lint engine");
}

export async function checkCommandInProjectProcess(
  root: string,
): Promise<ProjectCheckCommandResult> {
  const value = await runProjectWorker(root, { kind: "check-command" });

  if (!isRecord(value)) throw new TypeError("Project worker check command result must be a record");

  assertOnlyKeys(
    value,
    ["engine", "diagnostics", "error"],
    ["engine", "diagnostics"],
    "Project worker check command result",
  );

  const diagnostics = parseProjectDiagnostics(value.diagnostics);

  if (Object.hasOwn(value, "error") && typeof value.error !== "string")
    throw new TypeError("Project worker check command error must be a string");

  return {
    engine: parseProjectLintEngine(value.engine),
    diagnostics,
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
}

export async function readLintEngineInProjectProcess(root: string): Promise<ProjectLintEngine> {
  return parseProjectLintEngine(await runProjectWorker(root, { kind: "check-lint-selection" }));
}

/** Rebuild browser artifacts returned by a development project-root worker. */
export function buildInProjectProcess(
  root: string,
  development: true,
  signal?: AbortSignal,
): Promise<DevelopmentBuild>;

/** Rebuild a production browser or server build returned by a project-root worker. */
export function buildInProjectProcess(
  root: string,
  development?: false,
  signal?: AbortSignal,
  adapter?: CloudflareAdapterBuildInputV1,
): Promise<TargetedPreparedBuild>;

/** Rebuild a browser or server build when the project mode is not statically known. */
export function buildInProjectProcess(
  root: string,
  development?: boolean,
  signal?: AbortSignal,
  adapter?: CloudflareAdapterBuildInputV1,
): Promise<PreparedBuild>;

export async function buildInProjectProcess(
  root: string,
  development = false,
  signal?: AbortSignal,
  adapter?: CloudflareAdapterBuildInputV1,
): Promise<PreparedBuild> {
  const selectedAdapter =
    adapter === undefined ? undefined : snapshotCloudflareAdapterBuildInput(adapter);

  if (development && selectedAdapter)
    throw new TypeError("Cloudflare adapter setup requires a production build");

  const requestId = randomUUID();
  const value = await runProjectWorker(
    root,
    {
      kind: "build",
      development,
      requestId,
      ...(selectedAdapter === undefined ? {} : { adapter: selectedAdapter }),
    },
    signal,
  );

  try {
    signal?.throwIfAborted();

    const build = await parseBuildValue(value, development, requestId, development === false);

    if (selectedAdapter) await assertCapturedCloudflareAdapter(build, selectedAdapter);

    signal?.throwIfAborted();

    return build;
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();

    throw error;
  }
}

async function assertCapturedCloudflareAdapter(
  build: PreparedBuild,
  expected: CloudflareAdapterBuildInputV1,
): Promise<void> {
  if (
    build.buildKind !== "production-server-v3" ||
    build.control.productionTarget.declaration.runtime !== "workerd" ||
    build.control.productionTarget.declaration.profile !== "module-worker"
  )
    throw new TypeError("Cloudflare adapter setup requires a captured Workerd server build");

  const path = "closure-evidence.json";
  const blob = build.serverFiles.get(path);
  const buildIdentity = build.hosting.buildIdentity;

  if (!blob || !buildIdentity)
    throw new TypeError("The project worker omitted the Cloudflare adapter closure evidence");

  const source = new TextDecoder("utf-8", { fatal: true }).decode(await blob.arrayBuffer());
  const evidence: unknown = JSON.parse(source);

  if (
    !isRecord(evidence) ||
    JSON.stringify(evidence) + "\n" !== source ||
    evidence.version !== 2 ||
    evidence.kind !== "hesperia-final-closure-evidence" ||
    evidence.evidenceRef !== path ||
    evidence.buildIdentity !== buildIdentity ||
    !isRecord(evidence.inputSelection) ||
    evidence.inputSelection.version !== 1 ||
    evidence.inputSelection.kind !== "immutable-input-selection" ||
    evidence.inputSelection.buildIdentity !== buildIdentity
  )
    throw new TypeError("The project worker returned invalid Cloudflare adapter closure evidence");

  const binding = evidence.inputSelection.adapterBuildBinding;

  if (!isRecord(binding))
    throw new TypeError("The project worker omitted the captured Cloudflare adapter binding");

  const keys = ["version", "kind", "baseIdentity", "setup"];
  assertOnlyKeys(binding, keys, keys, "Captured Cloudflare adapter binding");

  if (
    binding.version !== 1 ||
    binding.kind !== "cloudflare-adapter-build" ||
    typeof binding.baseIdentity !== "string" ||
    !/^sha256-[0-9a-f]{64}$/u.test(binding.baseIdentity) ||
    "sha256-" + sha256Utf8(JSON.stringify(binding)) !== buildIdentity
  )
    throw new TypeError("The captured Cloudflare adapter binding differs from the worker build");

  const captured = snapshotCloudflareAdapterBuildInput(binding.setup);

  if (JSON.stringify(captured) !== JSON.stringify(expected))
    throw new TypeError("The captured Cloudflare adapter setup differs from the worker request");
}

/** Prepare an editor revision without evaluating TypeScript config in the LSP process. */
export async function editorInProjectProcess(
  root: string,
  sources: ReadonlyMap<string, string>,
  signal?: AbortSignal,
): Promise<
  PreparedPluginEditorWire & {
    readonly configuration: import("./configuration.ts").ProjectConfiguration;
  }
> {
  const wire = (await runProjectWorker(
    root,
    {
      kind: "editor",
      sources: [...sources],
    },
    signal,
  )) as PreparedPluginEditorWire;

  if (
    !Object.hasOwn(wire.configuration, "channelDefaults") ||
    wire.configuration.channelDefaults === undefined
  )
    throw new TypeError("Project worker editor configuration must include channelDefaults");

  const channelDefaults = snapshotChannelProjectDefaults(wire.configuration.channelDefaults);

  return {
    ...wire,
    configuration: {
      ...wire.configuration,
      channelDefaults,
      ...(wire.publicData
        ? {
            public: decodePublicValue(wire.publicData) as Readonly<
              Record<string, import("./public-values.ts").PublicValue>
            >,
          }
        : {}),
    },
  };
}
