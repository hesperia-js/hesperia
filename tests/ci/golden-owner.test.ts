import { test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const server = `import { appendFileSync, writeSync } from "node:fs";

if (process.env.HESPERIA_GOLDEN_OWNER_PIPE !== "1") process.exit(22);

const mode = process.env.GOLDEN_OWNER_TEST;

if (mode === "exit") {
  writeSync(2, "PRIVATE_CHILD_TAIL".repeat(256));
  process.exit(23);
}

let probes = 0;
const listener = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.HESPERIA_GOLDEN_PORT),
  fetch(request) {
    if (new URL(request.url).pathname !== "/health") return new Response(null, { status: 404 });
    appendFileSync("events", "health\\n");
    if (mode === "wrong-health" && ++probes === 2) process.exit(23);
    const body = mode === "wrong-health" ? "hesperia-golden-ready " : "hesperia-golden-ready";
    return new Response(body);
  },
});

process.stdin.once("end", async () => {
  appendFileSync("events", "eof\\n");
  if (mode === "force") return;
  await listener.stop(true);
  const pid = mode === "wrong-pid" ? process.pid + 1 : process.pid;
  writeSync(1, "[hesperia-golden-owner] production hosts closed pid=" + pid + "\\n");
  if (mode === "marked-live") {
    setInterval(() => {}, 1000);
  }
  if (mode === "exited-open") {
    writeSync(2, "pending stderr");
    process.exit(0);
  }
});
process.stdin.resume();
console.log("[hesperia-golden] Browse fixtures at " + listener.url);
setTimeout(() => process.exit(24), 15_000).unref();
`;

const check = `import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import setup from "./playwright-server-owner/setup.mjs";
import teardown from "./playwright-server-owner/teardown.mjs";
import { failGoldenSetup, startGoldenServer, streamJoinObservation, withJoinObservation } from "./playwright-server-owner/owner.mjs";

const mode = process.env.GOLDEN_OWNER_TEST;
const prefix = "Golden global setup failed and its server did not retire cleanly ";

const reservation = createServer().listen(0, "127.0.0.1");
await once(reservation, "listening");
process.env.HESPERIA_GOLDEN_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("Expected owner rejection");
}

try {
  if (mode === "exit" || mode === "wrong-health") {
    const original = await rejection(startGoldenServer());
    const combined = await rejection(setup());
    assert.ok(combined instanceof AggregateError);
    assert.equal(combined.errors.length, 2);
    assert.equal(combined.errors[0], original);
    const cleanup = combined.errors[1];
    assert.equal(combined.message, prefix +
      "[setup=early-exit code=23 signal=null; cleanup=unclean-exit code=23 signal=null]");
    assert.ok(combined.message.length < 256);
    assert.ok(!combined.message.includes("PRIVATE_CHILD_TAIL"));
    assert.equal(combined.cause, undefined);
    assert.match(original.message, /exited before readiness: code=23, signal=null/u);
    assert.match(cleanup.message, /normal teardown: code=23, signal=missing/u);
    if (mode === "exit") assert.match(cleanup.message, /PRIVATE_CHILD_TAIL/u);
    else assert.equal(readFileSync("events", "utf8"), "health\\nhealth\\n");
  } else {
    const launches = channel("child_process");
    const children = [];
    const record = ({ process }) => children.push(process);
    const events = [];
    if (mode === "exited-open") launches.subscribe(record);
    const close = await setup().finally(() => {
      if (mode === "exited-open") launches.unsubscribe(record);
    });
    if (mode === "exited-open") {
      assert.equal(children.length, 1);
      const [leader] = children;
      const stream = leader.stderr;
      // Keep the original pipe unread across leader exit, without relying on inheritance.
      const hold = () => {};
      stream.on("readable", hold);
      let output = "";
      stream.on("data", chunk => { output += chunk; });
      leader.once("exit", () => events.push("exit"));
      leader.once("close", () => events.push("close"));
      setTimeout(() => {
        events.push("release");
        stream.off("readable", hold);
        stream.resume();
      }, 6500);
      stream.once("end", () => events.push(output));
    }
    if (mode === "force" || mode === "marked-live" || mode === "exited-open") {
      let inspected = false;
      const cause = {
        get message() {
          inspected = true;
          throw new Error("Unexpected cause inspection");
        },
      };
      const combined = await rejection(failGoldenSetup(cause));
      if (mode !== "exited-open") {
        assert.equal(typeof combined.message, "string");
        assert.ok(!combined.message.includes("~"));
      }
      assert.equal(inspected, false);
      assert.ok(combined instanceof AggregateError);
      assert.equal(combined.errors.length, 2);
      assert.equal(combined.errors[0], cause);
      const cleanup = combined.errors[1];

      if (mode !== "exited-open") {
        assert.equal(typeof cleanup.message, "string");
        assert.ok(!cleanup.message.includes("~"));
      }

      assert.ok(cleanup instanceof AggregateError);
      assert.equal(cleanup.errors.length, 2);
      const [timeout, fallback] = cleanup.errors;
      assert.ok(timeout instanceof Error);
      assert.equal(timeout.message.split("\\n")[0],
        "Golden server did not finish graceful listener and Host cleanup within five seconds. " +
        "Forced process-tree cleanup is a failure.");
      const refused = mode === "exited-open";
      const windows = process.platform === "win32";
      const forcedExit = windows
        ? cleanup.message.match(/code=-?[0-9]{1,10} signal=null/u)?.[0]
        : "code=null signal=SIGKILL";
      const exit = refused ? "code=0 signal=null" : forcedExit;
      assert.ok(exit);
      assert.notEqual(exit, "code=24 signal=null");
      const pipe = cleanup.message.match(/end=1 finish=1 close=[01] err=0/u)?.[0];
      assert.ok(pipe);
      const marker = mode === "force" ? 0 : 1;
      const before = refused ? "pre=exit code=0" : "pre=pending";
      const action = refused ? "refused" : "attempted";
      const forced = windows ? "taskkill:0" : "group:sent";
      const result = refused ? "refused" : forced;
      const summary = "forced-join force=" + action + " " + exit + " " + pipe +
        " marker=" + marker + " " + before + " via=" + result;
      assert.equal(cleanup.message,
        "Golden startup cleanup required force [cleanup=" + summary + "]");
      assert.ok(cleanup.message.length < 200);
      const expectedMessage = prefix + "[setup=unknown; cleanup=" + summary + "]";
      assert.equal(combined.message.slice(0, expectedMessage.length), expectedMessage);
      const suffix = combined.message.slice(expectedMessage.length);
      assert.ok(refused ? suffix === "~EP" || suffix === "~BP" : suffix === "");
      assert.ok(combined.message.length < 256);
      assert.equal(combined.cause, undefined);
      assert.equal(cleanup.cause, undefined);
      const widest = "code=-2147483648 signal=null";
      const setup = refused ? "early-exit " + widest : "deadline-health-unconfirmed";
      const boundary = summary.replace(exit, widest).replace(before,
        refused ? "pre=exit code=-2147483648" : before).replace("via=" + result,
        refused ? "via=refused" : "via=taskkill:-2147483648");
      assert.ok(cleanup.message.replace(summary, boundary).length < 200);
      assert.ok(combined.message.replace("setup=unknown", "setup=" + setup)
        .replace(summary, boundary).length < 256);
      if (refused) {
        assert.ok(combined.message.endsWith("~EP") || combined.message.endsWith("~BP"));
        assert.deepEqual(events, ["exit", "release", "pending stderr", "close"]);
        assert.deepEqual(fallback, {
          attempted: false,
          result: "original leader exited before stdio closed; refusing a stale-pid tree kill",
        });
      } else if (process.platform === "win32") {
        assert.equal(fallback.attempted, true);
        assert.equal(fallback.command, "taskkill /PID <original pid> /T /F");
        assert.equal(fallback.status, 0);
        assert.equal(fallback.error, undefined);
        assert.equal(typeof fallback.stdout, "string");
        assert.equal(typeof fallback.stderr, "string");
      } else {
        assert.deepEqual(fallback, {
          attempted: true,
          command: "SIGKILL original detached process group",
        });
      }
    } else if (mode === "wrong-pid")
      await assert.rejects(close(), /exited unsuccessfully during normal teardown/u);
    else await close();
    await close();

    if (mode === "clean") {
      assert.equal(streamJoinObservation(undefined), "unavailable");
      assert.equal(streamJoinObservation({}), "unavailable");
      assert.equal(streamJoinObservation({ readableEnded: 1, closed: false }), "unavailable");
      assert.equal(streamJoinObservation({ readableEnded: false, closed: "false" }), "unavailable");
      assert.equal(streamJoinObservation({ get readableEnded() { throw new Error(); } }), "unavailable");
      assert.equal(streamJoinObservation({
        readableEnded: false,
        get closed() { throw new Error(); },
      }), "unavailable");
      assert.equal(streamJoinObservation({ readableEnded: true, closed: true }), "ended-closed");
      assert.equal(streamJoinObservation({ readableEnded: true, closed: false }), "ended");
      assert.equal(streamJoinObservation({ readableEnded: false, closed: true }), "closed");
      assert.equal(streamJoinObservation({ readableEnded: false, closed: false }), "pending");
      const observation = { stdout: "ended", stderr: "pending" };
      assert.equal(withJoinObservation("base", observation, 200), "base~EP");
      assert.equal(withJoinObservation("base", undefined, 200), "base");
      assert.equal(withJoinObservation("base", { stdout: "unknown", stderr: "pending" }, 200), "base");
      assert.equal(withJoinObservation("base", {
        get stdout() { throw new Error(); },
      }, 200), "base");
      assert.equal(withJoinObservation("x".repeat(196), observation, 200), "x".repeat(196) + "~EP");
      assert.equal(withJoinObservation("x".repeat(197), observation, 200), "x".repeat(197));
      assert.equal(withJoinObservation("x".repeat(252), observation, 256), "x".repeat(252) + "~EP");
      assert.equal(withJoinObservation("x".repeat(253), observation, 256), "x".repeat(253));
    }

    assert.match(readFileSync("events", "utf8"), /^(health\\n)+eof\\n$/u);
  }
} finally {
  await teardown();
  await teardown();
}
`;

async function checkOwner(
  mode: "exit" | "clean" | "wrong-health" | "wrong-pid" | "force" | "marked-live" | "exited-open",
) {
  const root = await mkdtemp(join(tmpdir(), "hesperia-golden-owner-"));
  const directory = "playwright-server-owner";

  try {
    await mkdir(join(root, directory));

    for (const name of ["owner.mjs", "setup.mjs", "teardown.mjs"])
      await copyFile(
        resolve(import.meta.dir, "../../golden", directory, name),
        join(root, directory, name),
      );

    await writeFile(join(root, "server.ts"), server);
    await writeFile(join(root, "check.mjs"), check);

    const result = spawnSync("node", ["check.mjs"], {
      cwd: root,
      env: {
        ...process.env,
        GOLDEN_OWNER_TEST: mode,
        HESPERIA_GOLDEN_STARTUP_TRACE: mode === "clean" || mode === "exited-open" ? "1" : "0",
      },
      encoding: "utf8",
      timeout: 25_000,
    });

    if (result.error) throw result.error;

    if (result.status !== 0 || result.signal !== null)
      throw new Error(`Golden owner ${mode} control failed\n${result.stderr}${result.stdout}`);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

test("Golden setup reports early exit and cleanup without repeating worker tails", async () => {
  await checkOwner("exit");
});

test("Golden setup admits live health and joins the marked child once on owner EOF", async () => {
  await checkOwner("clean");
});

test("Golden setup retries a 200 health body with a trailing space", async () => {
  await checkOwner("wrong-health");
});

test("Golden teardown rejects a clean exit with another process's closure marker", async () => {
  await checkOwner("wrong-pid");
});

test("Golden setup preserves an opaque failure and reports forced listener cleanup", async () => {
  await checkOwner("force");
});

test("Golden still fails forced cleanup when the marked leader remains alive", async () => {
  await checkOwner("marked-live");
});

test("Golden refuses a stale leader PID and joins its remaining stderr pipe", async () => {
  await checkOwner("exited-open");
});
