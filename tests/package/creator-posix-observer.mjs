import { writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

const receipt = process.env.HESPERIA_TEST_CREATOR_POSIX_RECEIPT;
const nonce = process.env.HESPERIA_TEST_CREATOR_POSIX_NONCE;
const [, entry, destination] = process.argv;

if (
  process.platform === "linux" &&
  entry?.endsWith("/node_modules/create-hesperia/dist/cli.js") &&
  destination &&
  isAbsolute(destination) &&
  receipt === dirname(destination) + "/creator-posix-observation.json" &&
  /^[0-9a-f-]{36}$/u.test(nonce ?? "")
) {
  const originalSpawn = Bun.spawn;
  const originalAbort = AbortController.prototype.abort;
  /** @type {Pick<Bun.Subprocess, "pid" | "exitCode" | "signalCode"> | undefined} */
  let installer;
  let installerMatches = 0;
  /** @type {"SIGINT" | "SIGTERM" | null} */
  let callback = null;
  /** @type {"settled" | "unsettled" | null} */
  let installerAtCallback = null;

  Bun.spawn = function (...args) {
    const child = Reflect.apply(originalSpawn, this, args);
    const [command, options] = args;

    if (
      Array.isArray(command) &&
      command.length === 2 &&
      command[0] === process.execPath &&
      command[1] === "install" &&
      options !== null &&
      typeof options === "object" &&
      "cwd" in options &&
      options.cwd === destination
    ) {
      installerMatches++;
      installer = child;
    }

    return child;
  };

  // The CLI invokes this abort with the named reason inside its existing signal callback.
  // Read the installer before the abort forwards any stop. Leave its exit promise untouched.
  AbortController.prototype.abort = function (...args) {
    const reason = args[0];
    const signal =
      reason instanceof Error &&
      reason.message === "Creation cancelled." &&
      (reason.name === "SIGINT" || reason.name === "SIGTERM")
        ? reason.name
        : null;
    /** @type {"settled" | "unsettled" | null} */
    let before = null;

    if (signal !== null && installerMatches === 1 && installer !== undefined) {
      try {
        const { exitCode, signalCode } = installer;

        const settled =
          typeof exitCode === "number" ||
          typeof signalCode === "string" ||
          typeof signalCode === "number";

        before = settled ? "settled" : "unsettled";
      } catch {
        // A failed snapshot supplies no ordering evidence.
      }
    }

    const result = Reflect.apply(originalAbort, this, args);

    if (signal !== null && this.signal.reason === reason && callback === null) {
      callback = signal;
      installerAtCallback = before;
    }

    return result;
  };

  /** @param {Bun.Subprocess["signalCode"] | number | undefined} signal */
  function installerExitSignal(signal) {
    if (signal === "SIGINT" || signal === "SIGTERM" || signal === "SIGKILL") return signal;
    if (signal === undefined || signal === null) return null;
    return "other";
  }

  process.once("exit", () => {
    try {
      const child = installerMatches === 1 ? installer : undefined;
      const installerExit = child?.exitCode;
      const installerSignal = child?.signalCode;

      writeFileSync(
        receipt,
        JSON.stringify({
          nonce,
          cliPid: process.pid,
          installerPid: child?.pid ?? null,
          callback,
          installerAtCallback: child ? installerAtCallback : null,
          installerExit: Number.isSafeInteger(installerExit) ? installerExit : null,
          installerSignal: installerExitSignal(installerSignal),
        }),
        { flag: "wx" },
      );
    } catch {
      // Missing evidence must leave the original CLI outcome intact.
    }
  });
}
