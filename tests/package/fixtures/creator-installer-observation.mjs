import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const failure = process.env.HESPERIA_INSTALLER_FAILURE;
const spawn = Bun.spawn;

Bun.spawn = function (...args) {
  const child = Reflect.apply(spawn, Bun, args);
  const [command] = args;

  if (
    !Array.isArray(command) ||
    command.length !== 2 ||
    command[0] !== process.execPath ||
    command[1] !== "install"
  )
    return child;

  function record(event, detail) {
    appendFileSync(
      join(process.cwd(), failure + ".jsonl"),
      JSON.stringify({ event, pid: child.pid, detail }) + "\n",
    );
  }

  // Keep the real exit and a last-resort stop independent of Creator's observer.
  const fallback = setTimeout(() => {
    record("fallback");
    child.kill("SIGKILL");
  }, 16_000);

  void child.exited.then((code) => {
    clearTimeout(fallback);
    record("exited", code);
  });

  function refuseObservation() {
    // The registry runs in the parent process. Hold this synchronous read until
    // the installer has made a real request and cannot complete on its own.
    const requested = join(process.cwd(), failure + ".requested");
    const deadline = performance.now() + 5_000;

    while (!existsSync(requested) && performance.now() < deadline) Bun.sleepSync(10);

    if (!existsSync(requested) || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Expected a running installer at the registry");

    record("observation-failed");
  }

  if (failure === "registration") {
    const add = AbortSignal.prototype.addEventListener;

    AbortSignal.prototype.addEventListener = function (type, ...rest) {
      if (type !== "abort") return Reflect.apply(add, this, [type, ...rest]);

      AbortSignal.prototype.addEventListener = add;
      refuseObservation();

      throw new Error("Installer observation registration failed");
    };
  }

  return new Proxy(child, {
    get(target, key) {
      if (key === "exited" && failure !== "registration") {
        refuseObservation();

        const error = new Error("Installer exit " + failure + " failed");

        if (failure === "rejection") return Promise.reject(error);

        throw error;
      }

      if (key === "kill")
        return (signal) => {
          record("stop", signal);

          return target.kill(signal);
        };

      const value = Reflect.get(target, key, target);

      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};
