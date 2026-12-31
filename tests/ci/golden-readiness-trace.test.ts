import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { openDevelopmentListener } from "../../golden/development-listener-owner";

const wrapper = new URL("../../golden/optional-styling-development.ts", import.meta.url);

async function exercise(
  mode: "ready" | "pending" | "refuse" | "pending-refuse" | "pending-close" | "held-fetch",
  trace: boolean,
) {
  const root = await mkdtemp(join(tmpdir(), "golden-trace-"));
  const golden = join(root, "golden");
  const tooling = join(root, "node_modules", "@hesperia", "tooling");
  const bundle = join(root, "packages", "tooling", "dist", "development");
  let child: ReturnType<typeof spawn> | undefined;
  let retired: Promise<void> | undefined;
  let control: ReturnType<typeof Bun.serve> | undefined;
  const fetchEntered = Promise.withResolvers<void>();
  const releaseFetch = Promise.withResolvers<void>();

  const outcome = await (async () => {
    try {
      await Promise.all(
        [golden, tooling, bundle].map((folder) => mkdir(folder, { recursive: true })),
      );
      await writeFile(join(golden, "optional-styling-development.ts"), await readFile(wrapper));
      await writeFile(
        join(tooling, "package.json"),
        JSON.stringify({
          name: "@hesperia/tooling",
          type: "module",
          exports: { "./project-service": "./project-service.js" },
        }),
      );
      await writeFile(
        join(tooling, "project-service.js"),
        "export class ProjectError extends Error {}\n",
      );

      const source = `
import { writeSync } from "node:fs";

export async function devProject() {
  if (process.env.HESPERIA_GOLDEN_STARTUP_TRACE === "1") {
    process.stdin.once("close", () => writeSync(2, "FIXTURE:stdin-close:complete\\n"));
    process.once("beforeExit", () => writeSync(2, "FIXTURE:before-exit:begin\\n"));
    process.once("exit", () => writeSync(2, "FIXTURE:exit-hook:begin\\n"));
  }

  if (process.env.FIXTURE_MODE === "pending" || process.env.FIXTURE_MODE === "pending-refuse") {
    await new Promise(resolve => {
      process.stdin.once("end", resolve);
      console.error("FIXTURE:entered");
    });
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("fixture"),
  });
  return { url: new URL(server.url), async close() {
    console.error("FIXTURE:close");
    if (process.env.FIXTURE_MODE === "pending-close") {
      const release = Promise.withResolvers();
      const control = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => {
          console.error("FIXTURE:released");
          release.resolve();
          return new Response("released");
        },
      });
      console.error("FIXTURE:close-pending " + control.port);
      await release.promise;
      await control.stop(false);
    }
    await server.stop(true);
    if (process.env.FIXTURE_MODE === "held-fetch") {
      void fetch(process.env.FIXTURE_CONTROL)
        .then(response => response.text())
        .then(value => {
          if (value !== "released") throw new Error("Held fetch was not released");
          writeSync(2, "FIXTURE:fetch-released\\n");
        })
        .catch(() => { process.exitCode = 1; });
    }
    if (process.env.FIXTURE_MODE === "refuse" || process.env.FIXTURE_MODE === "pending-refuse")
      throw new Error("fixture close refusal");
  } };
}
`;

      await writeFile(join(bundle, "server.js"), source);

      if (mode === "held-fetch") {
        // The request stays owned until both the real marker and the opt-in turn arrive.
        control = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch() {
            fetchEntered.resolve();
            await releaseFetch.promise;

            return new Response("released");
          },
        });
      }

      child = spawn(process.execPath, [join(golden, "optional-styling-development.ts")], {
        cwd: root,
        env: {
          ...process.env,
          HESPERIA_GOLDEN_OWNER_PIPE: "1",
          HESPERIA_GOLDEN_STARTUP_TRACE: trace ? "1" : "0",
          FIXTURE_MODE: mode,
          FIXTURE_CONTROL: control?.url.href ?? "",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdout: string[] = [];
      const stderr: string[] = [];
      const barrier = Promise.withResolvers<void>();
      const closePending = Promise.withResolvers<number>();
      const turnObserved = Promise.withResolvers<void>();
      const closedObserved = Promise.withResolvers<void>();
      const out = createInterface({ input: child.stdout! });
      const err = createInterface({ input: child.stderr! });

      out.on("line", (line) => {
        stdout.push(line);

        if (line === "closed " + child?.pid) closedObserved.resolve();

        if (mode !== "pending" && mode !== "pending-refuse" && line.startsWith("listening "))
          barrier.resolve();
      });
      err.on("line", (line) => {
        stderr.push(line);

        if (line.startsWith(tracePrefix) && line.includes('"phase":"cleanup-turn"'))
          turnObserved.resolve();

        if (line.startsWith("FIXTURE:close-pending "))
          closePending.resolve(Number(line.slice("FIXTURE:close-pending ".length)));

        if ((mode === "pending" || mode === "pending-refuse") && line === "FIXTURE:entered")
          barrier.resolve();
      });

      const exited = once(child, "close");
      const endedEarly = exited.then(() => {
        throw new Error("Child exited before barrier");
      });
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(() => deadline.reject(new Error("Fixture deadline")), 10_000);

      retired = new Promise<void>((resolve) => child!.once("close", () => resolve()));

      try {
        await Promise.race([barrier.promise, endedEarly, deadline.promise]);

        if (mode === "ready") {
          const marker = stdout.find((line) => line.startsWith("listening "));
          const port = Number(marker?.split(" ")[2]);

          expect(Number.isInteger(port) && port > 0).toBe(true);

          const response = await fetch(`http://127.0.0.1:${port}/`, {
            signal: AbortSignal.timeout(1000),
          });

          expect(response.status).toBe(200);
          expect(await response.text()).toBe("fixture");
        }

        child.stdin!.end();

        if (mode === "pending-close") {
          const port = await Promise.race([closePending.promise, endedEarly, deadline.promise]);

          expect(Number.isInteger(port) && port > 0).toBe(true);
          expect(stdout.some((line) => line.startsWith("closed "))).toBe(false);
          expect(child.exitCode).toBeNull();
          expect(child.signalCode).toBeNull();

          const release = await fetch(`http://127.0.0.1:${port}/`, {
            signal: AbortSignal.timeout(1000),
          });

          expect(release.status).toBe(200);
          expect(await release.text()).toBe("released");
        }

        if (mode === "held-fetch") {
          await Promise.race([
            Promise.all([fetchEntered.promise, closedObserved.promise, turnObserved.promise]),
            endedEarly,
            deadline.promise,
          ]);

          expect(child.exitCode).toBeNull();
          expect(child.signalCode).toBeNull();
          expect(stderr).not.toContain("FIXTURE:fetch-released");
          expect(stderr).not.toContain("FIXTURE:before-exit:begin");
          expect(stderr).not.toContain("FIXTURE:exit-hook:begin");
          releaseFetch.resolve();
        }

        const [code, signal] = await Promise.race([exited, deadline.promise]);

        return { ok: true as const, value: { stdout, stderr, code, signal, pid: child.pid } };
      } finally {
        releaseFetch.resolve();
        clearTimeout(timer);
        out.close();
        err.close();
      }
    } catch (cause) {
      return { ok: false as const, cause };
    }
  })();

  try {
    releaseFetch.resolve();

    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");

    if (retired) {
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(() => deadline.reject(new Error("Fixture did not retire")), 5000);

      try {
        await Promise.race([retired, deadline.promise]);
      } finally {
        clearTimeout(timer);
      }
    }

    if (control) await control.stop(true);

    await rm(root, { recursive: true, force: true });
  } catch (cleanupError) {
    if (!outcome.ok)
      throw new AggregateError([outcome.cause, cleanupError], "Fixture cleanup failed");

    throw cleanupError;
  }

  if (!outcome.ok) throw outcome.cause;

  return outcome.value;
}

const tracePrefix = "[hesperia-golden-development-trace] ";
const lateTurn = "cleanup-turn:complete";
const exitHook = "exit-hook:begin";

function traceSteps(result: Awaited<ReturnType<typeof exercise>>) {
  const lines = result.stderr.filter((line) => line.startsWith(tracePrefix));

  expect(lines.length).toBeLessThanOrEqual(16);

  return lines.map((line, index) => {
    const event = JSON.parse(line.slice(tracePrefix.length)) as Record<string, unknown>;

    expect(Object.keys(event).sort()).toEqual(["elapsedMs", "event", "phase", "pid", "sequence"]);
    expect(event.pid).toBe(result.pid);
    expect(event.sequence).toBe(index + 1);
    expect(Number.isSafeInteger(event.elapsedMs)).toBe(true);
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);

    return String(event.phase) + ":" + String(event.event);
  });
}

function phases(result: Awaited<ReturnType<typeof exercise>>, tracing = true) {
  const events = traceSteps(result);

  if (!tracing) return events;

  // The input pipe may close while listener.close() is still pending.
  const retirement = ["stdin-close:complete", "before-exit:begin", exitHook];
  const witnessed = retirement.filter((phase) => result.stderr.includes("FIXTURE:" + phase));

  expect(events.filter((phase) => retirement.includes(phase)).sort()).toEqual(witnessed.sort());

  expect(events.filter((step) => step === lateTurn).length).toBeLessThanOrEqual(1);

  if (events.includes(lateTurn)) {
    expect(events).toContain("closed-marker:complete");
    expect(events).toContain("process-cleanup:complete");
    expect(events.indexOf(lateTurn)).toBeGreaterThan(events.indexOf("process-cleanup:complete"));
  }

  if (events.includes(exitHook)) expect(events.at(-1)).toBe(exitHook);

  return events.filter((phase) => !retirement.includes(phase) && phase !== lateTurn);
}

const entered = ["module-import:begin", "module-import:complete", "dev-project:begin"];
const readyHost = [...entered, "dev-project:complete", "owner-eof:begin", "listener-close:begin"];
const processCleanup = ["process-cleanup:begin", "process-cleanup:complete"];

test("owner EOF closes a ready listener and retains its protocol", async () => {
  const result = await exercise("ready", true);
  const expected = [
    ...readyHost,
    "listener-close:complete",
    "closed-marker:complete",
    ...processCleanup,
  ];

  expect(result.code).toBe(0);
  expect(result.signal).toBeNull();
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(result.stderr).toContain("FIXTURE:before-exit:begin");
  expect(result.stderr).toContain("FIXTURE:exit-hook:begin");
  expect(phases(result)).toEqual(expected);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
}, 15_000);

test("explicit trace disable preserves protocol without records", async () => {
  const result = await exercise("ready", false);

  expect(result.code).toBe(0);
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(phases(result, false)).toEqual([]);
  expect(result.stderr.filter((line) => line.startsWith("[hesperia-golden-"))).toEqual([]);
}, 15_000);

test("a held fetch permits a cleanup turn before idle and natural exit", async () => {
  const result = await exercise("held-fetch", true);

  expect([result.code, result.signal]).toEqual([0, null]);
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(phases(result)).toEqual([
    ...readyHost,
    "listener-close:complete",
    "closed-marker:complete",
    ...processCleanup,
  ]);

  const sequence = traceSteps(result);

  expect(sequence.filter((step) => step === lateTurn)).toHaveLength(1);
  expect(sequence.indexOf("process-cleanup:complete")).toBeLessThan(sequence.indexOf(lateTurn));
  expect(sequence.indexOf("before-exit:begin")).toBeGreaterThan(sequence.indexOf(lateTurn));
  expect(sequence.at(-1)).toBe(exitHook);
  expect(result.stderr).toContain("FIXTURE:fetch-released");
}, 15_000);

test("owner EOF during pending listener never reports listening", async () => {
  const result = await exercise("pending", true);

  expect(result.code).toBe(0);
  expect(result.stdout).toEqual([`closed ${result.pid}`]);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
  expect(phases(result)).toEqual([
    ...entered,
    "owner-eof:begin",
    "dev-project:complete",
    "listener-close:begin",
    "listener-close:complete",
    "closed-marker:complete",
    ...processCleanup,
  ]);
}, 15_000);

test("close refusal fails and never reports a closed marker", async () => {
  const result = await exercise("refuse", true);

  expect(result.signal).toBeNull();
  expect(typeof result.code).toBe("number");
  expect(result.code).not.toBe(0);
  expect(result.stdout).toHaveLength(1);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stderr.join("\n")).toContain("fixture close refusal");
  expect(traceSteps(result)).not.toContain(lateTurn);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
  expect(phases(result)).toEqual([...readyHost, "listener-close:failed", ...processCleanup]);
}, 15_000);

test("a late acquired listener preserves an independent close refusal after owner EOF", async () => {
  const result = await exercise("pending-refuse", true);

  expect(result.signal).toBeNull();
  expect(typeof result.code).toBe("number");
  expect(result.code).not.toBe(0);
  expect(result.stdout).toEqual([]);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
  expect(result.stderr.join("\n")).toContain("fixture close refusal");
  expect(traceSteps(result)).not.toContain(lateTurn);
  expect(phases(result)).toEqual([
    ...entered,
    "owner-eof:begin",
    "dev-project:complete",
    "listener-close:begin",
    "listener-close:failed",
    ...processCleanup,
  ]);
}, 15_000);

test("an unfinished close cannot emit the closed marker before release", async () => {
  const result = await exercise("pending-close", true);
  const releaseIndex = result.stderr.indexOf("FIXTURE:released");
  const completeIndex = result.stderr.findIndex((line) =>
    line.includes('"phase":"listener-close","event":"complete"'),
  );

  expect(releaseIndex).toBeGreaterThanOrEqual(0);
  expect(completeIndex).toBeGreaterThan(releaseIndex);
  expect(result.code).toBe(0);
  expect(result.signal).toBeNull();
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
  expect(phases(result)).toEqual([
    ...readyHost,
    "listener-close:complete",
    "closed-marker:complete",
    ...processCleanup,
  ]);
}, 15_000);

// These controls run the actual owner join around the actual development child.
// Only devProject is replaced with a deterministic listener.
async function ownedDevelopment(mode: "normal" | "terminate" | "held-pipe" | "held-exit") {
  const root = await mkdtemp(join(tmpdir(), "golden-owner-"));
  const golden = join(root, "golden");
  const tooling = join(root, "node_modules", "@hesperia", "tooling");
  const bundle = join(root, "packages", "tooling", "dist", "development");
  let releaseHold: (() => void) | undefined;
  let control: ReturnType<typeof Bun.serve> | undefined;
  const holdEntered = Promise.withResolvers<void>();
  const allowExit = Promise.withResolvers<void>();
  const markerObserved = Promise.withResolvers<void>();
  let child: ReturnType<typeof spawn> | undefined;
  let retired: Promise<void> | undefined;
  let joined = false;
  let reportedFailure = 0;
  const events: string[] = [];
  const output: string[] = [];
  const registration = Promise.withResolvers<{
    stop(): void;
    close(): Promise<void>;
    pendingJoin: Parameters<Parameters<typeof openDevelopmentListener>[0]["register"]>[2];
  }>();
  const spawned = Promise.withResolvers<ReturnType<typeof spawn>>();
  const startupInterrupted = new Error("Owner interrupted");
  let original: unknown;
  let failed = false;
  const deadline = Promise.withResolvers<never>();

  void deadline.promise.catch(() => {});
  let operationTimer: ReturnType<typeof setTimeout> | undefined;
  const within = <T>(promise: Promise<T>) => Promise.race([promise, deadline.promise]);

  try {
    if (mode === "held-exit") {
      control = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch() {
          holdEntered.resolve();
          await allowExit.promise;
          return new Response("released");
        },
      });
      releaseHold = () => allowExit.resolve();
    }

    await Promise.all([golden, tooling, bundle].map((p) => mkdir(p, { recursive: true })));
    await writeFile(join(golden, "optional-styling-development.ts"), await readFile(wrapper));
    await writeFile(
      join(tooling, "package.json"),
      JSON.stringify({
        name: "@hesperia/tooling",
        type: "module",
        exports: { "./project-service": "./project-service.js" },
      }),
    );
    await writeFile(
      join(tooling, "project-service.js"),
      "export class ProjectError extends Error {}\n",
    );

    await writeFile(
      join(bundle, "server.js"),
      [
        "export async function devProject() {",
        "  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('fixture') });",
        "  return { url: new URL(server.url), close: async () => {",
        "    if (process.env.FIXTURE_CONTROL) {",
        "      void fetch(process.env.FIXTURE_CONTROL, { signal: AbortSignal.timeout(8000) })",
        "        .then(response => response.text()).catch(() => { process.exitCode = 1; });",
        "    }",
        "    await server.stop(true);",
        "  } };",
        "}",
      ].join("\n"),
    );

    operationTimer = setTimeout(() => deadline.reject(new Error("Owned fixture deadline")), 10000);
    const ready = openDevelopmentListener({
      spawnChild: () => {
        const proc = spawn(
          process.execPath,
          ["--conditions=development", join(golden, "optional-styling-development.ts")],
          {
            cwd: golden,
            env: {
              ...process.env,
              HESPERIA_GOLDEN_OWNER_PIPE: "1",
              HESPERIA_GOLDEN_STARTUP_TRACE: "0",
              FIXTURE_CONTROL: control?.url.href ?? "",
            },
            stdio: ["pipe", "pipe", "inherit"],
          },
        );

        child = proc;
        spawned.resolve(proc);
        proc.stdout.setEncoding("utf8");
        proc.stdout.on("data", (chunk: string) => output.push(chunk));
        retired = new Promise<void>((resolve) => proc.once("close", () => resolve()));
        return proc;
      },
      startupInterrupted,
      traceStartup: (phase, event) => {
        events.push(phase + ":" + event);
        if (phase === "development-closed-marker" && event === "complete") markerObserved.resolve();
      },
      register: (stop, resource, pendingJoin) =>
        registration.resolve({ stop, close: () => resource.close(), pendingJoin }),
      onReportedFailure: () => reportedFailure++,
      onJoined: () => {
        joined = true;
      },
    });

    const url = await within(ready);
    const owner = await within(registration.promise);
    const proc = await within(spawned.promise);

    if (!proc.pid) throw new Error("Missing development child PID");

    expect(owner.pendingJoin()).toBeUndefined();
    expect(url.hostname).toBe("127.0.0.1");
    const response = await within(fetch(url, { signal: AbortSignal.timeout(2000) }));

    expect(response.status).toBe(200);
    expect(await within(response.text())).toBe("fixture");

    if (mode === "terminate") {
      const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
        proc.once("exit", (code, signal) => resolve([code, signal]));
      });

      expect(proc.kill("SIGKILL")).toBe(true);
      const [code, signal] = await within(exited);

      expect(code === 0 && signal === null).toBe(false);
      await within(retired!);
      await expect(within(owner.close())).rejects.toThrow("Golden development listener failed");
      expect(reportedFailure).toBeGreaterThan(0);
      expect(output.join("")).not.toContain("closed " + proc.pid);
      expect(events).toContain("development-exit:failed");
      expect(events).toContain("development-pipes-close:failed");
    } else {
      const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
        proc.once("exit", (code, signal) => resolve([code, signal]));
      });
      let buffered: Promise<void> | undefined;

      if (mode === "held-pipe") {
        const stream = proc.stdout;

        if (!stream) throw new Error("Missing owned stdout");
        const hold = () => {};

        stream.on("readable", hold);
        buffered = new Promise<void>((resolve) => stream.once("readable", resolve));
        let holding = true;

        releaseHold = () => {
          if (!holding) return;
          holding = false;
          stream.off("readable", hold);
          stream.resume();
        };
      }

      let closeSettled = false;
      const closing = owner.close().then(() => {
        closeSettled = true;
      });

      void closing.catch(() => {});

      if (mode === "held-exit") {
        await within(Promise.all([markerObserved.promise, holdEntered.promise]));

        expect(output.join("")).toContain("closed " + proc.pid);
        expect(proc.exitCode).toBeNull();
        expect(proc.signalCode).toBeNull();
        expect(joined).toBe(false);
        expect(closeSettled).toBe(false);
        expect(events).not.toContain("development-exit:complete");
        expect(events).not.toContain("development-pipes-close:complete");
        expect(owner.pendingJoin()).toEqual({
          pid: proc.pid,
          marker: true,
          exitObserved: false,
          statusAvailable: false,
          stdoutEnded: false,
          stdoutClosed: false,
        });
        releaseHold!();
      }

      if (mode === "held-pipe") {
        const [code, signal] = await within(exited);

        expect([code, signal]).toEqual([0, null]);
        expect(joined).toBe(false);
        expect(closeSettled).toBe(false);
        expect(events).toContain("development-exit:complete");
        expect(events).not.toContain("development-pipes-close:complete");
        await within(buffered!);
        expect(proc.stdout!.readableLength).toBeGreaterThan(0);
        const snapshot = owner.pendingJoin();

        expect(snapshot?.pid).toBe(proc.pid);
        expect(snapshot?.exitObserved).toBe(true);
        expect(snapshot?.statusAvailable).toBe(true);
        expect(snapshot?.stdoutEnded).toBe(false);
        expect(closeSettled).toBe(false);
        releaseHold!();
      }

      await within(closing);
      await within(retired!);
      const [code, signal] = await within(exited);

      expect([code, signal]).toEqual([0, null]);
      expect(closeSettled).toBe(true);
      expect(output.join("").split(/\r?\n/).filter(Boolean)).toEqual([
        "listening " + proc.pid + " " + url.port,
        "closed " + proc.pid,
      ]);
      expect(events).toContain("development-port-admitted:complete");
      expect(events).toContain("development-closed-marker:complete");
      expect(events).toContain("development-exit:complete");
      expect(events).toContain("development-pipes-close:complete");
      expect(events.indexOf("development-pipes-close:complete")).toBeGreaterThan(
        events.indexOf("development-exit:complete"),
      );
      expect(reportedFailure).toBe(0);
      expect(joined).toBe(true);
    }

    expect(owner.pendingJoin()).toBeUndefined();
  } catch (cause) {
    failed = true;
    original = cause;
  }

  clearTimeout(operationTimer);

  try {
    const cleanupErrors: unknown[] = [];

    try {
      releaseHold?.();
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    try {
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    let retiredCleanly = !child;

    try {
      if (retired) {
        await bounded(retired, 5000);
        retiredCleanly = true;
      } else if (child) throw new Error("Owned child retirement was not tracked");
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    try {
      if (control) await bounded(Promise.resolve(control.stop(true)), 5000);
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    try {
      if (retiredCleanly) await rm(root, { recursive: true, force: true });
    } catch (cause) {
      cleanupErrors.push(cause);
    }

    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Owned child cleanup failed");
  } catch (cleanupError) {
    if (failed) throw new AggregateError([original, cleanupError], "Owned fixture cleanup failed");
    throw cleanupError;
  }

  if (failed) throw original;
}

async function bounded<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => deadline.reject(new Error("Owned fixture deadline")),
    milliseconds,
  );

  try {
    return await Promise.race([promise, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}

test("development owner joins the actual child after owner EOF", async () => {
  await ownedDevelopment("normal");
}, 40000);

test("development owner refuses externally terminated child", async () => {
  await ownedDevelopment("terminate");
}, 40000);

test("development owner waits for buffered stdout after child exit", async () => {
  await ownedDevelopment("held-pipe");
}, 40000);

test("development owner waits for child exit after its closed marker", async () => {
  await ownedDevelopment("held-exit");
}, 40000);

// Run the real startup join and Bun build in a child with a held production host.
// Plain TS entries exercise readiness, leaving real TSX and project workers to the browser runs.
type StartupMode =
  | "ready"
  | "refuse"
  | "eof"
  | "production-first"
  | "refuse-development"
  | "refuse-production"
  | "stop-both";

async function startupJoin(mode: StartupMode) {
  const succeeds = mode === "ready" || mode === "production-first";
  const interrupted = mode === "eof" || mode === "stop-both";
  const root = await mkdtemp(join(tmpdir(), "golden-startup-"));
  const golden = join(root, "golden");
  const events: string[] = [];
  const modules = join(root, "node_modules");
  const compiler = join(root, "packages", "compiler");
  const names = [
    "blob-attributes",
    "identity",
    "native-events",
    "task-cancellation",
    "embed-security",
    "lifecycle",
  ];

  let childPending = false;

  async function put(path: string, body: string | Uint8Array) {
    const target = join(root, path);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
  }

  try {
    await put("golden/server.ts", await readFile(new URL("./server.ts", wrapper)));
    await put("golden/index.html", "fixture");
    await put("golden/verify-packages.ts", "export function verifyWorkspacePackages() {}");
    await put(
      "packages/compiler/package.json",
      JSON.stringify({
        name: "@hesperia/compiler",
        type: "module",
        exports: { "./tooling": "./dist/tooling.js" },
      }),
    );
    await put(
      "packages/compiler/dist/tooling.js",
      "export const emitAnalysis = 0, openCheckingProject = 0;",
    );
    await mkdir(join(modules, "@hesperia"), { recursive: true });
    await symlink(compiler, join(modules, "@hesperia/compiler"), "junction");
    await put("node_modules/aeolia/package.json", '{"name":"aeolia"}');

    for (const name of names) {
      const folder = name === "identity" ? "native-identity" : name;

      await put(
        "golden/fixtures/" + folder + "/" + name + ".fixture.ts",
        "console.log('" + name + "')",
      );
    }

    await put(
      "node_modules/@hesperia/tooling/project-service.js",
      `
import { basename } from "node:path";
export const prepareBuild = root => basename(root);
export const writeBuild = (root, name, { mountURL, generatedAssets }) => ({
  name, version: 4, control: { kind: "browser" }, inventory: { files: new Map() },
  deployment: { mountPathname: mountURL, generatedAssets: {
    root: { kind: "path", pathname: generatedAssets.baseURL }
  } }
});
`,
    );
    await put(
      "node_modules/@hesperia/hosting/internal.js",
      "export const BROWSER_MODULE_PRELOADS_ASSET = '/preloads';\n" +
        "export const BROWSER_STATIC_ROUTING_ASSET = '/routes';",
    );
    await put(
      "node_modules/@hesperia/hosting/index.js",
      `
import {
  stylingHeld, valuesAcquired, release, development,
} from "../../../golden/development-listener-owner";
export const readTargetedBuild = output => output;
export async function createTargetedHost({ name }) {
  if (name === "optional-styling") {
    stylingHeld.resolve();
    await release.promise;
    if (process.env.STARTUP_MODE === "refuse-production") throw new Error("production refused");
    console.error("CONTROL:acquired");
  }
  const resource = {
    kind: "browser",
    host: { handle() {} },
    async close() { console.error("CONTROL:closed:" + name); },
  };
  if (name === "public-values") {
    console.error("CONTROL:values-acquired");
    valuesAcquired.resolve();
  }
  if (name === "optional-styling" && process.env.STARTUP_MODE === "production-first") {
    console.error("CONTROL:production-first");
    development.resolve();
  }
  return resource;
}
`,
    );
    await put(
      "golden/development-listener-owner.ts",
      `
export const stylingHeld = Promise.withResolvers();
export const valuesAcquired = Promise.withResolvers();
export const release = Promise.withResolvers();
export const development = Promise.withResolvers();
export function openDevelopmentListener({ register, startupInterrupted }) {
  const mode = process.env.STARTUP_MODE;
  const waiting = ["production-first", "refuse-production", "refuse-development", "stop-both"]
    .includes(mode);
  let stopped = false;
  register(
    () => {
      if (stopped) return;
      stopped = true;
      console.error("CONTROL:stop");
      if (waiting) development.reject(startupInterrupted);
      release.resolve();
    },
    { async close() { console.error("CONTROL:closed:development"); } },
    () => undefined,
  );
  if (waiting) {
    console.error("CONTROL:development-pending");
    return development.promise.then(() => new URL("http://127.0.0.1/"));
  }
  return Promise.resolve(new URL("http://127.0.0.1/"));
}
`,
    );
    await put(
      "golden/verify-aeolia-inputs.ts",
      `
import { stylingHeld, valuesAcquired, release, development } from "./development-listener-owner";
export async function verifyAeoliaInputs() {
  await Promise.all([stylingHeld.promise, valuesAcquired.promise]);
  console.error("CONTROL:identity");
  if (process.env.STARTUP_MODE === "refuse") throw new Error("identity refused");
  if (process.env.STARTUP_MODE === "refuse-development")
    development.reject(new Error("development refused"));
  if (["eof", "refuse-development", "stop-both"].includes(process.env.STARTUP_MODE))
    await release.promise;
  release.resolve();
  console.error("CONTROL:verified");
}
`,
    );

    const reservation = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("reserved"),
    });
    const port = reservation.port;

    await reservation.stop(true);

    const child = spawn(process.execPath, [join(golden, "server.ts")], {
      cwd: golden,
      env: {
        ...process.env,
        HESPERIA_GOLDEN_PORT: String(port),
        HESPERIA_GOLDEN_OWNER_PIPE: "1",
        HESPERIA_GOLDEN_STARTUP_TRACE: "1",
        STARTUP_MODE: mode,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    childPending = true;
    child.once("close", () => {
      childPending = false;
    });

    const closed = once(child, "close");
    const ready = Promise.withResolvers<void>();
    const lines = createInterface({ input: child.stderr });
    const stdout: string[] = [];
    const stderr: string[] = [];

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdout.push(chunk));
    lines.on("line", (line) => {
      stderr.push(line);

      if (line.startsWith("[hesperia-golden-startup] ")) {
        const { phase, event, fixture } = JSON.parse(
          line.slice("[hesperia-golden-startup] ".length),
        );

        events.push([phase, event, fixture].filter(Boolean).join(":"));

        if (phase === "listener" && event === "complete") ready.resolve();
      } else if (line.startsWith("CONTROL:")) {
        events.push(line);

        if (interrupted && line === "CONTROL:identity") child.stdin.end();
      }
    });

    try {
      if (succeeds) {
        await bounded(
          Promise.race([
            ready.promise,
            closed.then(() => {
              throw new Error(stderr.join("\n"));
            }),
          ]),
          10000,
        );

        for (const path of ["health", ...names.map((name) => name + ".js")]) {
          const response = await fetch("http://127.0.0.1:" + port + "/" + path, {
            signal: AbortSignal.timeout(2000),
          });

          expect(response.status).toBe(200);
          expect(await response.text()).toContain(
            path === "health" ? "hesperia-golden-ready" : path.slice(0, -3),
          );
        }

        child.stdin.end();
      }

      const [code, signal] = await bounded(closed, 10000);

      expect(signal).toBeNull();
      expect(code === 0).toBe(succeeds || interrupted);

      const output = stdout.join("");

      expect(output.includes("production hosts closed")).toBe(succeeds || interrupted);
      expect(output.includes("entrypoint output mapping verified")).toBe(succeeds);
      expect(output.includes("Aeolia inputs share one emitted package root")).toBe(succeeds);

      // Bun can also print nearby fixture source containing other refusal literals.
      const failures = stderr.flatMap((line) => {
        const match = /^(?:error|Error): (.+)$/u.exec(Bun.stripANSI(line));

        return match ? [match[1]] : [];
      });
      const role = mode === "refuse" ? "identity" : mode.slice("refuse-".length);

      expect(failures).toEqual(succeeds || interrupted ? [] : [`${role} refused`]);

      if (!succeeds) expect(events).not.toContain("listener:begin");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");

      await bounded(closed, 5000);
      lines.close();
    }
  } finally {
    if (!childPending) await rm(root, { recursive: true, force: true });
  }

  expect(events.filter((event) => event.startsWith("CONTROL:closed:")).sort()).toEqual([
    "CONTROL:closed:checklist",
    "CONTROL:closed:component-css",
    "CONTROL:closed:development",
    ...(mode === "refuse-production" ? [] : ["CONTROL:closed:optional-styling"]),
    "CONTROL:closed:public-values",
  ]);

  expectInOrder(events, "CONTROL:values-acquired", "CONTROL:identity");
  expectInOrder(events, "fixture-resources-close:begin", "fixture-resources-close:complete");

  return events;
}

function expectInOrder(events: string[], ...ordered: string[]) {
  expect(events.filter((event) => ordered.includes(event))).toEqual(ordered);
}

test("checklist releases the bundle while styling is held, readiness joins both", async () => {
  const events = await startupJoin("ready");

  expectInOrder(
    events,
    "production-publication:complete:component-css",
    "production-build:begin:checklist",
    "production-publication:complete:checklist",
    "fixture-bundle:begin",
    "fixture-bundle:complete",
    "CONTROL:identity",
    "CONTROL:verified",
    "CONTROL:acquired",
    "production-publication:complete:optional-styling",
    "listener:begin",
    "listener:complete",
    "server-stop:complete",
  );
  expectInOrder(events, "bundle-identity:complete", "listener:begin");
}, 40000);

test("identity failure stops development and joins the late host before cleanup", async () => {
  const events = await startupJoin("refuse");

  expect(events).not.toContain("listener:begin");
  expect(events).not.toContain("bundle-identity:complete");
  expectInOrder(
    events,
    "CONTROL:identity",
    "CONTROL:stop",
    "CONTROL:acquired",
    "startup:failed",
    "fixture-resources-close:begin",
  );
}, 40000);

test("owner EOF during identity verification waits for the interrupted continuation", async () => {
  const events = await startupJoin("eof");

  expect(events).not.toContain("listener:begin");
  expect(events).not.toContain("bundle-identity:complete");
  expectInOrder(
    events,
    "CONTROL:identity",
    "owner-eof:complete",
    "CONTROL:stop",
    "CONTROL:verified",
    "startup:interrupted",
    "fixture-resources-close:begin",
  );
}, 40000);

test("production can publish before development without admitting the listener", async () => {
  const events = await startupJoin("production-first");

  expectInOrder(
    events,
    "CONTROL:development-pending",
    "production-publication:complete:public-values",
    "production-build:begin:optional-styling",
    "CONTROL:identity",
    "CONTROL:production-first",
    "optional-styling-development-listener:complete",
    "listener:begin",
    "listener:complete",
    "server-stop:complete",
  );
  expectInOrder(events, "production-publication:complete:optional-styling", "listener:begin");
}, 40000);

test("development refusal retires a production host acquired after the stop", async () => {
  const events = await startupJoin("refuse-development");

  expectInOrder(
    events,
    "CONTROL:development-pending",
    "CONTROL:identity",
    "CONTROL:stop",
    "CONTROL:acquired",
    "startup:failed",
    "CONTROL:closed:optional-styling",
  );
}, 40000);

test("production refusal interrupts pending development without acquiring a host", async () => {
  const events = await startupJoin("refuse-production");

  expect(events).not.toContain("CONTROL:acquired");
  expectInOrder(
    events,
    "CONTROL:development-pending",
    "CONTROL:verified",
    "CONTROL:stop",
    "startup:failed",
    "CONTROL:closed:development",
  );
}, 40000);

test("owner EOF joins pending development and the late production host", async () => {
  const events = await startupJoin("stop-both");

  expectInOrder(
    events,
    "CONTROL:development-pending",
    "CONTROL:identity",
    "owner-eof:complete",
    "CONTROL:stop",
    "CONTROL:acquired",
    "startup:interrupted",
    "CONTROL:closed:optional-styling",
  );
}, 40000);
