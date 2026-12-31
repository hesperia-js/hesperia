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

  const script = [
    'import assert from "node:assert/strict";',
    'import crypto from "node:crypto";',
    'import { syncBuiltinESMExports } from "node:module";',
    'import { pathToFileURL } from "node:url";',
    "const [modulePath, root, uuid, path] = process.argv.slice(1);",
    "crypto.randomUUID = () => uuid;",
    "syncBuiltinESMExports();",
    'const builtin = await import("node:crypto");',
    "assert.equal(builtin.randomUUID(), uuid);",
    "const { writeProjectTypes } = await import(pathToFileURL(modulePath).href);",
    'await assert.rejects(writeProjectTypes(root, new Map()), { code: "EEXIST", path });',
  ].join("\n");
  const child = Bun.spawn(
    [
      "node",
      "--input-type=module",
      "--eval",
      script,
      resolve("packages/tooling/dist/page-types.js"),
      root,
      uuid,
      temporary,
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
        timer = setTimeout(
          () => reject(new Error("Declaration collision child timed out")),
          20_000,
        );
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

  if (failures.length > 1)
    throw new AggregateError(failures, "Declaration collision child cleanup failed");

  const [exitResult, stdoutResult, stderrResult] = results;

  if (
    exitResult.status !== "fulfilled" ||
    stdoutResult.status !== "fulfilled" ||
    stderrResult.status !== "fulfilled"
  )
    throw new Error("Declaration collision child did not settle successfully");

  if (exitResult.value !== 0)
    throw new Error(
      "Declaration collision child failed: " +
        exitResult.value +
        "\n" +
        stdoutResult.value +
        stderrResult.value,
    );

  expect(await readFile(temporary, "utf8")).toBe(foreign);
  expect(await readdir(root)).not.toContain("hesperia.d.ts");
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
