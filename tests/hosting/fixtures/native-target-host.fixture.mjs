import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  createNativeTargetedHost,
  NativeModuleLifetimeError,
} from "../../../packages/hosting/dist/internal/index.js";
import { createTargetedHost } from "../../../packages/hosting/dist/index.js";

const stagingRoot = resolve(process.argv[2]);
const runtime = process.argv[3];
const entryPath = "server/entry.mjs";
const buildIdentity = "native-artifact-lifetime-fixture";
const startupPath = "/assets/startup.mjs";
const completed = [];
const retainedDirectories = [];
const binding = (selectedRuntime, selectedProfile) => {
  const profile = selectedProfile ?? (selectedRuntime === "node" ? "fetch" : "hono");
  const descriptor = selectedRuntime === "node" ? "node-fetch" : `bun-${profile}`;

  return {
    version: 1,
    declaration: { version: 1, runtime: selectedRuntime, profile },
    descriptorIdentity: `hesperia.target/${descriptor}/1`,
    descriptorRevision: 1,
  };
};

function capture(modules, selectedRuntime = runtime, selectedProfile) {
  const startupSource = "export function start() {}";
  const hosting = {
    version: 3,
    mode: "production",
    standaloneMountURL: "/app",
    startupAsset: startupPath,
    assets: [
      {
        path: startupPath,
        sha256: createHash("sha256").update(startupSource).digest("hex"),
        contentType: "text/javascript",
      },
    ],
    publicFiles: [],
    serverPages: [
      {
        version: 1,
        routeId: "home",
        buildIdentity,
        format: "document",
        serverEntry: { path: entryPath, exportName: "entry" },
        projection: {
          producer: "ssr",
          activation: "none",
          delivery: "complete",
          hydrationMismatch: "client-remount",
        },
      },
    ],
    serverArtifacts: [...modules].map(([path, source]) => ({
      path,
      sha256: createHash("sha256").update(source).digest("hex"),
    })),
  };

  return {
    control: {
      version: 3,
      kind: "server",
      productionTarget: binding(selectedRuntime, selectedProfile),
      hosting,
    },
    inventory: {
      hosting,
      files: new Map([[startupPath, new Blob([startupSource], { type: "text/javascript" })]]),
      publicFiles: new Map(),
      serverFiles: new Map([...modules].map(([path, source]) => [path, new Blob([source])])),
    },
  };
}

function entrySource(body = "return undefined;", identity = buildIdentity) {
  return `globalThis.__nativeTargetFixture.evaluations++;
export const entry = {
  buildIdentity: ${JSON.stringify(identity)},
  async renderRequest(request) {
    globalThis.__nativeTargetFixture.calls++;
    ${body}
  }
};`;
}

function gate() {
  let release;
  const promise = new Promise((resolveGate) => {
    release = resolveGate;
  });

  return { promise, release };
}

async function retained(error, modules) {
  assert.ok(error instanceof NativeModuleLifetimeError);

  const directory = error.stagingDirectory;

  assert.equal(dirname(directory), stagingRoot);

  const actualFiles = [];
  const directories = [directory];

  while (directories.length) {
    const current = directories.pop();

    for (const file of await readdir(current, { withFileTypes: true })) {
      const path = join(current, file.name);

      if (file.isDirectory()) directories.push(path);
      else {
        assert.ok(file.isFile());

        actualFiles.push(path);
      }
    }
  }

  assert.deepEqual(
    actualFiles.sort(),
    [...modules.keys()].map((path) => join(directory, path)).sort(),
  );

  for (const [path, source] of modules) {
    assert.equal(await readFile(join(directory, path), "utf8"), source);
  }

  retainedDirectories.push(directory);

  return directory;
}

async function beforeEvaluation() {
  const modules = new Map([[entryPath, entrySource()]]);
  const before = await readdir(stagingRoot);

  globalThis.__nativeTargetFixture = { evaluations: 0, calls: 0 };

  await assert.rejects(
    createTargetedHost(capture(modules, "bun", "elysia")),
    /production-target-unavailable: hesperia\.target\/bun-elysia\/1:/u,
  );

  assert.equal(globalThis.__nativeTargetFixture.evaluations, 0);
  assert.deepEqual(await readdir(stagingRoot), before);

  completed.push("unavailable-public-profile-admission");

  const oversizedComponent = `${"x".repeat(300)}.mjs`;
  const cases = [
    {
      name: "nonliteral-import",
      modules: new Map([
        [entryPath, entrySource('const path = "./late.mjs"; await import(path);')],
        ["server/late.mjs", "export const value = true;"],
      ]),
      error: /non-literal module import/u,
    },
    {
      name: "missing-edge",
      modules: new Map([[entryPath, entrySource('await import("./missing.mjs");')]]),
      error: /imports outside its capture/u,
    },
    {
      name: "unreached-module",
      modules: new Map([
        [entryPath, entrySource()],
        ["server/orphan.mjs", "export const orphan = true;"],
      ]),
      error: /exactly the selected entry import closure/u,
    },
    {
      name: "file-directory-capture-conflict",
      modules: new Map([
        [
          entryPath,
          entrySource('await import("../blocker.mjs"); await import("../blocker.mjs/child.mjs");'),
        ],
        ["blocker.mjs", "export const file = true;"],
        ["blocker.mjs/child.mjs", "export const child = true;"],
      ]),
      error: /server artifact paths conflict as a file and directory/u,
    },
    {
      name: "filesystem-component-write-failure",
      modules: new Map([
        [entryPath, entrySource(`await import("../${oversizedComponent}");`)],
        [oversizedComponent, "export const value = true;"],
      ]),
      error: (cause) =>
        cause instanceof Error &&
        ["ENAMETOOLONG", "ENOENT", "EINVAL"].includes(cause.code) &&
        typeof cause.path === "string" &&
        dirname(dirname(cause.path)) === stagingRoot &&
        cause.path.endsWith(oversizedComponent),
    },
  ];

  if (runtime === "node") {
    cases.push({
      name: "bun-platform-import-under-node",
      modules: new Map([[entryPath, `import "bun";\n${entrySource()}`]]),
      error: /not a captured relative path: bun/u,
    });
  }

  for (const fixture of cases) {
    globalThis.__nativeTargetFixture = { evaluations: 0, calls: 0 };

    await assert.rejects(createNativeTargetedHost(capture(fixture.modules)), fixture.error);

    assert.equal(globalThis.__nativeTargetFixture.evaluations, 0);
    assert.deepEqual(await readdir(stagingRoot), before);

    completed.push(fixture.name);
  }
}

async function afterEvaluation() {
  const original = new Error("actual captured evaluation failure");
  const cases = [
    {
      name: "native-import-link-failure",
      evaluations: 0,
      modules: new Map([
        [
          entryPath,
          `import { missing } from "./dependency.mjs";\n${entrySource("return missing;")}`,
        ],
        ["server/dependency.mjs", "export const existing = true;"],
      ]),
      check: (cause) => {
        assert.ok(cause instanceof Error);
        assert.match(cause.message, /missing|export|binding/iu);
      },
    },
    {
      name: "captured-evaluation-failure",
      evaluations: 1,
      modules: new Map([
        [
          entryPath,
          "globalThis.__nativeTargetFixture.evaluations++; throw globalThis.__nativeTargetFixture.original;",
        ],
      ]),
      check: (cause) => assert.equal(cause, original),
    },
    {
      name: "invalid-native-entry-export",
      evaluations: 1,
      modules: new Map([
        [entryPath, "globalThis.__nativeTargetFixture.evaluations++; export const entry = false;"],
      ]),
      check: (cause) => {
        assert.ok(cause instanceof TypeError);
        assert.match(cause.message, /request-entry record/u);
      },
    },
    {
      name: "captured-build-identity-mismatch",
      evaluations: 1,
      modules: new Map([[entryPath, entrySource("return undefined;", "different-build")]]),
      check: (cause) => {
        assert.ok(cause instanceof TypeError);
        assert.match(cause.message, /build identity does not match/u);
      },
    },
  ];

  for (const fixture of cases) {
    globalThis.__nativeTargetFixture = { evaluations: 0, calls: 0, original };
    let failure;

    try {
      await createNativeTargetedHost(capture(fixture.modules));
    } catch (cause) {
      failure = cause;
    }

    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors.length, 2);

    fixture.check(failure.errors[0]);

    await retained(failure.errors[1], fixture.modules);

    assert.equal(globalThis.__nativeTargetFixture.evaluations, fixture.evaluations);

    completed.push(fixture.name);
  }
}

async function heldRequestAndResponses() {
  const started = gate();
  const requestGate = gate();
  const cancelStarted = gate();
  const cancelGate = gate();
  const state = {
    evaluations: 0,
    lateEvaluations: 0,
    calls: 0,
    started: started.release,
    requestGate: requestGate.promise,
    cancelStarted: cancelStarted.release,
    cancelGate: cancelGate.promise,
    bodyError: new Error("actual authored response body failure"),
    responses: new Map(),
  };
  const modules = new Map([
    [
      entryPath,
      entrySource(`const state = globalThis.__nativeTargetFixture;
    const path = new URL(request.url).pathname;
    let response;
    if (path.endsWith("/held")) {
      state.started();
      await state.requestGate;
      const late = await import("./late.mjs");
      response = new Response(late.value, { status: 203, statusText: "Native held", headers: { "x-native": "held" } });
    } else if (path.endsWith("/error")) {
      response = new Response(new ReadableStream({ pull(controller) { controller.error(state.bodyError); } }), { status: 206, headers: { "x-native": "error" } });
    } else if (path.endsWith("/cancel")) {
      response = new Response(new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.of(0, 255)); },
        async cancel(reason) {
          state.cancelReason = reason;
          state.cancelStarted();
          await state.cancelGate;
          const late = await import("./late.mjs");
          state.cancelledWith = late.value;
        }
      }), { status: 202, headers: { "x-native": "cancel" } });
    } else {
      response = new Response(Uint8Array.of(0, 255, 195, 169, 13, 10), { status: 201, statusText: "Native bytes", headers: { "content-type": "application/octet-stream", "x-native": "bytes" } });
    }
    state.responses.set(path, response);
    return { kind: "raw-response", routeId: "home", response };`),
    ],
    [
      "server/late.mjs",
      'globalThis.__nativeTargetFixture.lateEvaluations++; export const value = "late-private-value";',
    ],
  ]);
  const request = (name) =>
    new Request(`https://native.test/mounted/${name}`, { headers: { accept: "text/html" } });
  const pending = [];
  let resource;

  globalThis.__nativeTargetFixture = state;

  try {
    resource = await createNativeTargetedHost(capture(modules), { mountURL: "/mounted" });

    assert.equal(resource.kind, "server");
    assert.equal(resource.host.mount.pathname, "/mounted");
    assert.equal(state.evaluations, 1);
    assert.equal(state.lateEvaluations, 0);

    const copiedHandle = resource.host.handle;
    const bytes = await copiedHandle(request("bytes"));

    assert.equal(bytes, state.responses.get("/mounted/bytes"));
    assert.equal(bytes.status, 201);
    assert.equal(bytes.statusText, "Native bytes");
    assert.equal(bytes.headers.get("content-type"), "application/octet-stream");
    assert.equal(bytes.headers.get("x-native"), "bytes");
    assert.deepEqual(
      new Uint8Array(await bytes.arrayBuffer()),
      Uint8Array.of(0, 255, 195, 169, 13, 10),
    );

    const failedBody = await copiedHandle(request("error"));

    assert.equal(failedBody, state.responses.get("/mounted/error"));
    assert.equal(failedBody.status, 206);
    assert.equal(failedBody.headers.get("x-native"), "error");

    await assert.rejects(failedBody.arrayBuffer(), (cause) => cause === state.bodyError);

    const cancellable = await copiedHandle(request("cancel"));
    const reason = new Error("actual caller cancellation reason");

    assert.equal(cancellable, state.responses.get("/mounted/cancel"));
    assert.equal(cancellable.status, 202);
    assert.equal(cancellable.headers.get("x-native"), "cancel");

    const cancelling = cancellable.body.cancel(reason);

    pending.push(cancelling);

    await cancelStarted.promise;

    assert.equal(state.cancelReason, reason);
    assert.equal(state.cancelledWith, undefined);

    const handling = copiedHandle(request("held"));

    pending.push(handling);

    await started.promise;

    const closing = resource.close();
    let closeState = "pending";
    const closed = closing.then(
      () => {
        closeState = "fulfilled";
      },
      (cause) => {
        closeState = "rejected";

        return cause;
      },
    );

    pending.push(closed);

    assert.equal(resource.close(), closing);

    const callsAtClose = state.calls;

    await assert.rejects(copiedHandle(request("late-admission")), /native host is closed/u);

    assert.equal(state.calls, callsAtClose);
    assert.equal(closeState, "pending");
    assert.equal(state.lateEvaluations, 0);

    requestGate.release();

    const held = await handling;

    assert.equal(held, state.responses.get("/mounted/held"));
    assert.equal(held.status, 203);
    assert.equal(held.statusText, "Native held");
    assert.equal(held.headers.get("x-native"), "held");
    assert.equal(await held.text(), "late-private-value");
    assert.equal(state.lateEvaluations, 1);

    const failure = await closed;
    const directory = await retained(failure, modules);

    assert.equal(closeState, "rejected");
    assert.equal(resource.close(), closing);
    assert.equal(state.cancelledWith, undefined);

    cancelGate.release();

    await cancelling;

    assert.equal(state.cancelledWith, "late-private-value");
    assert.equal(
      await readFile(join(directory, "server/late.mjs"), "utf8"),
      modules.get("server/late.mjs"),
    );
    assert.equal(resource.close(), closing);

    completed.push("held-request-and-native-response-lifetime");
  } finally {
    requestGate.release();
    cancelGate.release();

    if (resource) pending.push(resource.close());

    await Promise.allSettled(pending);
  }
}

async function invalidOwnerPairing() {
  const owner =
    "{ version: 1, entry, buildIdentity: " +
    JSON.stringify(buildIdentity) +
    ", beginClose() { globalThis.__nativeTargetFixture.ownerCalls++; }," +
    " drain() { globalThis.__nativeTargetFixture.ownerCalls++; throw new Error('invalid owner called'); } }";
  const cases = [
    {
      name: "present-undefined-native-owner",
      source: "undefined",
      error: /native owner must be an owner record/u,
    },
    {
      name: "unsupported-native-owner-version",
      source: owner.replace("version: 1", "version: 2"),
      error: /native owner must implement owner version 1/u,
    },
    {
      name: "unknown-native-owner-field",
      source: owner.replace("{ version:", "{ extra: true, version:"),
      error: /native owner must use exact own data fields/u,
    },
    {
      name: "foreign-native-owner-entry",
      source: owner.replace("entry,", "entry: { ...entry },"),
      error: /native owner does not match the selected entry/u,
    },
    {
      name: "crossed-native-owner-build",
      source: owner.replace(JSON.stringify(buildIdentity), JSON.stringify("another-build")),
      error: /native owner build identity does not match the captured plan/u,
    },
    {
      name: "accessor-native-owner-field",
      source:
        "Object.defineProperty(" +
        owner +
        ", 'buildIdentity', { get() { globalThis.__nativeTargetFixture.accessorCalls++; return " +
        JSON.stringify(buildIdentity) +
        "; } })",
      error: /native owner must use exact own data fields/u,
    },
  ];

  for (const fixture of cases) {
    const modules = new Map([
      [
        entryPath,
        entrySource() +
          "\nexport const __hesperia_native_entry_owner_v1 = " +
          fixture.source +
          ";\n",
      ],
    ]);
    const state = { evaluations: 0, calls: 0, ownerCalls: 0, accessorCalls: 0 };
    let failure;

    globalThis.__nativeTargetFixture = state;

    try {
      await createNativeTargetedHost(capture(modules));
    } catch (cause) {
      failure = cause;
    }

    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors.length, 2);
    assert.ok(failure.errors[0] instanceof TypeError);
    assert.match(failure.errors[0].message, fixture.error);

    await retained(failure.errors[1], modules);

    assert.equal(state.evaluations, 1);
    assert.equal(state.calls, 0);
    assert.equal(state.ownerCalls, 0);
    assert.equal(state.accessorCalls, 0);

    completed.push(fixture.name);
  }

  completed.push("invalid-native-owner-pairing");
}

try {
  assert.ok(runtime === "node" || runtime === "bun");
  assert.equal(typeof globalThis.Bun !== "undefined", runtime === "bun");
  assert.equal(process.env.TEMP, stagingRoot);
  assert.equal(process.env.TMP, stagingRoot);
  assert.equal(process.env.TMPDIR, stagingRoot);
  assert.equal(process.env.BUN_TMPDIR, stagingRoot);

  await beforeEvaluation();
  await afterEvaluation();
  await invalidOwnerPairing();
  await heldRequestAndResponses();

  console.log(
    JSON.stringify({
      runtime,
      executable: process.execPath,
      versions: process.versions,
      completed,
      retainedDirectories,
    }),
  );
} catch (cause) {
  console.error(cause);
  console.log(
    JSON.stringify({
      runtime,
      executable: process.execPath,
      versions: process.versions,
      completed,
      retainedDirectories,
    }),
  );
  process.exitCode = 1;
}
