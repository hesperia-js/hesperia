import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const goldenDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const normalShutdownGraceMs = 5000;
const forceJoinGraceMs = 5000;
const readinessTimeoutMs = process.platform === "win32" ? 120_000 : 30_000;
const outputTailLimit = 64 * 1024;
const childEnvironmentKey = "HESPERIA_GOLDEN_OWNER_PIPE";

function readGoldenServerAddress() {
  const port = Number(process.env.HESPERIA_GOLDEN_PORT ?? "4189");

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("HESPERIA_GOLDEN_PORT must be an integer between 1 and 65535");
  }

  const baseURL = new URL(`http://127.0.0.1:${port}`);

  return { baseURL, healthURL: new URL("/health", baseURL) };
}

export function goldenBaseURL() {
  return readGoldenServerAddress().baseURL.href.replace(/\/$/u, "");
}

const state = {
  cancelled: false,
  child: undefined,
  childExit: undefined,
  closeResult: undefined,
  closePromise: undefined,
  shutdownPromise: undefined,
  startupFailure: false,
  startupPromise: undefined,
  shutdownMarker: false,
  requestedShutdown: false,
  stdinFinished: false,
  stdinClosed: false,
  stdinFailed: false,
  serverReadyMarker: false,
  stdoutTail: Buffer.alloc(0),
  stderrTail: Buffer.alloc(0),
  spawnFailure: undefined,
  unexpectedExit: false,
  shutdownFailureReported: false,
};

const failureSummaries = new WeakMap();
const joinObservations = new WeakMap();

function annotateFailure(error, summary) {
  failureSummaries.set(error, summary);

  return error;
}

function exitSummary({ code, signal }) {
  const exitCode = Number.isSafeInteger(code) ? code : "null";
  const exitSignal =
    typeof signal === "string" && /^SIG[A-Z0-9]{1,16}$/u.test(signal) ? signal : "null";

  return `code=${exitCode} signal=${exitSignal}`;
}

function rememberOutput(current, chunk) {
  const combined = Buffer.concat([current, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);

  return combined.length > outputTailLimit
    ? combined.subarray(combined.length - outputTailLimit)
    : combined;
}

function diagnostics(message, cause) {
  const details = [message];

  if (cause !== undefined) details.push(String(cause));

  if (state.spawnFailure !== undefined)
    details.push(`Bun launcher error:\n${String(state.spawnFailure)}`);

  if (state.childExit)
    details.push(
      `Original Bun process exit: code=${state.childExit.code ?? "null"}, signal=${state.childExit.signal ?? "null"}`,
    );

  const stdout = state.stdoutTail.toString("utf8");
  const stderr = state.stderrTail.toString("utf8");

  if (stdout.length > 0) details.push(`Bun stdout tail:\n${stdout}`);
  if (stderr.length > 0) details.push(`Bun stderr tail:\n${stderr}`);

  return new Error(details.join("\n\n"), cause === undefined ? undefined : { cause });
}

function checkCancelled() {
  if (state.cancelled)
    throw annotateFailure(diagnostics("Golden server startup was interrupted"), "interrupted");
}

function routeReadyMarker(line, expectedOrigin) {
  const match = /^\[hesperia-golden\] Browse fixtures at (https?:\/\/\S+)$/u.exec(line);

  if (!match) return false;

  try {
    return new URL(match[1]).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function routeShutdownMarker(line, expectedPid) {
  return (
    state.requestedShutdown &&
    line === `[hesperia-golden-owner] production hosts closed pid=${expectedPid}`
  );
}

function installOutputReaders(child, expectedOrigin, expectedPid) {
  let pending = "";
  let resolveMarker;
  const decoder = new StringDecoder("utf8");
  const markerPromise = new Promise((resolveMarkerReady) => {
    resolveMarker = resolveMarkerReady;
  });

  child.stdout.on("data", (chunk) => {
    state.stdoutTail = rememberOutput(state.stdoutTail, chunk);
    pending += decoder.write(chunk);

    for (;;) {
      const newline = pending.indexOf("\n");

      if (newline < 0) break;

      const rawLine = pending.slice(0, newline + 1);
      const comparable = pending.slice(0, newline).replace(/\r$/u, "");

      pending = pending.slice(newline + 1);

      if (routeReadyMarker(comparable, expectedOrigin)) {
        state.serverReadyMarker = true;
        resolveMarker();
      } else if (routeShutdownMarker(comparable, expectedPid)) {
        state.shutdownMarker = true;
      } else {
        process.stdout.write(rawLine);
      }
    }

    if (pending.length > outputTailLimit) {
      const overflow = pending.length - outputTailLimit;
      const newline = pending.lastIndexOf("\n", overflow);

      if (newline >= 0) {
        process.stdout.write(pending.slice(0, newline + 1));
        pending = pending.slice(newline + 1);
      } else {
        process.stdout.write(pending.slice(0, overflow));
        pending = pending.slice(overflow);
      }
    }
  });

  child.stdout.on("end", () => {
    pending += decoder.end();

    if (pending.length > 0 && routeReadyMarker(pending.replace(/\r$/u, ""), expectedOrigin)) {
      state.serverReadyMarker = true;
      resolveMarker();
      pending = "";
    } else if (
      pending.length > 0 &&
      routeShutdownMarker(pending.replace(/\r$/u, ""), expectedPid)
    ) {
      state.shutdownMarker = true;
      pending = "";
    }

    if (pending.length > 0) process.stdout.write(pending);
  });

  child.stdout.on("error", (cause) => {
    state.spawnFailure ??= diagnostics("Could not read Golden server stdout", cause);
  });

  child.stderr.on("data", (chunk) => {
    state.stderrTail = rememberOutput(state.stderrTail, chunk);
    process.stderr.write(chunk);
  });

  child.stderr.on("error", (cause) => {
    state.spawnFailure ??= diagnostics("Could not read Golden server stderr", cause);
  });

  return { markerPromise };
}

function observeChild(child) {
  child.stdin.once("finish", () => {
    state.stdinFinished = true;
  });
  child.stdin.once("close", () => {
    state.stdinClosed = true;
  });

  state.closePromise = new Promise((resolveClose) => {
    child.once("exit", (code, signal) => {
      state.childExit = { code, signal };

      if (!state.requestedShutdown) state.unexpectedExit = true;
    });

    child.once("close", (code, signal) => {
      state.closeResult = { code, signal };
      resolveClose(state.closeResult);
    });

    child.once("error", (cause) => {
      state.spawnFailure ??= cause;
    });
  });
}

async function isURLAvailable(url) {
  let response;

  try {
    response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(1000),
    });

    return response.status >= 200 && response.status <= 403;
  } catch {
    return false;
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}

async function healthIsReady(address, timeoutMs) {
  let response;

  try {
    response = await fetch(address.healthURL, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    return response.status === 200 && (await response.text()) === "hesperia-golden-ready";
  } catch {
    return false;
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}

function waitForOriginalClose(timeoutMs) {
  if (state.closeResult) return Promise.resolve(state.closeResult);
  if (!state.closePromise) return Promise.resolve(undefined);

  return new Promise((resolveClose) => {
    const timer = setTimeout(() => resolveClose(undefined), timeoutMs);

    state.closePromise.then((result) => {
      clearTimeout(timer);
      resolveClose(result);
    });
  });
}

function assertCleanExit(closeResult, phase) {
  if (
    closeResult?.code === 0 &&
    closeResult.signal === null &&
    state.shutdownMarker &&
    !state.unexpectedExit &&
    state.requestedShutdown &&
    !state.spawnFailure
  )
    return;

  throw annotateFailure(
    diagnostics(
      `Golden server exited unsuccessfully during ${phase}: code=${closeResult?.code ?? "missing"}, signal=${closeResult?.signal ?? "missing"}`,
      state.spawnFailure,
    ),
    `unclean-exit ${exitSummary(closeResult)}`,
  );
}

function shutdownSnapshot(child) {
  const leader = state.closeResult ? "close" : state.childExit ? "exit" : "pending";
  const status = state.closeResult ??
    state.childExit ?? {
      code: child.exitCode,
      signal: child.signalCode,
    };
  const end = `end=${Number(state.requestedShutdown)} finish=${Number(state.stdinFinished)}`;
  const pipe = `close=${Number(state.stdinClosed)} err=${Number(state.stdinFailed)}`;
  const marker = `marker=${Number(state.shutdownMarker)}`;
  const before = `${end} ${pipe} ${marker} pre=${leader}`;

  if (status.code === null && status.signal === null) return before;

  const observed = exitSummary(status).replace(/^code=null | signal=null$/u, "");

  return `${before} ${observed}`;
}

function fallbackSummary(fallback) {
  if (!fallback.attempted) return "refused";

  if (process.platform === "win32") {
    const status = Number.isSafeInteger(fallback.status) ? fallback.status : "missing";

    return `taskkill:${status}`;
  }

  return fallback.error === undefined ? "group:sent" : "group:failed";
}

export function streamJoinObservation(stream) {
  try {
    if (!stream) return "unavailable";

    const ended = stream.readableEnded;
    const closed = stream.closed;

    if (typeof ended !== "boolean" || typeof closed !== "boolean") return "unavailable";
    if (ended) return closed ? "ended-closed" : "ended";

    return closed ? "closed" : "pending";
  } catch {
    return "unavailable";
  }
}

function captureMissedJoin(child) {
  try {
    const trace = process.env.HESPERIA_GOLDEN_STARTUP_TRACE;

    if (
      trace !== "1" &&
      !(trace === undefined && process.env.GITHUB_ACTIONS === "true" && process.env.GOLDEN_PROJECT)
    )
      return undefined;

    return {
      exit: state.childExit ? "observed" : "unobserved",
      close: state.closeResult ? "observed" : "unobserved",
      stdout: streamJoinObservation(child.stdout),
      stderr: streamJoinObservation(child.stderr),
    };
  } catch {
    return undefined;
  }
}

export function withJoinObservation(message, observation, limit) {
  try {
    if (!observation) return message;

    const states = ["unavailable", "ended", "ended-closed", "closed", "pending"];
    const stdout = "UEBCP"[states.indexOf(observation.stdout)];
    const stderr = "UEBCP"[states.indexOf(observation.stderr)];

    if (!stdout || !stderr || message.length + 3 >= limit) return message;

    return message + "~" + stdout + stderr;
  } catch {
    return message;
  }
}

function rememberJoinObservation(error, observation) {
  if (!observation) return;

  try {
    joinObservations.set(error, observation);
  } catch {
    // Observation must never replace the original shutdown failure.
  }
}

function forceOriginalChildTree() {
  const child = state.child;

  if (!child?.pid || state.closeResult)
    return { attempted: false, result: "original process already closed" };

  if (child.exitCode !== null || child.signalCode !== null)
    return {
      attempted: false,
      result: "original leader exited before stdio closed; refusing a stale-pid tree kill",
    };

  if (process.platform === "win32") {
    const taskkill = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      encoding: "utf8",
      timeout: forceJoinGraceMs,
      windowsHide: true,
    });

    return {
      attempted: true,
      command: "taskkill /PID <original pid> /T /F",
      status: taskkill.status,
      error: taskkill.error?.message,
      stdout: taskkill.stdout,
      stderr: taskkill.stderr,
    };
  }

  try {
    process.kill(-child.pid, "SIGKILL");

    return { attempted: true, command: "SIGKILL original detached process group" };
  } catch (cause) {
    return {
      attempted: true,
      command: "SIGKILL original detached process group",
      error: String(cause),
    };
  }
}

async function performShutdown() {
  const child = state.child;

  if (!child) return;

  if (!state.closeResult && !child.stdin.destroyed && !child.stdin.writableEnded) {
    state.requestedShutdown = true;
    child.stdin.end();
  }

  let closeResult = await waitForOriginalClose(normalShutdownGraceMs);

  if (closeResult) {
    if (
      state.startupFailure &&
      !state.spawnFailure &&
      closeResult.code === 0 &&
      closeResult.signal === null
    )
      return;

    assertCleanExit(closeResult, "normal teardown");

    return;
  }

  const snapshot = shutdownSnapshot(child);
  const observation = captureMissedJoin(child);
  const fallback = forceOriginalChildTree();
  const receipt = `${snapshot} via=${fallbackSummary(fallback)}`;

  closeResult = await waitForOriginalClose(forceJoinGraceMs);
  const timeout = diagnostics(
    "Golden server did not finish graceful listener and Host cleanup within five seconds. Forced process-tree cleanup is a failure.",
  );
  const force = fallback.attempted ? "attempted" : "refused";

  if (closeResult) {
    const summary = `forced-join force=${force} ${exitSummary(closeResult)} ${receipt}`;
    const message = state.startupFailure
      ? "Golden startup cleanup required force"
      : `Golden server exited after forced process-tree cleanup: code=${closeResult.code}, signal=${closeResult.signal}`;

    const failure = annotateFailure(
      new AggregateError(
        [timeout, fallback],
        withJoinObservation(
          `${message} [cleanup=${summary}]`,
          state.startupFailure ? undefined : observation,
          200,
        ),
      ),
      summary,
    );

    rememberJoinObservation(failure, observation);
    throw failure;
  }

  const summary = `unjoined force=${force} ${receipt}`;

  const failure = annotateFailure(
    new AggregateError(
      [
        timeout,
        fallback,
        diagnostics(
          "The original Golden process and its stdio streams did not close after forced cleanup",
        ),
      ],
      withJoinObservation(
        `Golden shutdown failed to retire the original process [cleanup=${summary}]`,
        state.startupFailure ? undefined : observation,
        200,
      ),
    ),
    summary,
  );

  rememberJoinObservation(failure, observation);
  throw failure;
}

function stopOriginalChild() {
  state.cancelled = true;

  if (!state.shutdownPromise) state.shutdownPromise = performShutdown();

  return state.shutdownPromise;
}

async function startOriginalChild() {
  checkCancelled();

  const address = readGoldenServerAddress();

  if (await isURLAvailable(address.healthURL)) {
    throw diagnostics(`Refusing to reuse the existing Golden server at ${address.healthURL.href}`);
  }

  checkCancelled();

  const child = spawn(process.platform === "win32" ? "bun.exe" : "bun", ["run", "server.ts"], {
    cwd: goldenDirectory,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      [childEnvironmentKey]: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  state.child = child;
  observeChild(child);

  child.stdin.on("error", (cause) => {
    state.stdinFailed = true;
    if (!state.closeResult && !state.cancelled) state.spawnFailure ??= cause;
  });

  const output = installOutputReaders(child, address.baseURL.origin, child.pid);
  const deadline = Date.now() + readinessTimeoutMs;
  let pause = 100;
  let healthProbed = false;

  try {
    while (Date.now() < deadline) {
      checkCancelled();

      if (state.spawnFailure)
        throw annotateFailure(
          diagnostics("Could not start the Golden server", state.spawnFailure),
          "process-or-stream-error",
        );

      if (state.childExit)
        throw annotateFailure(
          diagnostics(
            `Golden server exited before readiness: code=${state.childExit.code}, signal=${state.childExit.signal}`,
            state.spawnFailure,
          ),
          `early-exit ${exitSummary(state.childExit)}`,
        );

      const remaining = deadline - Date.now();

      if (remaining <= 0) break;

      if (state.serverReadyMarker) healthProbed = true;

      if (state.serverReadyMarker && (await healthIsReady(address, Math.min(1000, remaining)))) {
        if (Date.now() > deadline) break;

        checkCancelled();

        if (state.childExit)
          throw annotateFailure(
            diagnostics("Golden server exited after reporting readiness", state.spawnFailure),
            `early-exit ${exitSummary(state.childExit)}`,
          );

        return;
      }

      const nextRemaining = deadline - Date.now();

      if (nextRemaining <= 0) break;

      const readinessWaits = [
        delay(Math.min(pause, nextRemaining)),
        state.closePromise.then(() => undefined),
      ];

      if (!state.serverReadyMarker) readinessWaits.push(output.markerPromise);

      await Promise.race(readinessWaits);

      pause = Math.min(pause * 2, 1000);
    }

    const phase = healthProbed ? "deadline-health-unconfirmed" : "deadline-before-probe";

    throw annotateFailure(
      diagnostics(
        `Golden server did not report its own live health endpoint within ${readinessTimeoutMs} ms [setup=${phase}]`,
      ),
      phase,
    );
  } catch (cause) {
    state.startupFailure = true;
    throw cause;
  }
}

export function startGoldenServer() {
  if (!state.startupPromise) state.startupPromise = startOriginalChild();

  return state.startupPromise;
}

export function stopGoldenServer() {
  return stopOriginalChild().catch((cause) => {
    if (state.shutdownFailureReported) return;

    state.shutdownFailureReported = true;
    throw cause;
  });
}

export function failGoldenSetup(cause) {
  state.startupFailure = true;

  return stopOriginalChild().then(
    () => {
      throw cause;
    },
    (cleanupError) => {
      if (state.shutdownFailureReported) throw cause;

      state.shutdownFailureReported = true;
      const setup = failureSummaries.get(cause) ?? "unknown";
      const cleanup = failureSummaries.get(cleanupError) ?? "unknown";

      const failure = new AggregateError(
        [cause, cleanupError],
        withJoinObservation(
          `Golden global setup failed and its server did not retire cleanly [setup=${setup}; cleanup=${cleanup}]`,
          joinObservations.get(cleanupError),
          256,
        ),
      );

      throw failure;
    },
  );
}
