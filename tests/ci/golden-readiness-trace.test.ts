import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const wrapper = new URL("../../golden/optional-styling-development.ts", import.meta.url);

async function exercise(
  mode: "ready" | "pending" | "refuse" | "pending-refuse" | "pending-close",
  trace: boolean,
) {
  const root = await mkdtemp(join(tmpdir(), "golden-trace-"));
  const golden = join(root, "golden");
  const tooling = join(root, "node_modules", "@hesperia", "tooling");
  const bundle = join(root, "packages", "tooling", "dist", "development");
  let child: ReturnType<typeof spawn> | undefined;
  let retired: Promise<void> | undefined;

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
export async function devProject() {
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
    if (process.env.FIXTURE_MODE === "refuse" || process.env.FIXTURE_MODE === "pending-refuse")
      throw new Error("fixture close refusal");
  } };
}
`;

      await writeFile(join(bundle, "server.js"), source);
      child = spawn(process.execPath, [join(golden, "optional-styling-development.ts")], {
        cwd: root,
        env: {
          ...process.env,
          HESPERIA_GOLDEN_OWNER_PIPE: "1",
          HESPERIA_GOLDEN_STARTUP_TRACE: trace ? "1" : "0",
          FIXTURE_MODE: mode,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdout: string[] = [];
      const stderr: string[] = [];
      const barrier = Promise.withResolvers<void>();
      const closePending = Promise.withResolvers<number>();
      const out = createInterface({ input: child.stdout! });
      const err = createInterface({ input: child.stderr! });

      out.on("line", (line) => {
        stdout.push(line);

        if (mode !== "pending" && mode !== "pending-refuse" && line.startsWith("listening "))
          barrier.resolve();
      });
      err.on("line", (line) => {
        stderr.push(line);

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

        const [code, signal] = await Promise.race([exited, deadline.promise]);

        return { ok: true as const, value: { stdout, stderr, code, signal, pid: child.pid } };
      } finally {
        clearTimeout(timer);
        out.close();
        err.close();
      }
    } catch (cause) {
      return { ok: false as const, cause };
    }
  })();

  try {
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

    await rm(root, { recursive: true, force: true });
  } catch (cleanupError) {
    if (!outcome.ok)
      throw new AggregateError([outcome.cause, cleanupError], "Fixture cleanup failed");

    throw cleanupError;
  }

  if (!outcome.ok) throw outcome.cause;

  return outcome.value;
}

function phases(result: Awaited<ReturnType<typeof exercise>>) {
  const prefix = "[hesperia-golden-development-trace] ";
  const lines = result.stderr.filter((line) => line.startsWith(prefix));

  expect(lines.length).toBeLessThanOrEqual(16);

  return lines.map((line, index) => {
    const event = JSON.parse(line.slice(prefix.length)) as Record<string, unknown>;

    expect(Object.keys(event).sort()).toEqual(["elapsedMs", "event", "phase", "pid", "sequence"]);
    expect(event.pid).toBe(result.pid);
    expect(event.sequence).toBe(index + 1);
    expect(Number.isSafeInteger(event.elapsedMs)).toBe(true);
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);

    return String(event.phase) + ":" + String(event.event);
  });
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
  expect(phases(result)).toEqual(expected);
  expect(result.stderr.filter((line) => line === "FIXTURE:close")).toHaveLength(1);
}, 15_000);

test("explicit trace disable preserves protocol without records", async () => {
  const result = await exercise("ready", false);

  expect(result.code).toBe(0);
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(phases(result)).toEqual([]);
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
