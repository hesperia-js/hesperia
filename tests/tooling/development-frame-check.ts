import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const development = new URL("../../packages/tooling/dist/development/", import.meta.url);
const client: typeof import("../../packages/tooling/dist/project-worker-client.js") = await import(
  new URL("project-worker-client.js", development).href
);
const { devProject }: typeof import("../../packages/tooling/dist/server.js") = await import(
  new URL("server.js", development).href
);
const mode = process.argv[2];
const heldWatchFrame = mode === "watch-frame-cancel" || mode === "watch-frame-disconnect";
const watched = heldWatchFrame || mode === "watch-cancel" || mode === "malformed";
const complete = mode === "complete" || mode === "chunk-complete" || mode === "seal-complete";
const chunkCase = mode?.startsWith("chunk-") === true;
const sealCase = mode?.startsWith("seal-") === true;
let firstBodyHeader: { requestId: unknown; frameId: unknown } | undefined;
let sealObserved = false;
let heldSeal: Bun.Subprocess | undefined;

function interruptSeal() {
  if (!sealObserved || !heldSeal) return;
  const sender = heldSeal;

  heldSeal = undefined;

  if (mode === "seal-disconnect") sender.disconnect();
  else {
    assert.equal(mode, "seal-cancel");
    abortOwner();
  }
}
const browserCase = mode === "browser-preparation-cancel" || mode === "browser-peer-disconnect";
const root = await mkdtemp(join(tmpdir(), "hesperia-development-frame-"));
const requestId = randomUUID();
const controller = new AbortController();
const reason = new Error("Owner retired before the first body");
const events: string[] = [];

type LifecycleObserver = NonNullable<Parameters<typeof client.runDevelopmentProjectWorker>[8]>;
type CancellationObserver = NonNullable<Parameters<typeof client.runDevelopmentProjectWorker>[9]>;

const cancellation: { afterEvents: number; event: Parameters<CancellationObserver>[0] }[] = [];
const lifecycle: { afterEvents: number; event: Parameters<LifecycleObserver>[0] }[] = [];
let pendingBoundary:
  | { kind: "chunk" | "seal" | "browser-prepared"; afterEvents: number }
  | undefined;
let workerFailure: unknown;
const observeLifecycle: LifecycleObserver | undefined =
  mode === "seal-cancel" || mode === "chunk-cancel" || mode === "browser-preparation-cancel"
    ? (event) => {
        if (lifecycle.length < 4) lifecycle.push({ afterEvents: events.length, event });
      }
    : undefined;
const observeCancellation: CancellationObserver | undefined =
  observeLifecycle &&
  ((event) => {
    if (cancellation.length < 2) cancellation.push({ afterEvents: events.length, event });
  });

function failureKind(error: unknown): string {
  if (error === reason) return "owner-reason";
  if (error === undefined) return "absent";
  if (!(error instanceof Error)) return "non-error";

  switch (error.message) {
    case "development IPC body chunk must be a record":
      return "missing-body-chunk";
    case "development IPC metadata seal must be a record":
      return "missing-metadata-seal";
    case "Development project worker cancellation and operation failed":
      return "cancellation-and-operation";
    case "Development project worker cancellation and retirement failed":
      return "cancellation-and-retirement";
    case "Development SSR operation and worker retirement failed":
      return "operation-and-retirement";
    case "Development worker IPC channel is closed":
      return "ipc-closed";
  }

  if (/^Development project worker exited -?\d+ after cancellation$/u.test(error.message))
    return "nonzero-exit-after-cancellation";

  return error instanceof TypeError ? "other-type-error" : "other-error";
}

function summarizeFailure(error: unknown, depth = 0): object {
  const kind = failureKind(error);

  if (!(error instanceof AggregateError) || depth === 2) return { kind };

  return {
    kind,
    causeIsOwner: error.cause === reason,
    causeKind: failureKind(error.cause),
    errorCount: error.errors.length,
    errors: error.errors.slice(0, 3).map((item: unknown) => summarizeFailure(item, depth + 1)),
  };
}
const spawn = Bun.spawn;
let worker: Bun.Subprocess | undefined;
let held = false;
let pendingObserved = false;
let heldChunk:
  | {
      message: Record<string, unknown>;
      sender: Bun.Subprocess;
      ipc: (message: object, sender: Bun.Subprocess) => void;
    }
  | undefined;

function interruptChunk() {
  if (!pendingObserved || !heldChunk) return;

  const { message, sender, ipc } = heldChunk;

  heldChunk = undefined;

  if (mode === "chunk-disconnect") {
    sender.disconnect();
  } else if (mode === "chunk-wrong" || mode === "chunk-invalid-request") {
    const foreignRequestId =
      requestId !== "00000000-0000-4000-8000-000000000000"
        ? "00000000-0000-4000-8000-000000000000"
        : "00000000-0000-4000-8000-000000000001";
    const wrongRequestId = mode === "chunk-wrong" ? foreignRequestId : requestId + "-wrong";

    ipc({ ...message, requestId: wrongRequestId }, sender);
    events.push("wrong-chunk");
  } else {
    assert.equal(mode, "chunk-cancel");
    abortOwner();
  }
}

function abortOwner() {
  events.push("abort");
  controller.abort(reason);
}

function interceptSpawn(...args: unknown[]) {
  const options = args[1];

  if (
    typeof options !== "object" ||
    options === null ||
    !("cwd" in options) ||
    options.cwd !== root ||
    !("ipc" in options) ||
    typeof options.ipc !== "function" ||
    !("onDisconnect" in options) ||
    typeof options.onDisconnect !== "function" ||
    worker !== undefined
  )
    return Reflect.apply(spawn, Bun, args);

  const { ipc, onDisconnect } = options;

  args[1] = {
    ...options,
    ipc(message: Record<string, unknown>, sender: Bun.Subprocess) {
      if (held) return;

      if (
        message.kind === "development-worker-wire-begin-v1" &&
        Number(message.bodyCount) > 0 &&
        !events.includes("header")
      ) {
        assert.equal(sender, worker);

        if (!complete) assert.equal(message.requestId, requestId);

        assert.equal(message.frameId, watched ? 1 : 0);

        if (heldWatchFrame) {
          assert.deepEqual(events, ["watch"]);
          assert.equal(sender.exitCode, null);
          assert.equal(sender.signalCode, null);
          assert.equal(sender.killed, false);
          events.push("frame-held");
          held = true;

          if (mode === "watch-frame-disconnect") sender.disconnect();
          else abortOwner();

          return;
        }

        ipc(message, sender);
        events.push("header");
        return;
      }

      if (sealCase && message.kind === "development-worker-wire-metadata-seal-v1") {
        if (complete && events.includes("seal")) return ipc(message, sender);

        assert.equal(sender, worker);
        assert.ok(firstBodyHeader);
        assert.equal(message.requestId, firstBodyHeader.requestId);
        assert.equal(message.frameId, firstBodyHeader.frameId);
        assert.equal(sender.exitCode, null);
        assert.equal(sender.signalCode, null);
        events.push("seal");
        if (complete) return ipc(message, sender);
        held = true;
        heldSeal = sender;
        interruptSeal();
        return;
      }

      if (
        chunkCase &&
        message.kind === "development-worker-wire-body-chunk-v1" &&
        events.at(-1) === "body"
      ) {
        assert.equal(sender, worker);
        if (!complete) assert.equal(message.requestId, requestId);
        assert.equal(message.frameId, watched ? 1 : 0);
        assert.equal(message.bodyId, 0);
        assert.equal(message.sequence, 0);
        assert.ok(message.bytes instanceof Uint8Array);
        assert.ok(message.bytes.byteLength > 0);
        assert.equal(sender.exitCode, null);
        assert.equal(sender.signalCode, null);
        assert.equal(controller.signal.aborted, false);
        events.push("chunk");

        if (mode === "chunk-complete") return ipc(message, sender);

        // The receiver and sender may reach this boundary in either order.
        held = true;
        heldChunk = {
          message,
          sender,
          ipc: (value, child) => Reflect.apply(ipc, undefined, [value, child]),
        };
        interruptChunk();
        return;
      }

      if (message.kind !== "development-worker-wire-body-begin-v1" || events.at(-1) !== "header")
        return ipc(message, sender);

      assert.equal(sender, worker);
      assert.equal(message.frameId, watched ? 1 : 0);

      if (!complete) assert.equal(message.requestId, requestId);

      assert.equal(message.bodyId, 0);
      assert.equal(sender.exitCode, null);
      assert.equal(sender.signalCode, null);
      assert.equal(controller.signal.aborted, false);
      events.push("body");

      if (sealCase) firstBodyHeader = { requestId: message.requestId, frameId: message.frameId };

      if (complete || chunkCase || sealCase || browserCase) return ipc(message, sender);

      // Hold the body and any already-buffered chunks. The worker needs an ACK to advance.
      held = true;

      if (mode === "disconnect") {
        sender.disconnect();
        return;
      }

      if (mode === "exit") {
        sender.kill("SIGKILL");
        return;
      }

      if (mode === "malformed") {
        ipc({ ...message, bodyId: 1 }, sender);
        events.push("wrong-body");
      }

      abortOwner();
    },
    onDisconnect(...values: unknown[]) {
      Reflect.apply(onDisconnect, this, values);
      events.push("disconnect");

      if (
        mode === "disconnect" ||
        mode === "watch-frame-disconnect" ||
        mode === "chunk-disconnect" ||
        mode === "seal-disconnect" ||
        mode === "browser-peer-disconnect"
      ) {
        assert.ok(worker);
        assert.equal(worker.exitCode, null);
        assert.equal(worker.signalCode, null);
        assert.equal(worker.killed, false);
        abortOwner();
      }
    },
  };

  worker = Reflect.apply(spawn, Bun, args) as Bun.Subprocess;
  return worker;
}

async function checkTransfer() {
  if (complete) {
    const server = await devProject(root, { port: 0 });

    try {
      const response = await fetch(server.url, { headers: { accept: "text/html" } });

      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/iu);

      const shell = await response.text();

      assert.ok(shell.includes('name="hesperia-development-publication"'));
      assert.ok(shell.includes('<script type="module" src="/_hesperia/client.js"></script>'));
      assert.ok(shell.includes('src="/_hesperia/startup.js"'));

      const startup = await fetch(new URL("/_hesperia/startup.js", server.url));

      assert.equal(startup.status, 200);
      assert.ok((await startup.text()).includes('await start("/",'));

      const ordinary = await fetch(server.url);

      assert.equal(ordinary.status, 404);
      assert.equal(await ordinary.text(), "");
    } finally {
      await server.close();
    }

    if (mode === "seal-complete") assert.ok(events.includes("seal"));
    assert.deepEqual(
      events.slice(0, chunkCase ? 3 : 2),
      chunkCase ? ["header", "body", "chunk"] : ["header", "body"],
    );
    assert.equal(controller.signal.aborted, false);
    return;
  }

  const failure = await client
    .runDevelopmentProjectWorker(
      root,
      requestId,
      async () => {
        throw new Error("Unexpected SSR preparation");
      },
      controller.signal,
      async (watch) => {
        assert.equal(watch.kind, "file");
        events.push("watch");
      },
      undefined,
      (read) => {
        if (!chunkCase || complete) return;
        assert.deepEqual(read, { requestId, frameId: 0, bodyId: 0, sequence: 0 });
        assert.ok(events.includes("body"));
        assert.equal(pendingObserved, false);
        pendingObserved = true;

        if (observeLifecycle) pendingBoundary = { kind: "chunk", afterEvents: events.length };

        interruptChunk();
      },
      (read) => {
        if (!sealCase || complete) return;
        assert.deepEqual(read, { requestId, frameId: 0 });
        assert.ok(events.includes("body"));
        assert.equal(sealObserved, false);
        sealObserved = true;

        if (observeLifecycle) pendingBoundary = { kind: "seal", afterEvents: events.length };

        interruptSeal();
      },
      observeLifecycle,
      observeCancellation,
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );

  if (observeLifecycle) workerFailure = failure;

  if (mode === "seal-cancel" || mode === "seal-disconnect") {
    assert.equal(sealObserved, true);
    assert.equal(controller.signal.reason, reason);
    assert.deepEqual(
      events,
      mode === "seal-cancel"
        ? ["header", "body", "seal", "abort", "disconnect"]
        : ["header", "body", "seal", "disconnect", "abort"],
    );

    if (mode === "seal-cancel") assert.equal(failure, reason);
    else {
      assert.ok(failure instanceof AggregateError);
      assert.equal(failure.errors[0], reason);
      assert.ok(failure.errors[1] instanceof TypeError);
      assert.equal(failure.errors[1].message, "development IPC metadata seal must be a record");
      assert.ok(worker);
      const exit = await worker.exited;

      assert.notEqual(exit, 0);
      assert.equal(worker.signalCode, "SIGTERM");
    }

    return;
  }

  if (mode === "chunk-cancel") {
    assert.deepEqual(events, ["header", "body", "chunk", "abort", "disconnect"]);
    assert.equal(controller.signal.reason, reason);
    assert.equal(failure, reason);
    return;
  }

  if (mode === "chunk-disconnect") {
    assert.deepEqual(events, ["header", "body", "chunk", "disconnect", "abort"]);
    assert.equal(controller.signal.reason, reason);
    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors[0], reason);
    assert.ok(failure.errors[1] instanceof TypeError);
    assert.equal(failure.errors[1].message, "development IPC body chunk must be a record");
    return;
  }

  if (mode === "chunk-wrong" || mode === "chunk-invalid-request") {
    assert.deepEqual(events, ["header", "body", "chunk", "wrong-chunk", "disconnect"]);
    assert.equal(controller.signal.aborted, false);
    assert.ok(failure instanceof TypeError);
    assert.equal(
      failure.message,
      mode === "chunk-wrong"
        ? "Development worker IPC message crossed its retained request identity"
        : "Development worker IPC message has an invalid request identity",
    );
    return;
  }

  if (mode === "exit") {
    assert.deepEqual(events, ["header", "body", "disconnect"]);
    assert.equal(controller.signal.aborted, false);
    assert.ok(failure instanceof TypeError);
    assert.equal(failure.message, "development IPC body header must be a record");
    return;
  }

  assert.equal(controller.signal.reason, reason);

  if (heldWatchFrame) {
    if (mode === "watch-frame-cancel") {
      assert.deepEqual(events, ["watch", "frame-held", "abort", "disconnect"]);
      assert.equal(failure, reason);
    } else {
      assert.deepEqual(events, ["watch", "frame-held", "disconnect", "abort"]);
      assert.ok(failure instanceof AggregateError);
      assert.equal(failure.errors[0], reason);
      assert.ok(failure.errors[1] instanceof Error);
      assert.equal(
        failure.errors[1].message,
        "Development project worker returned no framed result",
      );
    }

    return;
  }

  if (mode === "cancel" || mode === "watch-cancel") {
    assert.deepEqual(events, [
      ...(watched ? ["watch"] : []),
      "header",
      "body",
      "abort",
      "disconnect",
    ]);
    assert.equal(failure, reason);
    return;
  }

  if (mode === "malformed") {
    assert.deepEqual(events, ["watch", "header", "body", "wrong-body", "abort", "disconnect"]);
    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors[0], reason);
    assert.ok(failure.errors[1] instanceof TypeError);
    assert.equal(
      failure.errors[1].message,
      "Development IPC body header crossed its frame or declared invalid bytes",
    );
    return;
  }

  assert.equal(mode, "disconnect");
  assert.deepEqual(events, ["header", "body", "disconnect", "abort"]);
  assert.ok(failure instanceof AggregateError);
  assert.equal(failure.errors[0], reason);
  assert.ok(failure.errors[1] instanceof TypeError);
  assert.equal(failure.errors[1].message, "development IPC body header must be a record");
}

async function checkBrowserPreparationCancel() {
  let release: (() => void) | undefined;
  let prepared = false;

  try {
    const failure = await client
      .runDevelopmentProjectWorker(
        root,
        requestId,
        async () => {
          throw new Error("Unexpected SSR preparation");
        },
        controller.signal,
        undefined,
        (input) => {
          assert.ok(worker);
          if (input.attempt.kind !== "worker") throw new Error("Expected worker attempt");
          assert.equal(input.attempt.child, worker);
          assert.equal(worker.exitCode, null);
          assert.equal(worker.signalCode, null);
          assert.equal(prepared, false);
          prepared = true;
          events.push("browser-prepared");

          if (observeLifecycle)
            pendingBoundary = { kind: "browser-prepared", afterEvents: events.length };

          const waiting = new Promise<never>((_resolve, reject) => {
            const onAbort = () => reject(reason);

            controller.signal.addEventListener("abort", onAbort, { once: true });
            release = () => {
              controller.signal.removeEventListener("abort", onAbort);
              reject(reason);
            };
          });

          if (mode === "browser-peer-disconnect") worker.disconnect();
          else queueMicrotask(abortOwner);

          return waiting;
        },
        undefined,
        undefined,
        observeLifecycle,
        observeCancellation,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    if (observeLifecycle) workerFailure = failure;

    assert.equal(prepared, true);

    if (mode === "browser-peer-disconnect") {
      assert.deepEqual(events.slice(-2), ["disconnect", "abort"]);
      assert.ok(failure instanceof AggregateError);
      assert.equal(failure.errors[0], reason);
      const retirement = failure.errors[1];

      assert.ok(retirement instanceof AggregateError);
      assert.equal(
        retirement.message,
        "Development project worker cancellation and retirement failed",
      );
      assert.ok(worker);
      const exit = await worker.exited;

      assert.notEqual(exit, 0);
      assert.ok(
        retirement.errors.some(
          (error: unknown) =>
            error instanceof Error &&
            error.message === `Development project worker exited ${exit} after cancellation`,
        ),
      );
    } else {
      assert.equal(failure, reason);
    }

    assert.ok(worker);
    await worker.exited;
    assert.equal(worker.signalCode, "SIGTERM");
    assert.ok(events.includes("disconnect"));
  } finally {
    release?.();
  }
}

async function checkMalformedSeal() {
  const frame = { kind: "fixture", value: 7 };
  const messages: unknown[] = [];
  const expectedAcks: unknown[] = [];

  await client.writeDevelopmentWorkerIpcFrame(
    requestId,
    0,
    frame,
    (message) => {
      assert.ok(typeof message === "object" && message !== null && "kind" in message);
      const record = message as Record<string, unknown>;
      const kind = record.kind;

      if (kind === "development-worker-wire-metadata-chunk-v1")
        expectedAcks.push({
          kind: "development-worker-wire-ack-v1",
          requestId,
          frameId: 0,
          phase: "metadata-chunk",
          bodyId: -1,
          sequence: record.sequence,
        });
      else if (kind === "development-worker-wire-metadata-seal-v1")
        expectedAcks.push({
          kind: "development-worker-wire-ack-v1",
          requestId,
          frameId: 0,
          phase: "metadata-seal",
          bodyId: -1,
          sequence: -1,
        });
      else if (kind === "development-worker-wire-frame-end-v1")
        expectedAcks.push({
          kind: "development-worker-wire-ack-v1",
          requestId,
          frameId: 0,
          phase: "frame-end",
          bodyId: -1,
          sequence: -1,
        });

      if (kind === "development-worker-wire-metadata-seal-v1") {
        if (mode === "seal-null") messages.push(null);
        else if (mode === "seal-identity")
          messages.push({ ...record, requestId: requestId + "-wrong" });
        else if (mode === "seal-size")
          messages.push({ ...record, byteLength: Number(record.byteLength) + 1 });
        else if (mode === "seal-digest") messages.push({ ...record, sha256: "0".repeat(64) });
        else messages.push(message);
      } else messages.push(message);
    },
    async () => {
      assert.ok(expectedAcks.length);
      return expectedAcks.shift();
    },
  );
  assert.equal(expectedAcks.length, 0);
  const acks: unknown[] = [];

  await assert.rejects(
    client.readDevelopmentWorkerIpcFrame(
      requestId,
      0,
      async () => {
        assert.ok(messages.length);
        return messages.shift();
      },
      (message) => acks.push(message),
      undefined,
      "worker",
    ),
    {
      name: "TypeError",
      message:
        mode === "seal-null"
          ? "development IPC metadata seal must be a record"
          : "Development IPC metadata failed its exact length or digest seal",
    },
  );
  assert.ok(acks.length > 0);

  for (const ack of acks) {
    assert.ok(typeof ack === "object" && ack !== null && "phase" in ack);
    assert.equal(ack.phase, "metadata-chunk");
  }

  assert.equal(messages.length, 1);
}

async function checkMalformedChunk() {
  // The IPC queue may reject null before the frame decoder receives it.
  const sha256 = "0".repeat(64);
  const messages: unknown[] = [
    {
      kind: "development-worker-wire-begin-v1",
      requestId,
      frameId: 0,
      bodyCount: 1,
      metadataByteLength: 0,
      metadataSha256: sha256,
    },
    {
      kind: "development-worker-wire-body-begin-v1",
      requestId,
      frameId: 0,
      bodyId: 0,
      encoding: "bytes",
      byteLength: 1,
      sha256,
    },
    mode === "chunk-null"
      ? null
      : {
          kind: "development-worker-wire-body-chunk-v1",
          requestId,
          frameId: 0,
          bodyId: 1,
          sequence: 0,
          bytes: new Uint8Array([1]),
        },
  ];
  const sent: unknown[] = [];

  await assert.rejects(
    client.readDevelopmentWorkerIpcFrame(
      requestId,
      0,
      async () => {
        assert.ok(messages.length);
        return messages.shift();
      },
      (message) => sent.push(message),
      undefined,
      "worker",
    ),
    {
      name: "TypeError",
      message:
        mode === "chunk-null"
          ? "development IPC body chunk must be a record"
          : "Development IPC body chunk crossed its sealed row or exceeded its bound",
    },
  );
  assert.equal(messages.length, 0);
  assert.equal(sent.length, 0);
}

async function checkWorker() {
  await linkFrameworkPackages(root, { hosting: true });
  await mkdir(join(root, "src/routes"), { recursive: true });
  await copyFile(
    join(import.meta.dir, "fixtures/applications/development-browser/app.tsx"),
    join(root, "app.tsx"),
  );
  await writeFile(
    join(root, "src/routes/+page.tsx"),
    "export default function Page() { return <main>Frame transfer</main>; }",
  );
  const plugins = watched
    ? `[{ name: "watch-before-body", analyzeProject() {
          return { watch: [{ kind: "file", file: ${JSON.stringify(join(root, "app.tsx"))} }] };
        } }]`
    : "[]";

  await writeFile(
    join(root, "hesperia.config.ts"),
    `import { defineConfig } from "@hesperia/tooling";
    export default defineConfig({
      target: { version: 1, runtime: "browser", profile: "static" },
      plugins: ${plugins},
    });`,
  );

  if (mode === "browser-preparation-cancel" || mode === "browser-peer-disconnect")
    await checkBrowserPreparationCancel();
  else await checkTransfer();

  assert.ok(worker);
  assert.equal(
    events.at(-1),
    mode === "disconnect" ||
      mode === "watch-frame-disconnect" ||
      mode === "chunk-disconnect" ||
      mode === "seal-disconnect" ||
      mode === "browser-peer-disconnect"
      ? "abort"
      : "disconnect",
  );
  assert.ok(worker.exitCode !== null || worker.signalCode !== null);

  if (
    mode === "cancel" ||
    mode === "watch-cancel" ||
    heldWatchFrame ||
    mode === "disconnect" ||
    mode === "chunk-cancel" ||
    mode === "chunk-disconnect" ||
    mode === "seal-cancel" ||
    mode === "seal-disconnect"
  )
    assert.equal(worker.signalCode, "SIGTERM");
}

try {
  Object.assign(Bun, { spawn: interceptSpawn });

  if (
    mode === "seal-null" ||
    mode === "seal-identity" ||
    mode === "seal-size" ||
    mode === "seal-digest"
  )
    await checkMalformedSeal();
  else if (mode === "chunk-null" || mode === "chunk-row") await checkMalformedChunk();
  else await checkWorker();
} catch (error) {
  if (observeLifecycle) {
    try {
      console.error(
        "Development frame cancellation evidence " +
          JSON.stringify({
            mode,
            events: events.slice(0, 16),
            pendingBoundary,
            lifecycle,
            cancellation,
            child: worker
              ? {
                  pid: worker.pid,
                  killed: worker.killed,
                  exitCode: worker.exitCode,
                  signal: worker.signalCode,
                }
              : null,
            workerFailure: summarizeFailure(workerFailure),
          }),
      );
    } catch {
      // Diagnostics cannot replace the fixture failure.
    }
  }

  throw error;
} finally {
  Object.assign(Bun, { spawn });
  controller.abort(reason);

  if (worker) {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();

    await worker.exited;
  }

  await unlinkFrameworkPackages(root);
  await rm(root, { recursive: true, force: true });
}

console.log("Verified development frame " + mode);
