import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writeProjectTypes } from "../../packages/tooling/src/page-types.ts";

const roots: string[] = [];

async function project(): Promise<string> {
  const parent = resolve(".hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "page-types-"));

  roots.push(root);

  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("route declarations follow the current snapshot without rewriting unchanged output", async () => {
  const root = await project();

  const page = (route: string) => join(root, "src/routes", route, "+page.tsx");

  const filename = await writeProjectTypes(root, new Map([[page("users/[uid]"), ""]]));

  expect(filename).toBe(join(root, "hesperia.d.ts"));

  const first = await readFile(filename, "utf8");

  expect(first).toContain('readonly "uid": string');

  const timestamp = (await stat(filename)).mtimeMs;

  await writeProjectTypes(root, new Map([[page("users/[uid]"), "changed source"]]));

  expect((await stat(filename)).mtimeMs).toBe(timestamp);

  await writeProjectTypes(root, new Map([[page("users/[userId]"), ""]]));

  const renamed = await readFile(filename, "utf8");

  expect(renamed).toContain('readonly "userId": string');

  expect(renamed).not.toContain('"uid"');

  await expect(
    writeProjectTypes(
      root,
      new Map([
        [page("users/[userId]"), ""],
        [page("users/[otherId]"), ""],
      ]),
    ),
  ).rejects.toThrow();

  expect(await readFile(filename, "utf8")).toBe(renamed);

  expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toStrictEqual([]);
});

test("a declaration temporary collision preserves the existing file", async () => {
  const root = await project();
  const uuid = "00000000-0000-4000-8000-000000000000";
  const temporary = join(root, "hesperia.d.ts." + uuid + ".tmp");
  const foreign = "another writer owns this temporary file\n";

  await writeFile(temporary, foreign);

  const script = String.raw`
const [uuid, path] = args;
const writeProjectTypes = await loadEmittedWriter(
  'import { randomUUID } from "node:crypto";',
  'const { randomUUID } = globalThis[Symbol.for("hesperia.emitted-declaration-writer-probe")];',
  { randomUUID: () => uuid },
);
await assert.rejects(writeProjectTypes(root, new Map()), { code: "EEXIST", path });
`;

  await runEmittedWriterProbe(root, script, [uuid, temporary], "Declaration collision");

  expect(await readFile(temporary, "utf8")).toBe(foreign);
  expect(await readdir(root)).not.toContain("hesperia.d.ts");
}, 30_000);

const emittedWriterPrelude = String.raw`
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, root, ...args] = process.argv.slice(2);

function replaceOnce(source, original, replacement) {
  assert.equal(source.split(original).length, 2, "An emitted writer import changed");
  return source.replace(original, replacement);
}

async function loadEmittedWriter(originalImport, probeImport, hooks) {
  const emitted = resolve(modulePath);
  const original = await readFile(emitted, "utf8");
  let source = replaceOnce(original, originalImport, probeImport);

  // Resolve the real dependencies from the original module's directory, before relocation.
  for (const specifier of ["@hesperia/compiler/tooling", "./public-values.js", "./utils.js"]) {
    const dependency = Bun.resolveSync(specifier, dirname(emitted));
    assert.ok(isAbsolute(dependency), "An emitted dependency resolved outside the file loader");
    source = replaceOnce(
      source,
      "from " + JSON.stringify(specifier) + ";",
      "from " + JSON.stringify(pathToFileURL(dependency).href) + ";",
    );
  }

  const copy = resolve(root, "writer-under-test.mjs");
  await writeFile(copy, source, { flag: "wx" });
  const key = Symbol.for("hesperia.emitted-declaration-writer-probe");
  globalThis[key] = hooks;
  try {
    const { writeProjectTypes } = await import(pathToFileURL(copy).href);
    return writeProjectTypes;
  } finally {
    delete globalThis[key];
  }
}
`;

async function runEmittedWriterProbe(
  root: string,
  script: string,
  args: readonly string[],
  label: string,
): Promise<void> {
  const entry = join(root, "writer-probe.mjs");

  await writeFile(entry, emittedWriterPrelude + script, { flag: "wx" });

  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      entry,
      resolve("packages/tooling/dist/page-types.js"),
      root,
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  let exited = false;
  const exit = child.exited;
  const exitObserved = exit.then(
    () => {
      exited = true;
    },
    () => {
      exited = true;
    },
  );
  const stdout = Promise.resolve().then(() => new Response(child.stdout).text());
  const stderr = Promise.resolve().then(() => new Response(child.stderr).text());
  const joined = Promise.allSettled([exit, stdout, stderr, exitObserved] as const);
  const failures: unknown[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let results: Awaited<typeof joined>;

  try {
    await Promise.race([
      joined,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + " child timed out")), 20_000);
      }),
    ]);
  } catch (error) {
    failures.push(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);

    if (!exited) {
      try {
        child.kill();
      } catch (error) {
        failures.push(error);
      }
    }

    results = await joined;
  }

  for (const result of results) {
    if (result.status === "rejected") failures.push(result.reason);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, label + " child cleanup failed");

  const [exitResult, stdoutResult, stderrResult] = results;

  if (
    exitResult.status !== "fulfilled" ||
    stdoutResult.status !== "fulfilled" ||
    stderrResult.status !== "fulfilled"
  )
    throw new Error(label + " child did not settle successfully");

  if (exitResult.value !== 0)
    throw new Error(
      label + " child failed: " + exitResult.value + "\n" + stdoutResult.value + stderrResult.value,
    );
}

test("the emitted writer only converges on an equal Windows publication", async () => {
  const root = await project();
  const script = String.raw`
import fs from "node:fs/promises";
import { join } from "node:path";

const { open, rename, unlink } = fs;
const windows = process.platform === "win32";
const config = { public: { releaseChannel: "preview" } };
let target;
let mode = "ordinary";
let temporary;
let expected;
let winner;
let refused;
const cleanupFailure = Object.assign(new Error("injected cleanup refusal"), { code: "EACCES" });

const probeRename = async (staged, destination) => {
  assert.equal(destination, target);
  assert.equal(temporary, undefined, "a declaration rename was retried");
  temporary = staged;
  const body = await fs.readFile(staged);
  if (mode === "ordinary") {
    expected = body;
    return rename(staged, destination);
  }
  assert.deepEqual(body, expected);
  if (mode !== "absent") {
    let published = expected;
    if (mode === "different-public") {
      const different = expected.toString("utf8").replace("export const releaseChannel:", "export const privateChannel:");
      published = Buffer.from(different);
      assert.equal(published.byteLength, expected.byteLength);
      assert.notDeepEqual(published, expected);
    }
    if (mode === "authored") published = Buffer.from("export interface Authored {}\n");

    const peer = join(root, mode, "peer");
    await fs.writeFile(peer, published, { flag: "wx" });
    if (mode === "hardlink") await fs.link(peer, destination);
    else if (mode === "symlink") await fs.symlink(peer, destination, "file");
    else await rename(peer, destination);
    winner = await fs.stat(destination, { bigint: true });
  }
  throw refused;
};
const probeOpen = async (path, ...options) => {
  if (mode === "unreadable" && path === target)
    throw Object.assign(new Error("injected destination read refusal"), { code: "EACCES" });
  return open(path, ...options);
};
const probeUnlink = async (path) => {
  if (mode === "cleanup-failed" && path === temporary) throw cleanupFailure;
  return unlink(path);
};
const writeProjectTypes = await loadEmittedWriter(
  'import { lstat, open, readFile, rename, unlink } from "node:fs/promises";',
  'import { lstat, readFile } from "node:fs/promises";\n' +
    'const { open, rename, unlink } = globalThis[Symbol.for("hesperia.emitted-declaration-writer-probe")];',
  { open: probeOpen, rename: probeRename, unlink: probeUnlink },
);
const modes = [
  "ordinary", "equal", "different-public", "authored", "unrelated-error",
  "absent", "unreadable", "hardlink", "cleanup-failed",
];
if (!windows) modes.push("symlink");

for (mode of modes) {
  const directory = join(root, mode);
  await fs.mkdir(directory);
  target = join(directory, "hesperia.d.ts");
  temporary = undefined;
  winner = undefined;
  refused = Object.assign(new Error("injected rename refusal"), {
    code: mode === "unrelated-error" ? "EIO" : "EPERM",
  });
  const pending = writeProjectTypes(directory, new Map(), config);
  if (mode === "ordinary" || (mode === "equal" && windows)) {
    assert.equal(await pending, target);
    assert.match(expected.toString("utf8"), /export const releaseChannel:/u);
  } else if (mode === "cleanup-failed") {
    await assert.rejects(pending, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [refused, cleanupFailure]);
      return true;
    });
  } else {
    await assert.rejects(pending, (error) => error === refused);
  }

  assert.ok(temporary, "the intended rename was never attempted");
  if (mode === "cleanup-failed") {
    assert.deepEqual(await fs.readFile(temporary), expected);
  } else {
    await assert.rejects(fs.lstat(temporary), { code: "ENOENT" });
  }
  if (mode === "absent") {
    await assert.rejects(fs.lstat(target), { code: "ENOENT" });
    continue;
  }
  if (winner) {
    const after = await fs.stat(target, { bigint: true });
    assert.deepEqual([after.dev, after.ino, after.mtimeNs], [winner.dev, winner.ino, winner.mtimeNs]);
  }
  const published = await fs.readFile(target);
  if (mode === "different-public") {
    assert.match(published.toString("utf8"), /export const privateChannel:/u);
    assert.notDeepEqual(published, expected);
  } else if (mode === "authored") {
    assert.equal(published.toString("utf8"), "export interface Authored {}\n");
  } else {
    assert.deepEqual(published, expected);
  }
}
`;

  await runEmittedWriterProbe(root, script, [], "Declaration rename");
}, 30_000);

test("generated declarations never replace an authored root declaration", async () => {
  const root = await project();
  const filename = join(root, "hesperia.d.ts");
  const authored = 'declare const applicationName: "keep me";\n';

  await writeFile(filename, authored);

  await expect(writeProjectTypes(root, new Map())).rejects.toThrow("will not overwrite");

  expect(await readFile(filename, "utf8")).toBe(authored);
});

test("the emitted check command updates route types and rejects stale parameters and route data after a route rename", async () => {
  const root = await project();
  const oldDirectory = join(root, "src/routes/users/[uid]");
  const newDirectory = join(root, "src/routes/users/[userId]");

  await mkdir(oldDirectory, { recursive: true });

  const source =
    'import type { Page } from "hesperia";\nexport default function User(props: Page.Props<{ queryParams: { tab?: string } }>) { const kind: "user" = props.routeData["/users/[uid]"]().kind; const missing: undefined = props.routeData["/users/[uid]"]().missing; return <span>{props.params.uid}:{kind}:{String(missing)}:{props.queryParams().get("tab")}</span>; }';

  await writeFile(join(oldDirectory, "+page.tsx"), source);
  await writeFile(
    join(oldDirectory, "+route.ts"),
    'import { route } from "hesperia/routing"; export default route({ load: async ({ request }) => ({ kind: "user" as const, missing: undefined, path: new URL(request.url).pathname }) });',
  );

  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "Bundler",
        lib: ["ESNext", "DOM"],
        skipLibCheck: true,
        types: [],
      },
      include: ["src", "hesperia.d.ts"],
    }),
  );

  const invoke = async () => {
    const child = Bun.spawn([process.execPath, resolve("packages/tooling/dist/cli.js"), "check"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    return { code, output: stdout + stderr };
  };

  expect(await invoke()).toMatchObject({ code: 0 });

  expect(await readFile(join(root, "hesperia.d.ts"), "utf8")).toContain('"uid": string');

  await rename(oldDirectory, newDirectory);
  await writeFile(
    join(newDirectory, "+page.tsx"),
    source.replaceAll("/users/[uid]", "/users/[userId]"),
  );

  const staleParameter = await invoke();

  expect(staleParameter.code).toBe(1);
  expect(staleParameter.output).toContain("TS2339: Property 'uid' does not exist");

  await writeFile(join(newDirectory, "+page.tsx"), source.replace("params.uid", "params.userId"));

  const failed = await invoke();

  expect(failed.code).toBe(1);

  expect(failed.output).toContain("TS2551: Property '/users/[uid]' does not exist");

  expect(failed.output).toContain("Did you mean '/users/[userId]'?");

  expect(await readFile(join(root, "hesperia.d.ts"), "utf8")).toContain('"userId": string');

  await writeFile(
    join(newDirectory, "+page.tsx"),
    source.replace("params.uid", "params.userId").replaceAll("/users/[uid]", "/users/[userId]"),
  );

  expect(await invoke()).toMatchObject({ code: 0 });
}, 30_000);
