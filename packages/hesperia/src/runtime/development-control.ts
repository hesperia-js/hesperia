import {
  decodeDevelopmentControlAckBytes,
  decodeDevelopmentControlPayload,
  decodeDevelopmentUpdate,
  DEVELOPMENT_CONTROL_ACK_MAX_BYTES,
  DEVELOPMENT_CONTROL_POST_MAX_BYTES,
  DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
  type DevelopmentControlAckV6,
  type DevelopmentControlObservationBodyV6,
  type DevelopmentControlObservationPayload,
  type DevelopmentOfferV6,
} from "./update-protocol.ts";

const nativePromiseThen = Promise.prototype.then;
const nativeReflectApply = Reflect.apply;
const nativeJsonStringify = JSON.stringify;
const nativeTextEncoder = TextEncoder;
const nativeMapSet = Map.prototype.set;
const nativeMapDelete = Map.prototype.delete;
const nativeResponseOk = Object.getOwnPropertyDescriptor(Response.prototype, "ok")?.get;
const nativeResponseBody = Object.getOwnPropertyDescriptor(Response.prototype, "body")?.get;
const nativeStreamCancel = ReadableStream.prototype.cancel;
const nativeStreamGetReader = ReadableStream.prototype.getReader;
const nativeReaderRead = ReadableStreamDefaultReader.prototype.read;
const nativeReaderCancel = ReadableStreamDefaultReader.prototype.cancel;
const nativeReaderReleaseLock = ReadableStreamDefaultReader.prototype.releaseLock;
const nativeAbortController = AbortController;

export type DevelopmentDeliveryOutcome =
  | { readonly kind: "acknowledged"; readonly through: number }
  | { readonly kind: "aborted"; readonly reason: unknown; readonly acknowledgedThrough: number }
  | {
      readonly kind: "failed";
      readonly stage: "fetch" | "http" | "body" | "decode" | "ack";
      readonly cause: unknown;
      readonly acknowledgedThrough: number;
    };

export interface DevelopmentControlSession {
  readonly __privateDevelopmentControlSession: never;
}

export interface DevelopmentControlTransport {
  readonly __privateDevelopmentControlTransport: never;
}

interface RegisteredEnvelope {
  readonly root: string;
  readonly connection: string;
  readonly generation: number;
}

interface DrainOperation {
  readonly envelope: RegisteredEnvelope;
  readonly cutoff: number;
  readonly abort: AbortController;
  readonly completion: Promise<DevelopmentDeliveryOutcome>;
  readonly finish: (outcome: DevelopmentDeliveryOutcome) => void;
  phase: "created" | "posting" | "reading" | "terminal";
  requestSequence?: number;
}

interface TransportRecord {
  readonly session: SessionRecord;
  readonly connection: object;
  readonly id: string;
  readonly generation: number;
}

interface PendingRegistration {
  readonly transport: TransportRecord;
  readonly offer: DevelopmentOfferV6 & { readonly kind: "resynchronize" };
}

interface SessionRecord {
  readonly window: Window;
  readonly document: Document;
  readonly root: string;
  readonly endpoint: URL;
  readonly nativeFetch: Window["fetch"];
  readonly operations: Set<DrainOperation>;
  readonly log: Map<number, DevelopmentControlObservationBodyV6>;
  readonly pagehide: EventListener;
  readonly removePagehide: () => void;
  pagehideAttached: boolean;
  acknowledgedThrough: number;
  lastProduced: number;
  batchPublicationPending: boolean;
  batchPublicationFailed: boolean;
  generation: number;
  currentTransport?: TransportRecord;
  reservedConnectionId?: string;
  registered?: RegisteredEnvelope;
  pendingRegistration?: PendingRegistration;
  active?: DrainOperation;
  state: "live" | "producer-closing" | "source-sealed" | "sender-ended" | "document-ended";
  delivery: "idle" | "active" | "failed-until-transport-change";
  lastOutcome?: DevelopmentDeliveryOutcome;
}

export interface DevelopmentControlSessionEnd {
  readonly pagehideOutcome:
    | { readonly state: "removed" }
    | { readonly state: "threw"; readonly cause: unknown };
  readonly abortFailures: readonly unknown[];
  readonly operations: readonly Promise<DevelopmentDeliveryOutcome>[];
}

export interface DevelopmentControlSessionState {
  readonly state: SessionRecord["state"];
  readonly pagehideAttached: boolean;
  readonly pendingOperations: number;
  readonly acknowledgedThrough: number;
  readonly lastProduced: number;
}

const sessions = new WeakMap<object, SessionRecord>();
const transports = new WeakMap<object, TransportRecord>();
const documentSessions = new WeakMap<Document, object>();

function sessionRecord(session: DevelopmentControlSession): SessionRecord {
  const record = sessions.get(session);

  if (!record) throw new TypeError("Development control requires the original document session");

  return record;
}

function transportRecord(transport: DevelopmentControlTransport): TransportRecord {
  const record = transports.get(transport);

  if (!record) throw new TypeError("Development control requires the original transport lease");

  return record;
}

function nativeSettlement<T>(
  value: unknown,
): Promise<
  | { readonly status: "fulfilled"; readonly value: T }
  | { readonly status: "rejected"; readonly reason: unknown }
> {
  return new Promise((resolve) => {
    try {
      const chained = nativeReflectApply(nativePromiseThen, value, [
        (result: T) => resolve({ status: "fulfilled", value: result }),
        (reason: unknown) => resolve({ status: "rejected", reason }),
      ]) as Promise<unknown>;

      nativeReflectApply(nativePromiseThen, chained, [undefined, () => undefined]);
    } catch (reason) {
      resolve({ status: "rejected", reason });
    }
  });
}

function currentEnvelope(record: SessionRecord, envelope: RegisteredEnvelope): boolean {
  return (
    record.registered === envelope &&
    record.currentTransport?.generation === envelope.generation &&
    record.currentTransport.id === envelope.connection
  );
}

function isDrainOperationTerminal(operation: DrainOperation): boolean {
  return operation.phase === "terminal";
}

function queuePendingRegistration(record: SessionRecord): void {
  const pending = record.pendingRegistration;

  if (
    !pending ||
    record.active ||
    record.currentTransport !== pending.transport ||
    record.state === "sender-ended" ||
    record.state === "document-ended"
  )
    return;

  if (!connectionCanRepresentControl(record, pending.transport.id)) return;

  for (let sequence = record.acknowledgedThrough + 1; sequence <= record.lastProduced; sequence++) {
    const body = record.log.get(sequence);

    if (!body || observationBodyFor(record, pending.transport.id, sequence, body) === undefined)
      return;
  }

  record.pendingRegistration = undefined;
  record.registered = Object.freeze({
    root: pending.offer.root,
    connection: pending.offer.connection,
    generation: pending.transport.generation,
  });
  record.delivery = "idle";
  startDrain(record);
}

function encodedWithinBudget(value: unknown, maximumBytes: number): string | undefined {
  let serialized: string;

  try {
    serialized = nativeJsonStringify(value);
  } catch {
    return undefined;
  }

  if (typeof serialized !== "string" || serialized.length > maximumBytes) return undefined;

  try {
    const bytes = new nativeTextEncoder().encode(serialized);

    return bytes.byteLength <= maximumBytes ? serialized : undefined;
  } catch {
    return undefined;
  }
}

function connectionCanRepresentControl(record: SessionRecord, connection: string): boolean {
  const ack = {
    protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
    root: record.root,
    connection,
    acknowledgedSequence: Number.MAX_SAFE_INTEGER,
  };

  return encodedWithinBudget(ack, DEVELOPMENT_CONTROL_ACK_MAX_BYTES) !== undefined;
}

function observationBodyFor(
  record: SessionRecord,
  connection: string,
  sequence: number,
  payload: DevelopmentControlObservationPayload,
): DevelopmentControlObservationBodyV6 | undefined {
  const body = Object.freeze({
    protocolVersion: DEVELOPMENT_UPDATE_PROTOCOL_VERSION,
    root: record.root,
    sequence,
    ...payload,
  }) as DevelopmentControlObservationBodyV6;
  const observation = {
    protocolVersion: body.protocolVersion,
    root: body.root,
    connection,
    sequence: body.sequence,
    ...payload,
  };

  return encodedWithinBudget(observation, DEVELOPMENT_CONTROL_POST_MAX_BYTES) === undefined
    ? undefined
    : body;
}

function settleOperation(
  record: SessionRecord,
  operation: DrainOperation,
  outcome: DevelopmentDeliveryOutcome,
): void {
  if (operation.phase === "terminal") return;

  operation.phase = "terminal";
  record.operations.delete(operation);

  if (record.active === operation) record.active = undefined;

  if (outcome.kind === "failed") record.delivery = "failed-until-transport-change";
  else if (record.delivery === "active") record.delivery = "idle";

  record.lastOutcome = outcome;
  operation.finish(outcome);

  queuePendingRegistration(record);

  if (
    outcome.kind === "acknowledged" &&
    record.state !== "sender-ended" &&
    record.state !== "document-ended" &&
    record.delivery === "idle"
  )
    startDrain(record);
}

function failOperation(
  record: SessionRecord,
  operation: DrainOperation,
  stage: "fetch" | "http" | "body" | "decode" | "ack",
  cause: unknown,
): void {
  if (operation.abort.signal.aborted) {
    settleOperation(record, operation, {
      kind: "aborted",
      reason: operation.abort.signal.reason,
      acknowledgedThrough: record.acknowledgedThrough,
    });
    return;
  }

  settleOperation(record, operation, {
    kind: "failed",
    stage,
    cause,
    acknowledgedThrough: record.acknowledgedThrough,
  });
}

function ackIsCurrent(
  record: SessionRecord,
  operation: DrainOperation,
  ack: DevelopmentControlAckV6,
  sentSequence: number,
): boolean {
  return (
    currentEnvelope(record, operation.envelope) &&
    ack.root === operation.envelope.root &&
    ack.connection === operation.envelope.connection &&
    ack.acknowledgedSequence >= sentSequence &&
    ack.acknowledgedSequence <= operation.cutoff &&
    ack.acknowledgedSequence <= record.lastProduced
  );
}

async function readBoundedAckBody(response: Response): Promise<Uint8Array> {
  if (
    !nativeResponseBody ||
    !nativeStreamGetReader ||
    !nativeReaderRead ||
    !nativeReaderCancel ||
    !nativeReaderReleaseLock
  )
    throw new TypeError("Native response stream readers are unavailable");

  const body = nativeReflectApply(
    nativeResponseBody,
    response,
    [],
  ) as ReadableStream<Uint8Array> | null;

  if (!body) return new Uint8Array();

  const reader = nativeReflectApply(
    nativeStreamGetReader,
    body,
    [],
  ) as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cancelAttempted = false;

  try {
    for (;;) {
      const result = await nativeSettlement<ReadableStreamReadResult<Uint8Array>>(
        nativeReflectApply(nativeReaderRead, reader, []),
      );

      if (result.status === "rejected") throw result.reason;

      const read = result.value;

      if (!read || typeof read !== "object")
        throw new TypeError("Native response stream returned an invalid chunk");

      const doneDescriptor = Object.getOwnPropertyDescriptor(read, "done");
      const valueDescriptor = Object.getOwnPropertyDescriptor(read, "value");

      if (
        !doneDescriptor ||
        !Object.prototype.hasOwnProperty.call(doneDescriptor, "value") ||
        !valueDescriptor ||
        !Object.prototype.hasOwnProperty.call(valueDescriptor, "value")
      )
        throw new TypeError("Native response stream returned an invalid chunk");

      if (doneDescriptor.value === true) break;

      const chunk = valueDescriptor.value;

      if (!(chunk instanceof Uint8Array))
        throw new TypeError("Native response stream returned a non-byte chunk");

      total += chunk.byteLength;

      if (total > DEVELOPMENT_CONTROL_ACK_MAX_BYTES) {
        const limitCause = new RangeError("Control acknowledgement exceeds its byte budget");

        cancelAttempted = true;
        const cancelResult = nativeReflectApply(nativeReaderCancel, reader, [limitCause]);
        const cancelled = await nativeSettlement<unknown>(cancelResult);

        if (cancelled.status === "rejected")
          throw new AggregateError(
            [limitCause, cancelled.reason],
            "The oversized control body could not be cancelled",
          );

        throw limitCause;
      }

      chunks.push(chunk);
    }
  } catch (cause) {
    if (!cancelAttempted) {
      cancelAttempted = true;

      try {
        const cancellation = nativeReflectApply(nativeReaderCancel, reader, [cause]);
        const result = await nativeSettlement<unknown>(cancellation);

        if (result.status === "rejected")
          throw new AggregateError(
            [cause, result.reason],
            "Control body read and cancellation both failed",
          );
      } catch (cancelFailure) {
        if (cancelFailure instanceof AggregateError) throw cancelFailure;
        throw new AggregateError(
          [cause, cancelFailure],
          "Control body read and cancellation both failed",
        );
      }
    }

    throw cause;
  } finally {
    nativeReflectApply(nativeReaderReleaseLock, reader, []);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

async function cancelResponseBody(response: Response, reason: unknown): Promise<void> {
  if (!nativeResponseBody || !nativeStreamCancel)
    throw new TypeError("Native response body cancellation is unavailable");

  const body = nativeReflectApply(
    nativeResponseBody,
    response,
    [],
  ) as ReadableStream<Uint8Array> | null;

  if (!body) return;

  const cancellation = nativeReflectApply(nativeStreamCancel, body, [reason]);
  const result = await nativeSettlement<unknown>(cancellation);

  if (result.status === "rejected") throw result.reason;
}

async function postOne(
  record: SessionRecord,
  operation: DrainOperation,
  sequence: number,
): Promise<void> {
  const body = record.log.get(sequence);

  if (!body) {
    failOperation(
      record,
      operation,
      "ack",
      new TypeError("The next control observation is absent from the immutable log"),
    );
    return;
  }

  operation.phase = "posting";
  operation.requestSequence = sequence;

  const { protocolVersion, root, sequence: bodySequence, kind, ...payload } = body;
  const requestBody = encodedWithinBudget(
    {
      protocolVersion,
      root,
      connection: operation.envelope.connection,
      sequence: bodySequence,
      kind,
      ...payload,
    },
    DEVELOPMENT_CONTROL_POST_MAX_BYTES,
  );

  if (requestBody === undefined) {
    failOperation(
      record,
      operation,
      "body",
      new RangeError("Control observation exceeds its byte budget"),
    );
    return;
  }

  let fetchResult: unknown;

  try {
    fetchResult = nativeReflectApply(record.nativeFetch, record.window, [
      record.endpoint.href,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: requestBody,
        signal: operation.abort.signal,
      },
    ]);
  } catch (cause) {
    failOperation(record, operation, "fetch", cause);
    return;
  }

  const fetched = await nativeSettlement<Response>(fetchResult);

  if (operation.abort.signal.aborted || !currentEnvelope(record, operation.envelope)) {
    settleOperation(record, operation, {
      kind: "aborted",
      reason: operation.abort.signal.reason ?? new Error("Development transport was replaced"),
      acknowledgedThrough: record.acknowledgedThrough,
    });
    return;
  }

  if (fetched.status === "rejected") {
    failOperation(record, operation, "fetch", fetched.reason);
    return;
  }

  if (!nativeResponseOk) {
    failOperation(
      record,
      operation,
      "http",
      new TypeError("Native response status reader is unavailable"),
    );
    return;
  }

  let ok: boolean;

  try {
    ok = nativeReflectApply(nativeResponseOk, fetched.value, []) as boolean;
  } catch (cause) {
    failOperation(record, operation, "http", cause);
    return;
  }

  if (!ok) {
    const httpFailure = new Error("Control endpoint rejected the observation");

    try {
      await cancelResponseBody(fetched.value, httpFailure);
    } catch (cancelFailure) {
      failOperation(
        record,
        operation,
        "http",
        new AggregateError(
          [httpFailure, cancelFailure],
          "Control HTTP failure and response cancellation both failed",
        ),
      );
      return;
    }

    failOperation(record, operation, "http", httpFailure);
    return;
  }

  operation.phase = "reading";

  let bodyBytes: Uint8Array;

  try {
    bodyBytes = await readBoundedAckBody(fetched.value);
  } catch (cause) {
    failOperation(record, operation, "body", cause);
    return;
  }

  let ack: DevelopmentControlAckV6 | undefined;

  try {
    ack = decodeDevelopmentControlAckBytes(bodyBytes);
  } catch (cause) {
    failOperation(record, operation, "decode", cause);
    return;
  }

  if (!ack) {
    failOperation(
      record,
      operation,
      "decode",
      new TypeError("Control endpoint returned a malformed V6 acknowledgement"),
    );
    return;
  }

  if (!ackIsCurrent(record, operation, ack, sequence)) {
    failOperation(
      record,
      operation,
      "ack",
      new TypeError("Control acknowledgement does not match the active registered prefix"),
    );
    return;
  }

  record.acknowledgedThrough = ack.acknowledgedSequence;

  for (const admittedSequence of record.log.keys())
    if (admittedSequence <= record.acknowledgedThrough) record.log.delete(admittedSequence);
}

async function runDrain(record: SessionRecord, operation: DrainOperation): Promise<void> {
  while (record.acknowledgedThrough < operation.cutoff) {
    if (isDrainOperationTerminal(operation)) return;

    const sequence = record.acknowledgedThrough + 1;

    await postOne(record, operation, sequence);

    if (isDrainOperationTerminal(operation)) return;

    if (record.acknowledgedThrough < sequence) {
      failOperation(
        record,
        operation,
        "ack",
        new TypeError("Control response did not acknowledge the sent observation"),
      );
      return;
    }
  }

  settleOperation(record, operation, {
    kind: "acknowledged",
    through: operation.cutoff,
  });
}

function startDrain(record: SessionRecord): void {
  const envelope = record.registered;

  if (
    !envelope ||
    record.active ||
    record.delivery !== "idle" ||
    record.batchPublicationPending ||
    record.batchPublicationFailed ||
    record.state === "sender-ended" ||
    record.state === "document-ended" ||
    !currentEnvelope(record, envelope)
  )
    return;

  const cutoff = record.lastProduced;

  if (record.acknowledgedThrough >= cutoff) return;

  let finish!: (outcome: DevelopmentDeliveryOutcome) => void;
  const completion = new Promise<DevelopmentDeliveryOutcome>((resolve) => {
    finish = resolve;
  });
  const operation: DrainOperation = {
    envelope,
    cutoff,
    abort: new nativeAbortController(),
    completion,
    finish,
    phase: "created",
  };

  record.operations.add(operation);
  record.active = operation;
  record.delivery = "active";
  void runDrain(record, operation).catch((cause) =>
    failOperation(record, operation, "fetch", cause),
  );
}

/** Create the pre-Owner sender owned by this actual document and capture native I/O. */
export function createDevelopmentControlSession(
  window: Window,
  root: string,
  controlURL: string | URL,
): DevelopmentControlSession {
  if (!window || !window.document || !root)
    throw new TypeError("Development control requires its served document root");

  const prior = documentSessions.get(window.document);

  if (prior) throw new TypeError("This document already owns a development control session");

  const endpoint = new URL(
    controlURL instanceof URL ? controlURL.href : controlURL,
    window.location.href,
  );

  if (endpoint.origin !== window.location.origin || !/^[\u0021-\u007e]+$/.test(endpoint.href))
    throw new TypeError("Development control requires the document's same-origin endpoint");

  const nativeFetch = window.fetch;

  if (typeof nativeFetch !== "function")
    throw new TypeError("Native fetch is unavailable for development control");

  const initialConnectionId = window.crypto.randomUUID();

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      initialConnectionId,
    )
  )
    throw new TypeError(
      "Native UUID generation returned an invalid development connection identity",
    );

  let record!: SessionRecord;
  const pagehide: EventListener = (event) => {
    if (record.state === "document-ended") return;

    record.state = "document-ended";

    const active = record.active;

    if (active && !active.abort.signal.aborted)
      active.abort.abort(
        (event as PageTransitionEvent).persisted ? "pagehide-persisted" : "pagehide",
      );

    record.removePagehide();
  };
  const handle = Object.freeze({}) as DevelopmentControlSession;
  const removePagehide = (): void => {
    window.removeEventListener("pagehide", pagehide);
    record.pagehideAttached = false;
  };

  record = {
    window,
    document: window.document,
    root,
    endpoint,
    nativeFetch,
    operations: new Set(),
    log: new Map(),
    pagehide,
    removePagehide,
    pagehideAttached: true,
    acknowledgedThrough: 0,
    lastProduced: 0,
    batchPublicationPending: false,
    batchPublicationFailed: false,
    generation: 0,
    reservedConnectionId: initialConnectionId,
    state: "live",
    delivery: "idle",
  };

  sessions.set(handle, record);
  documentSessions.set(window.document, handle);

  try {
    window.addEventListener("pagehide", pagehide, { once: true });
  } catch (cause) {
    let cleanupFailure: unknown;

    record.state = "sender-ended";

    try {
      removePagehide();
    } catch (failure) {
      cleanupFailure = failure;
    }

    if (cleanupFailure === undefined && documentSessions.get(window.document) === handle)
      documentSessions.delete(window.document);

    if (cleanupFailure !== undefined)
      throw new AggregateError(
        [cause, cleanupFailure],
        "Development control listener setup and cleanup failed",
        { cause },
      );

    throw cause;
  }

  return handle;
}

/** Read the exact client-generated identity that the actual Runtime connection must use. */
export function readDevelopmentControlConnectionIdentity(
  session: DevelopmentControlSession,
): string | undefined {
  return sessionRecord(session).reservedConnectionId;
}

/** Check the real ACK envelope before acquiring its EventSource connection. */
export function canPrepareDevelopmentControlTransport(
  session: DevelopmentControlSession,
  connectionId: string,
): boolean {
  const record = sessionRecord(session);

  return (
    record.state !== "sender-ended" &&
    record.state !== "document-ended" &&
    !!connectionId &&
    (!record.reservedConnectionId || record.reservedConnectionId === connectionId) &&
    connectionCanRepresentControl(record, connectionId) &&
    Number.isSafeInteger(record.generation + 1)
  );
}

/** End this exact page sender and return its real in-flight operation joins. */
export function endDevelopmentControlSession(
  session: DevelopmentControlSession,
  reason: unknown,
): DevelopmentControlSessionEnd {
  const record = sessionRecord(session);
  const operations = Object.freeze([...record.operations].map((operation) => operation.completion));
  const abortFailures: unknown[] = [];

  if (record.state !== "document-ended") record.state = "sender-ended";

  for (const operation of record.operations)
    if (!operation.abort.signal.aborted)
      try {
        operation.abort.abort(reason);
      } catch (cause) {
        abortFailures.push(cause);
      }

  let pagehideOutcome: DevelopmentControlSessionEnd["pagehideOutcome"];

  try {
    record.removePagehide();
    pagehideOutcome = { state: "removed" };
  } catch (cause) {
    pagehideOutcome = { state: "threw", cause };
  }

  return Object.freeze({
    pagehideOutcome,
    abortFailures: Object.freeze(abortFailures),
    operations,
  });
}

/** Read source-owned session cleanup and delivery state without changing it. */
export function readDevelopmentControlSessionState(
  session: DevelopmentControlSession,
): DevelopmentControlSessionState {
  const record = sessionRecord(session);

  return Object.freeze({
    state: record.state,
    pagehideAttached: record.pagehideAttached,
    pendingOperations: record.operations.size,
    acknowledgedThrough: record.acknowledgedThrough,
    lastProduced: record.lastProduced,
  });
}

/** Check both canonical V6 byte budgets without assigning a sequence or starting I/O. */
export function canAdmitDevelopmentControlObservation(
  session: DevelopmentControlSession,
  value: DevelopmentControlObservationPayload,
): boolean {
  const record = sessionRecord(session);
  const payload = decodeDevelopmentControlPayload(value);

  if (
    !payload ||
    record.state === "source-sealed" ||
    record.state === "sender-ended" ||
    record.state === "document-ended" ||
    record.lastProduced >= Number.MAX_SAFE_INTEGER
  )
    return false;

  const connection =
    record.registered?.connection ?? record.currentTransport?.id ?? record.reservedConnectionId;

  return (
    connection !== undefined &&
    connectionCanRepresentControl(record, connection) &&
    observationBodyFor(record, connection, record.lastProduced + 1, payload) !== undefined
  );
}

/** Reserve the real Runtime's next connection identity before an initial source callout. */
export function reserveDevelopmentControlConnectionIdentity(
  session: DevelopmentControlSession,
  connectionId: string,
): void {
  const record = sessionRecord(session);

  if (
    record.state !== "live" ||
    !connectionId ||
    connectionId.length > DEVELOPMENT_CONTROL_POST_MAX_BYTES
  )
    throw new TypeError("Development connection identity cannot be reserved in this source state");

  record.reservedConnectionId = connectionId;
}

/** Close Runtime producers while retaining custody for the final root-ended fact. */
export function closeDevelopmentControlProducerAdmission(session: DevelopmentControlSession): void {
  const record = sessionRecord(session);

  if (record.state === "live") record.state = "producer-closing";
}

/** Read the transport prefix without changing retention or cleanup state. */
export function readDevelopmentControlAcknowledgedThrough(
  session: DevelopmentControlSession,
): number {
  return sessionRecord(session).acknowledgedThrough;
}

/** Read the root identity fixed when the actual HTML sender was created. */
export function readDevelopmentControlRoot(session: DevelopmentControlSession): string {
  return sessionRecord(session).root;
}

/** Begin a genuine EventSource generation; an old drain is explicitly aborted and joined. */
export function prepareDevelopmentControlTransport(
  session: DevelopmentControlSession,
  connection: object,
  connectionId: string,
): DevelopmentControlTransport {
  const record = sessionRecord(session);

  if (
    record.state === "sender-ended" ||
    record.state === "document-ended" ||
    !connection ||
    !connectionId
  )
    throw new TypeError("Development control transport requires a live document connection");

  if (record.reservedConnectionId && record.reservedConnectionId !== connectionId)
    throw new TypeError(
      "Development transport differs from the exact reserved connection identity",
    );

  if (!connectionCanRepresentControl(record, connectionId))
    throw new RangeError("Development connection identity cannot fit the canonical V6 ACK");

  record.generation++;

  if (!Number.isSafeInteger(record.generation)) {
    record.state = "source-sealed";
    throw new RangeError("Development transport generations are exhausted");
  }

  const transportHandle = Object.freeze({}) as DevelopmentControlTransport;
  const next: TransportRecord = {
    session: record,
    connection,
    id: connectionId,
    generation: record.generation,
  };

  transports.set(transportHandle, next);
  record.currentTransport = next;
  record.reservedConnectionId = undefined;
  record.pendingRegistration = undefined;

  const active = record.active;

  if (active && active.envelope.generation !== next.generation && !active.abort.signal.aborted)
    active.abort.abort(new Error("Development EventSource transport was replaced"));

  return transportHandle;
}

/** Admit only a matching decoded V6 registration/resynchronization on this real connection. */
export function admitDevelopmentControlTransport(
  transport: DevelopmentControlTransport,
  value: unknown,
): boolean {
  const current = transportRecord(transport);
  const record = current.session;
  const offer = decodeDevelopmentUpdate(value);

  if (
    !offer ||
    offer.kind !== "resynchronize" ||
    offer.root !== record.root ||
    offer.connection !== current.id ||
    record.currentTransport !== current ||
    record.state === "sender-ended" ||
    record.state === "document-ended"
  )
    return false;

  if (!connectionCanRepresentControl(record, current.id)) return false;

  for (let sequence = record.acknowledgedThrough + 1; sequence <= record.lastProduced; sequence++) {
    const body = record.log.get(sequence);

    if (!body || observationBodyFor(record, current.id, sequence, body) === undefined) return false;
  }

  record.pendingRegistration = { transport: current, offer };
  queuePendingRegistration(record);

  return true;
}

/** Append one immutable observation and assign its contiguous sequence only after admission. */
export function appendDevelopmentControlObservation(
  session: DevelopmentControlSession,
  value: DevelopmentControlObservationPayload,
): number | undefined {
  const record = sessionRecord(session);

  if (
    record.batchPublicationPending ||
    record.batchPublicationFailed ||
    record.state === "source-sealed" ||
    record.state === "sender-ended" ||
    record.state === "document-ended"
  )
    return undefined;

  const payload = decodeDevelopmentControlPayload(value);

  if (!payload || record.lastProduced >= Number.MAX_SAFE_INTEGER) return undefined;

  const connection =
    record.registered?.connection ?? record.currentTransport?.id ?? record.reservedConnectionId;

  if (!connection || !connectionCanRepresentControl(record, connection)) return undefined;

  const sequence = record.lastProduced + 1;
  const body = observationBodyFor(record, connection, sequence, payload);

  if (!body || encodedWithinBudget(body, DEVELOPMENT_CONTROL_POST_MAX_BYTES) === undefined)
    return undefined;

  try {
    record.log.set(sequence, body);
    record.lastProduced = sequence;
  } catch {
    record.log.delete(sequence);
    return undefined;
  }

  startDrain(record);

  return sequence;
}

/** Admit one contiguous source batch before its prepared local publication, then drain it. */
export function appendDevelopmentControlObservationBatch(
  session: DevelopmentControlSession,
  values: readonly DevelopmentControlObservationPayload[],
  publishPrepared: () => void,
): readonly number[] | undefined {
  const record = sessionRecord(session);

  if (
    record.batchPublicationPending ||
    record.batchPublicationFailed ||
    record.state === "source-sealed" ||
    record.state === "sender-ended" ||
    record.state === "document-ended" ||
    !Array.isArray(values) ||
    typeof publishPrepared !== "function" ||
    values.length > Number.MAX_SAFE_INTEGER - record.lastProduced
  )
    return undefined;

  const connection =
    record.registered?.connection ?? record.currentTransport?.id ?? record.reservedConnectionId;

  if (!connection || !connectionCanRepresentControl(record, connection)) return undefined;

  const bodies: DevelopmentControlObservationBodyV6[] = [];
  const sequences: number[] = [];

  for (let index = 0; index < values.length; index++) {
    let payload: DevelopmentControlObservationPayload | undefined;
    let body: DevelopmentControlObservationBodyV6 | undefined;

    try {
      payload = decodeDevelopmentControlPayload(values[index]);

      if (payload)
        body = observationBodyFor(record, connection, record.lastProduced + index + 1, payload);
    } catch {
      return undefined;
    }

    if (!payload || !body) return undefined;

    bodies.push(body);
    sequences.push(record.lastProduced + index + 1);
  }

  const result = Object.freeze(sequences);

  const previousLastProduced = record.lastProduced;
  let inserted = 0;

  record.batchPublicationPending = true;

  try {
    for (; inserted < sequences.length; inserted++)
      nativeReflectApply(nativeMapSet, record.log, [sequences[inserted]!, bodies[inserted]!]);
  } catch (cause) {
    const failures: unknown[] = [cause];

    for (let index = 0; index <= inserted && index < sequences.length; index++) {
      try {
        nativeReflectApply(nativeMapDelete, record.log, [sequences[index]!]);
      } catch (cleanupFailure) {
        failures.push(cleanupFailure);
      }
    }

    record.batchPublicationPending = false;

    if (failures.length > 1) {
      record.batchPublicationFailed = true;
      throw new AggregateError(
        failures,
        "Control batch admission and unsent log cleanup both failed",
      );
    }

    return undefined;
  }

  if (sequences.length) record.lastProduced = sequences[sequences.length - 1]!;

  try {
    publishPrepared();
  } catch (cause) {
    const failures: unknown[] = [cause];

    for (const sequence of sequences) {
      try {
        nativeReflectApply(nativeMapDelete, record.log, [sequence]);
      } catch (cleanupFailure) {
        failures.push(cleanupFailure);
      }
    }

    if (failures.length === 1) record.lastProduced = previousLastProduced;
    record.batchPublicationFailed = true;
    record.batchPublicationPending = false;

    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Control batch publication and unsent log cleanup both failed",
      );

    throw cause;
  }

  record.batchPublicationPending = false;

  try {
    startDrain(record);
  } catch (cause) {
    record.delivery = "failed-until-transport-change";
    record.lastOutcome = {
      kind: "failed",
      stage: "fetch",
      cause,
      acknowledgedThrough: record.acknowledgedThrough,
    };
  }

  return result;
}

/** Stop producers after their actual final facts have been admitted. */
export function sealDevelopmentControlSource(session: DevelopmentControlSession): void {
  const record = sessionRecord(session);

  if (record.state === "sender-ended" || record.state === "document-ended") return;

  record.state = "source-sealed";
  startDrain(record);
}

/** Read the last genuine transport outcome without changing cleanup or server authority. */
export function readDevelopmentDeliveryOutcome(
  session: DevelopmentControlSession,
): DevelopmentDeliveryOutcome | undefined {
  return sessionRecord(session).lastOutcome;
}
