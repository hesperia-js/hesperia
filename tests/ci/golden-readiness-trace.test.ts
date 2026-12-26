import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const wrapper = new URL("../../golden/optional-styling-development.ts", import.meta.url);

async function exercise(mode: "ready" | "pending" | "refuse", trace: boolean) {
  const root = await mkdtemp(join(tmpdir(), "golden-trace-"));
  const golden = join(root, "golden");
  const tooling = join(root, "node_modules", "@hesperia", "tooling");
  const bundle = join(root, "packages", "tooling", "dist", "development");
  let child: ReturnType<typeof spawn> | undefined;
  let retired: Promise<unknown[]> | undefined;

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
  if (process.env.FIXTURE_MODE === "pending") {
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
    await server.stop(true);
    if (process.env.FIXTURE_MODE === "refuse") throw new Error("fixture close refusal");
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
    const out = createInterface({ input: child.stdout! });
    const err = createInterface({ input: child.stderr! });

    out.on("line", (line) => {
      stdout.push(line);
      if (mode !== "pending" && line.startsWith("listening ")) barrier.resolve();
    });
    err.on("line", (line) => {
      stderr.push(line);
      if (mode === "pending" && line === "FIXTURE:entered") barrier.resolve();
    });

    const exited = once(child, "close");
    const endedEarly = exited.then(() => {
      throw new Error("Child exited before barrier");
    });
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => deadline.reject(new Error("Fixture deadline")), 10_000);

    retired = exited;

    try {
      await Promise.race([barrier.promise, endedEarly, deadline.promise]);
      child.stdin!.end();
      const [code, signal] = await Promise.race([exited, deadline.promise]);

      return { stdout, stderr, code, signal, pid: child.pid };
    } finally {
      clearTimeout(timer);
      out.close();
      err.close();
    }
  } finally {
    try {
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    } finally {
      await retired?.catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  }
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

test("owner EOF closes a ready listener and retains its protocol", async () => {
  const result = await exercise("ready", true);
  const expected = [...readyHost, "listener-close:complete", "closed-marker:complete"];

  expect(result.code).toBe(0);
  expect(result.signal).toBeNull();
  expect(result.stdout).toHaveLength(2);
  expect(result.stdout[0]).toMatch(new RegExp(`^listening ${result.pid} [0-9]+$`));
  expect(result.stdout[1]).toBe(`closed ${result.pid}`);
  expect(phases(result)).toEqual(expected);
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
  expect(phases(result)).toEqual([
    ...entered,
    "owner-eof:begin",
    "dev-project:complete",
    "listener-close:begin",
    "listener-close:complete",
    "closed-marker:complete",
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
  expect(phases(result)).toEqual([...readyHost, "listener-close:failed"]);
}, 15_000);
