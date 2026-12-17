import http2 from "node:http2";
import { createHash } from "node:crypto";

const frameSeven = Buffer.from("00000000020807", "hex");
const frameEight = Buffer.from("00000000020808", "hex");
const frameZero = Buffer.from("0000000000", "hex");
const richStatus = Buffer.from(
  "0807120664656e6965641a3a0a2f747970652e676f6f676c65617069732e636f6d2f676f6f676c652e70726f746f6275662e537472696e6756616c756512070a0570726f6f66",
  "hex",
);

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}

function stringHeader(headers, name) {
  const value = headers[name];

  return Array.isArray(value) ? value[0] : value;
}

function headerPairs(rawHeaders, headers) {
  if (Array.isArray(rawHeaders) && rawHeaders.length % 2 === 0) {
    const pairs = [];

    for (let index = 0; index < rawHeaders.length; index += 2) {
      pairs.push([rawHeaders[index].toLowerCase(), rawHeaders[index + 1]]);
    }

    return pairs;
  }

  if (headers === undefined)
    throw new TypeError("The raw peer requires actual request header pairs");

  return Object.entries(headers).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((entry) => [name.toLowerCase(), entry]),
  );
}

function frameHex(value) {
  return value.toString("hex");
}

function completeFrames(bytes, label) {
  const frames = [];
  let offset = 0;

  while (offset < bytes.length) {
    if (bytes.length - offset < 5) throw new Error("Request ended inside a gRPC frame header");

    const length = bytes.readUInt32BE(offset + 1);
    const end = offset + 5 + length;

    if (bytes[offset] !== 0 || end > bytes.length)
      throw new Error("Request ended inside a gRPC frame body");

    const frame = bytes.subarray(offset, end);

    if (frame.length > 64 * 1024) {
      const body = frame.subarray(5);

      if (
        label !== "backpressure" ||
        frame.length !== 700_009 ||
        body.length !== 700_004 ||
        body[0] !== 0x0a ||
        body[1] !== 0xe0 ||
        body[2] !== 0xdc ||
        body[3] !== 0x2a
      ) {
        throw new Error("Large request frame did not match the bounded StringValue wire shape");
      }

      for (let index = 4; index < body.length; index += 1) {
        if (body[index] !== 0x78)
          throw new Error("Large request StringValue did not contain the expected ASCII payload");
      }

      frames.push({
        byteLength: frame.length,
        sha256: createHash("sha256").update(frame).digest("hex"),
      });
    } else frames.push(frame);

    offset = end;
  }

  return frames.map((frame) => (Buffer.isBuffer(frame) ? frameHex(frame) : frame));
}

function fragment(frame) {
  if (frame.length === 5) return [frame.subarray(0, 2), frame.subarray(2)];

  return [frame.subarray(0, 1), frame.subarray(1, 4), frame.subarray(4)];
}

function writeChunks(stream, chunks) {
  for (const chunk of chunks) stream.write(chunk);
}

function responseHeaders(extra = {}) {
  return {
    ":status": 200,
    "content-type": "application/grpc+proto",
    ...extra,
  };
}

function sendResponse(call, frames, trailers, extraHeaders = {}, splitFrames = false) {
  const stream = call.stream;
  const headers = responseHeaders(extraHeaders);

  call.responseHeaders = headerPairs(undefined, headers);
  call.responseFrames = frames.map(frameHex);
  call.responseTrailers = Object.entries(trailers).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((entry) => [name.toLowerCase(), entry]),
  );

  stream.respond(headers, { waitForTrailers: true });
  stream.once("wantTrailers", () => stream.sendTrailers(trailers));

  for (const frame of frames) writeChunks(stream, splitFrames ? fragment(frame) : [frame]);

  stream.end();
}

async function respondAfterInput(call, terminalGates) {
  const label = call.label;

  if (label === "held" || label === "held-null" || label === "held-opening") return;

  if (label === "public-a" || label === "public-b" || label === "public-c") {
    await terminalGates.get(label).promise;

    const finalFrame = label === "public-a" ? frameEight : frameSeven;

    call.responseFrames.push(frameHex(finalFrame));
    call.responseTrailers = [["grpc-status", "0"]];

    call.stream.write(finalFrame);
    call.stream.end();

    return;
  }

  if (
    label === "backpressure" ||
    label === "default-capacity" ||
    label === "deadline-before-handoff"
  ) {
    sendResponse(call, [frameSeven], { "grpc-status": "0" }, {}, true);

    return;
  }

  if (label === "server-success" || label === "server-late-error") {
    const stream = call.stream;
    const headers = responseHeaders();
    const trailers =
      label === "server-success"
        ? { "grpc-status": "0" }
        : {
            "grpc-status": "7",
            "grpc-message": "permission%20denied",
            "x-fixture-late-error": "after-first-value",
          };

    call.responseHeaders = headerPairs(undefined, headers);
    call.responseFrames = [frameHex(frameSeven)];

    stream.respond(headers, { waitForTrailers: true });
    stream.once("wantTrailers", () => stream.sendTrailers(trailers));
    stream.write(frameSeven);

    await terminalGates.get(label).promise;

    if (label === "server-success") {
      call.responseFrames.push(frameHex(frameZero));

      stream.write(frameZero);
    }

    call.responseTrailers = Object.entries(trailers).flatMap(([name, value]) => [
      [name.toLowerCase(), value],
    ]);

    stream.end();

    return;
  }

  await terminalGates.get(label).promise;

  if (label === "unary-query" || label === "unary-mutation") {
    sendResponse(call, [frameSeven], { "grpc-status": "0" });

    return;
  }

  if (label === "success") {
    sendResponse(
      call,
      [frameSeven],
      {
        "grpc-status": "0",
        "x-fixture-repeat": ["tail-one", "tail-two"],
        "x-fixture-data-bin-bin": Buffer.from([0, 1, 254]).toString("base64"),
      },
      { "x-fixture-head": ["head-one", "head-two"] },
      true,
    );

    return;
  }

  if (label === "isolated") {
    sendResponse(call, [frameEight], { "grpc-status": "0" }, {}, true);

    return;
  }

  if (label === "native-error") {
    sendResponse(
      call,
      [],
      {
        "grpc-status": "7",
        "grpc-message": "permission%20denied",
        "grpc-status-details-bin": richStatus.toString("base64"),
        "x-fixture-repeat": ["error-one", "error-two"],
        "x-fixture-data-bin-bin": Buffer.from([3, 0, 255]).toString("base64"),
      },
      { "x-fixture-head": ["error-head-one", "error-head-two"] },
    );

    return;
  }

  if (label === "invalid-status") {
    sendResponse(call, [], { "grpc-status": "17", "grpc-message": "invalid" });

    return;
  }

  if (label === "zero-responses") {
    sendResponse(call, [], { "grpc-status": "0" });

    return;
  }

  if (label === "two-responses") {
    sendResponse(call, [frameSeven, frameZero], { "grpc-status": "0" }, {}, true);

    return;
  }

  throw new Error(`No raw gRPC response plan for ${label}`);
}

/** Start an independent raw HTTP/2 gRPC peer for the native channel tests. */
export async function startGrpcChannelServerFixture() {
  const server = http2.createServer();
  const calls = [];
  const events = [];
  const serverErrors = [];
  const streams = new Set();
  const sessions = new Set();
  const eventWaiters = new Map();
  const clientByteCounts = new Map();
  const clientByteWaiters = new Map();
  const terminalGates = new Map();

  function eventKey(name, label) {
    return `${name}\u0000${label}`;
  }

  function emit(event) {
    events.push(event);

    const waiters = eventWaiters.get(eventKey(event.name, event.label));

    if (waiters === undefined) return;

    eventWaiters.delete(eventKey(event.name, event.label));

    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(event);
    }
  }

  function waitForEvent(name, label, timeoutMs = 10_000) {
    const existing = events.find((event) => event.name === name && event.label === label);

    if (existing !== undefined) return Promise.resolve(existing);

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return Promise.reject(new TypeError("event timeout must be a positive finite number"));
    }

    return new Promise((resolve, reject) => {
      const key = eventKey(name, label);
      const waiters = eventWaiters.get(key) ?? new Set();
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);

          if (waiters.size === 0) eventWaiters.delete(key);

          reject(new Error(`timed out waiting for ${name} for ${label}`));
        }, timeoutMs),
      };

      waiters.add(waiter);
      eventWaiters.set(key, waiters);
    });
  }

  function reportClientBytes(label, cumulativeBytes) {
    const previous = clientByteCounts.get(label) ?? 0;

    if (!Number.isSafeInteger(cumulativeBytes) || cumulativeBytes <= previous) {
      serverErrors.push(`invalid client data byte count for ${label}: ${cumulativeBytes}`);

      return;
    }

    clientByteCounts.set(label, cumulativeBytes);

    const waiters = clientByteWaiters.get(label);

    if (waiters === undefined) return;

    const waitersToResolve = [...waiters];

    for (const waiter of waitersToResolve) {
      if (cumulativeBytes < waiter.cumulativeBytes) continue;

      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(cumulativeBytes);
    }

    if (waiters.size === 0) clientByteWaiters.delete(label);
  }

  function waitForClientBytes(label, cumulativeBytes, timeoutMs = 10_000) {
    const observed = clientByteCounts.get(label) ?? 0;

    if (observed >= cumulativeBytes) return Promise.resolve(observed);

    if (
      !Number.isSafeInteger(cumulativeBytes) ||
      cumulativeBytes <= 0 ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0
    ) {
      return Promise.reject(
        new TypeError("client data boundary must be a positive finite byte count"),
      );
    }

    return new Promise((resolve, reject) => {
      const waiters = clientByteWaiters.get(label) ?? new Set();
      const waiter = {
        cumulativeBytes,
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);

          if (waiters.size === 0) clientByteWaiters.delete(label);

          reject(
            new Error(`timed out waiting for ${label} response bytes through ${cumulativeBytes}`),
          );
        }, timeoutMs),
      };

      waiters.add(waiter);
      clientByteWaiters.set(label, waiters);
    });
  }

  async function sendObservedFrame(stream, label, frame, cumulativeEnds, precedingBytes = 0) {
    let previousEnd = 0;

    for (const end of cumulativeEnds) {
      stream.write(frame.subarray(previousEnd, end));
      await waitForClientBytes(label, precedingBytes + end);
      previousEnd = end;
    }
  }

  function requestCall(label) {
    const call = calls.find((candidate) => candidate.label === label);

    if (call === undefined) throw new Error(`No raw request stream exists for ${label}`);

    return call;
  }

  function terminalGate(label) {
    let gate = terminalGates.get(label);

    if (gate === undefined) {
      gate = deferred();
      terminalGates.set(label, gate);
    }

    return gate;
  }

  server.on("session", (session) => {
    sessions.add(session);
    session.once("close", () => sessions.delete(session));
    session.on("error", (cause) => serverErrors.push(`${cause.name}: ${cause.message}`));
  });

  server.on("stream", (stream, headers, _flags, rawHeaders) => {
    const label = stringHeader(headers, "x-fixture-case") ?? "unlabelled";
    const call = {
      label,
      path: String(stringHeader(headers, ":path") ?? ""),
      requestHeaders: headerPairs(rawHeaders),
      requestFrames: [],
      requestBytesReceived: 0,
      responseFrames: [],
      responseHeaders: [],
      responseTrailers: [],
      closeCode: undefined,
      requestErrors: [],
      stream,
    };
    const requestChunks = [];

    calls.push(call);
    streams.add(stream);
    terminalGate(label);
    emit({ name: "request-started", label, path: call.path, callIndex: calls.length - 1 });

    stream.on("data", (chunk) => {
      call.requestBytesReceived += chunk.byteLength;
      requestChunks.push(Buffer.from(chunk));
    });
    if (label === "early-terminal" || label === "backpressure") stream.pause();
    stream.on("error", (cause) => {
      call.requestErrors.push(`${cause.name}: ${cause.message}`);
    });
    stream.once("close", () => {
      call.closeCode = stream.rstCode;
      streams.delete(stream);
      emit({ name: "request-closed", label, path: call.path, closeCode: call.closeCode });
    });
    stream.once("end", () => {
      try {
        call.requestFrames = completeFrames(Buffer.concat(requestChunks), label);
      } catch (cause) {
        serverErrors.push(`${cause.name}: ${cause.message}`);
      }

      emit({ name: "request-ended", label, path: call.path, requestFrames: call.requestFrames });

      if (label === "bidi") {
        call.responseFrames.push(frameHex(frameZero));
        call.responseTrailers = [
          ["grpc-status", "0"],
          ["x-fixture-trailer", "bidi-tail"],
        ];
        void sendObservedFrame(stream, label, frameZero, [1, 4, 5], frameSeven.length)
          .then(() => stream.end())
          .catch((cause) => serverErrors.push(`${cause.name}: ${cause.message}`));

        return;
      }

      void respondAfterInput(call, terminalGates).catch((cause) => {
        serverErrors.push(`${cause.name}: ${cause.message}`);
      });
    });

    if (label === "public-a" || label === "public-b" || label === "public-c") {
      const headersOut = responseHeaders();
      const initialFrame =
        label === "public-a" ? frameSeven : label === "public-b" ? frameZero : frameEight;

      call.responseHeaders = headerPairs(undefined, headersOut);
      call.responseFrames.push(frameHex(initialFrame));

      stream.respond(headersOut, { waitForTrailers: true });
      stream.once("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
      stream.write(initialFrame);
    } else if (label === "held" || label === "held-null" || label === "held-opening") {
      const headersOut = responseHeaders();

      call.responseHeaders = headerPairs(undefined, headersOut);
      call.responseFrames.push(frameHex(frameSeven));
      stream.respond(headersOut);
      stream.write(frameSeven);
    } else if (label === "bidi") {
      const headersOut = responseHeaders({ "x-fixture-head": ["bidi-head-one", "bidi-head-two"] });

      call.responseHeaders = headerPairs(undefined, headersOut);
      call.responseFrames.push(frameHex(frameSeven));
      stream.respond(headersOut, { waitForTrailers: true });
      stream.once("wantTrailers", () =>
        stream.sendTrailers({
          "grpc-status": "0",
          "x-fixture-trailer": "bidi-tail",
        }),
      );
      void sendObservedFrame(stream, label, frameSeven, [1, 4, 6, 7]).catch((cause) =>
        serverErrors.push(`${cause.name}: ${cause.message}`),
      );
    }
  });

  server.on("error", (cause) => serverErrors.push(`${cause.name}: ${cause.message}`));

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();

  if (address === null || typeof address === "string")
    throw new Error("HTTP/2 peer did not bind an ephemeral TCP port");

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    observations: {
      get calls() {
        return calls.map(({ stream: _stream, ...call }) => call);
      },
      events,
      serverErrors,
    },
    waitForEvent,
    reportClientBytes,
    resumeRequest(label) {
      requestCall(label).stream.resume();
    },
    releaseEarlyTerminal(label) {
      const call = requestCall(label);
      const headers = responseHeaders({
        "grpc-status": "7",
        "grpc-message": "permission%20denied",
        "x-fixture-early-terminal": "before-input-end",
      });

      call.responseFrames = [];
      call.responseTrailers = [];
      call.stream.respond(headers, { endStream: true });
    },
    releaseTerminal(label) {
      terminalGate(label).resolve(undefined);
    },
    writeHeldResponse() {
      const call = requestCall("held");

      call.responseFrames.push(frameHex(frameEight));
      call.stream.write(frameEight);
    },
    async close() {
      const closeObservers = [];
      const resourcesClosed = Promise.all(
        [...streams, ...sessions].map(
          (resource) =>
            new Promise((resolve) => {
              const onClose = () => resolve(undefined);

              resource.once("close", onClose);
              closeObservers.push(() => resource.off("close", onClose));
            }),
        ),
      );

      for (const stream of streams) {
        try {
          stream.close(http2.constants.NGHTTP2_CANCEL);
        } catch (cause) {
          serverErrors.push(`${cause.name}: ${cause.message}`);
        }
      }

      for (const session of sessions) {
        try {
          session.destroy();
        } catch (cause) {
          serverErrors.push(`${cause.name}: ${cause.message}`);
        }
      }

      for (const [key, waiters] of eventWaiters) {
        for (const waiter of waiters) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error("raw HTTP/2 peer closed before the requested event"));
        }

        eventWaiters.delete(key);
      }

      for (const [label, waiters] of clientByteWaiters) {
        for (const waiter of waiters) {
          clearTimeout(waiter.timer);
          waiter.reject(
            new Error(`raw HTTP/2 peer closed before receiving ${label} response bytes`),
          );
        }

        clientByteWaiters.delete(label);
      }

      let timer;
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("raw HTTP/2 peer did not close within its cleanup bound")),
          2_000,
        );
      });

      try {
        await Promise.race([
          Promise.all([
            resourcesClosed,
            new Promise((resolve, reject) => {
              server.close((cause) => {
                if (cause) reject(cause);
                else resolve(undefined);
              });
            }),
          ]),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);

        for (const stop of closeObservers) stop();
      }

      if (streams.size !== 0 || sessions.size !== 0) {
        throw new Error(
          `raw HTTP/2 peer retained ${streams.size} streams and ${sessions.size} sessions`,
        );
      }
    },
  };
}
