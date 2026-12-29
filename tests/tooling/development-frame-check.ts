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
const watched = mode === "watch-cancel" || mode === "malformed";
const root = await mkdtemp(join(tmpdir(), "hesperia-development-frame-"));
const requestId = randomUUID();
const controller = new AbortController();
const reason = new Error("Owner retired before the first body");
const events: string[] = [];
const spawn = Bun.spawn;
let worker: Bun.Subprocess | undefined;
let held = false;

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

        if (mode !== "complete") assert.equal(message.requestId, requestId);

        assert.equal(message.frameId, watched ? 1 : 0);
        ipc(message, sender);
        events.push("header");
        return;
      }

      if (message.kind !== "development-worker-wire-body-begin-v1" || events.at(-1) !== "header")
        return ipc(message, sender);

      assert.equal(sender, worker);
      assert.equal(message.frameId, watched ? 1 : 0);

      if (mode !== "complete") assert.equal(message.requestId, requestId);

      assert.equal(message.bodyId, 0);
      assert.equal(sender.exitCode, null);
      assert.equal(sender.signalCode, null);
      assert.equal(controller.signal.aborted, false);
      events.push("body");

      if (mode === "complete") return ipc(message, sender);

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

      if (mode === "disconnect") {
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
  if (mode === "complete") {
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

    assert.deepEqual(events.slice(0, 2), ["header", "body"]);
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
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );

  if (mode === "exit") {
    assert.deepEqual(events, ["header", "body", "disconnect"]);
    assert.equal(controller.signal.aborted, false);
    assert.ok(failure instanceof TypeError);
    assert.equal(failure.message, "development IPC body header must be a record");
    return;
  }

  assert.equal(controller.signal.reason, reason);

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

  await checkTransfer();

  assert.ok(worker);
  assert.equal(events.at(-1), mode === "disconnect" ? "abort" : "disconnect");
  assert.ok(worker.exitCode !== null || worker.signalCode !== null);

  if (mode === "cancel" || mode === "watch-cancel" || mode === "disconnect")
    assert.equal(worker.signalCode, "SIGTERM");
}

try {
  Object.assign(Bun, { spawn: interceptSpawn });

  await checkWorker();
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
