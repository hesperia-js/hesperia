import { resolve } from "node:path";

export const emittedToolingExecutable = resolve(
  import.meta.dir,
  "../../packages/tooling/dist/cli.js",
);

export function startEmittedServer(
  root: string,
  command: "dev" | "preview",
  runtimeArguments: readonly string[] = [],
  env?: Record<string, string>,
) {
  const selectedBunVersion = process.versions.bun;

  if (typeof selectedBunVersion !== "string")
    throw new Error("The emitted server owner requires the selected Bun launcher");

  const selectedLauncherEvidence = Object.freeze({
    runtime: "bun" as const,
    executable: process.execPath,
    version: selectedBunVersion,
  });
  const child = Bun.spawn(
    [
      selectedLauncherEvidence.executable,
      ...runtimeArguments,
      emittedToolingExecutable,
      command,
      "--port",
      "0",
    ],
    {
      cwd: root,
      ...(env ? { env } : {}),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let stdout = "";
  let stderr = "";
  let stdoutError: unknown;
  let stderrError: unknown;
  let stderrEnded = false;
  let readySettled = false;
  let resolveReady!: (url: URL) => void;
  let rejectReady!: (error: Error) => void;
  const stderrWaiters = new Set<() => void>();
  const ready = new Promise<URL>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const notifyStderrWaiters = (): void => {
    for (const resolve of stderrWaiters) resolve();

    stderrWaiters.clear();
  };
  const stdoutTask = (async () => {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          stdout += decoder.decode();

          if (!readySettled) {
            readySettled = true;
            rejectReady(new Error(`Hesperia ${command} exited before printing its URL`));
          }

          return;
        }

        stdout += decoder.decode(value, { stream: true });

        if (stdout.length > 64 * 1024) stdout = stdout.slice(-64 * 1024);

        const lastLineEnd = stdout.lastIndexOf("\n");

        if (readySettled || lastLineEnd < 0) continue;

        const prefix = `Hesperia ${command}: `;
        const line = stdout
          .slice(0, lastLineEnd)
          .split(/\r?\n/u)
          .find((candidate) => candidate.startsWith(prefix));

        if (line !== undefined) {
          const url = new URL(line.slice(prefix.length).trim());

          readySettled = true;
          resolveReady(url);
        }
      }
    } catch (error) {
      stdoutError = error;

      if (!readySettled) {
        readySettled = true;
        rejectReady(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      reader.releaseLock();
    }
  })();
  const stderrTask = (async () => {
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          stderr += decoder.decode();
          stderrEnded = true;
          notifyStderrWaiters();

          return stderr;
        }

        stderr += decoder.decode(value, { stream: true });
        notifyStderrWaiters();
      }
    } catch (error) {
      stderrError = error;
      stderrEnded = true;
      notifyStderrWaiters();

      return `[stderr capture failed: ${String(error)}]`;
    } finally {
      reader.releaseLock();
    }
  })();

  const waitForStderr = async (
    predicate: (text: string) => boolean,
    description: string,
    timeoutMs: number,
  ): Promise<string> => {
    const deadline = Date.now() + timeoutMs;

    while (!predicate(stderr)) {
      if (stderrError)
        throw new Error(`Could not capture stderr while waiting for ${description}`, {
          cause: stderrError,
        });

      if (stderrEnded) throw new Error(`stderr closed before ${description}: ${stderr}`);

      let wake!: () => void;
      const changed = new Promise<void>((resolve) => {
        wake = resolve;
        stderrWaiters.add(resolve);
      });

      if (predicate(stderr) || stderrEnded || stderrError) {
        stderrWaiters.delete(wake);

        continue;
      }

      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          changed,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out waiting for ${description} on emitted CLI stderr`)),
              Math.max(1, deadline - Date.now()),
            );
          }),
        ]);
      } finally {
        stderrWaiters.delete(wake);

        if (timer) clearTimeout(timer);
      }
    }

    return stderr;
  };

  return {
    pid: child.pid,
    child,
    selectedLauncherEvidence,
    ready,
    stdoutTask,
    stderrTask,
    waitForStderr,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    get stdoutError() {
      return stdoutError;
    },
    get stderrError() {
      return stderrError;
    },
  };
}

export async function waitForEmittedExit(exited: Promise<number>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      exited.then((exitCode) => ({ kind: "exit" as const, exitCode })),
      new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function waitWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function waitForEmittedServerURL(
  running: ReturnType<typeof startEmittedServer>,
  command: string,
): Promise<URL> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      running.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Hesperia ${command} did not print its URL within 10 seconds`)),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function stopEmittedServer(handle: ReturnType<typeof Bun.spawn>) {
  let signalRequested = false;
  let signalRequestError: string | undefined;
  let forcedCleanup = false;
  let exitCode = handle.exitCode;

  if (exitCode === null) {
    signalRequested = true;

    try {
      handle.kill("SIGINT");
    } catch (error) {
      signalRequestError = error instanceof Error ? error.message : String(error);
    }

    let outcome = await waitForEmittedExit(handle.exited, 5_000);

    if (outcome.kind === "timeout" && handle.exitCode !== null)
      outcome = { kind: "exit", exitCode: handle.exitCode };

    if (outcome.kind === "timeout") {
      forcedCleanup = true;

      try {
        handle.kill("SIGKILL");
      } catch (error) {
        signalRequestError ??= error instanceof Error ? error.message : String(error);
      }

      outcome = await waitForEmittedExit(handle.exited, 5_000);

      if (outcome.kind === "timeout" && handle.exitCode !== null)
        outcome = { kind: "exit", exitCode: handle.exitCode };
    }

    if (outcome.kind === "exit") exitCode = outcome.exitCode;
  }

  return {
    signalRequested,
    signalRequestError,
    exitCode,
    signalCode: handle.signalCode,
    forcedCleanup,
  };
}
