import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function writeControlFile(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;

  await writeFile(temporaryPath, contents);
  await rename(temporaryPath, path);
}

async function runPipeHolder(): Promise<void> {
  const [stage, workerPidText, controlDirectory] = process.argv.slice(2);
  const workerPid = Number(workerPidText);

  if (!stage || !Number.isSafeInteger(workerPid) || workerPid <= 0 || !controlDirectory)
    throw new TypeError(
      "The native SSR pipe holder requires its stage, worker PID, and control directory",
    );

  function workerExists(): boolean {
    try {
      process.kill(workerPid, 0);

      return true;
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")
        return false;

      throw error;
    }
  }

  const exitDeadline = Date.now() + 30_000;

  while (workerExists()) {
    if (Date.now() >= exitDeadline) {
      await writeControlFile(
        join(controlDirectory, `${stage}.worker-exit-timeout`),
        String(workerPid),
      );

      process.exitCode = 1;

      return;
    }

    await delay(20);
  }

  const statusPath = join(controlDirectory, `${stage}.worker-exit-status.json`);

  while (!existsSync(statusPath)) {
    if (Date.now() >= exitDeadline) {
      await writeControlFile(
        join(controlDirectory, `${stage}.worker-exit-status-missing`),
        String(workerPid),
      );

      process.exitCode = 1;

      return;
    }

    await delay(20);
  }

  const status: unknown = JSON.parse(await readFile(statusPath, "utf8"));

  if (
    status === null ||
    typeof status !== "object" ||
    !("pid" in status) ||
    status.pid !== workerPid ||
    !("exitCode" in status) ||
    status.exitCode !== 0
  ) {
    await writeControlFile(
      join(controlDirectory, `${stage}.worker-exit-status-invalid`),
      JSON.stringify(status),
    );

    process.exitCode = 1;

    return;
  }

  await writeControlFile(
    join(controlDirectory, `${stage}.worker-exited.json`),
    JSON.stringify({ pid: process.pid, workerPid, exitCode: status.exitCode }),
  );

  const releasePath = join(controlDirectory, `${stage}.release`);
  const releaseDeadline = Date.now() + 90_000;

  while (!existsSync(releasePath)) {
    if (Date.now() >= releaseDeadline) {
      process.exitCode = 1;

      return;
    }

    await delay(20);
  }
}

await runPipeHolder();
