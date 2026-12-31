// Standalone admission control for overlapping two real builds of the same Golden root.
// Run with Bun in a built checkout. A missing witness must not qualify an overlap.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, readdirSync, watch } from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generatePageDeclarations } from "@hesperia/compiler/tooling";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { writeBuild } from "@hesperia/tooling/project-service";
import { openDevelopmentListener } from "../../golden/development-listener-owner";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "../tooling/fixture-dependencies.ts";

const workspace = resolve(import.meta.dir, "../..");
const fixture = "golden/fixtures/optional-styling";
const stylingPackages = [
  "@hesperia/postcss",
  "@hesperia/stylex",
  "@hesperia/tailwind",
  "@stylexjs/stylex",
  "postcss",
  "tailwindcss",
];
const pinned: Record<string, string> = {
  "app.tsx": "dda45b4b1e50c16a557dc2567e93c363bdb58c8a",
  "hesperia.config.ts": "8ab4de72ab2bd8100eb92dbbca440326dd18a122",
  "src/routes/+page.tsx": "e8a5767fa4ce4d2aae705b754f4e6fdb9eb69859",
  "src/routes/+route.ts": "d0e857bb58ab60ecb5944ba6c63cbab080e86c5d",
  "src/styles.css": "b178286326d40c90c69e243316442f40afd31f14",
};
const inputs = Object.keys(pinned);
const declaration = "hesperia.d.ts";
const temporary = /^hesperia\.d\.ts\.[0-9a-f-]{36}\.tmp$/u;

async function snapshotTree(root: string) {
  const names = await readdir(root, { recursive: true });

  return names
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name !== "src" && name !== "src/routes")
    .sort();
}

async function verifyInputs(root: string) {
  for (const name of inputs) {
    const bytes = await readFile(join(root, name));
    const oid = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");

    assert.equal(oid, pinned[name], "Fixture capture differs: " + name);
  }
}

async function prepareWorkerFixture(tooling: string, root: string, gate: string) {
  const installed = join(workspace, "packages/tooling");
  const copy = dirname(tooling);

  await mkdir(copy, { recursive: true });
  await mkdir(gate);
  await copyFile(join(installed, "package.json"), join(copy, "package.json"));
  await cp(join(installed, "dist"), tooling, { recursive: true, force: false, errorOnExist: true });

  // Both profiles use the shipped writer. Only the private copies pause, after the handle
  // has closed successfully and immediately before the original rename and cleanup.
  for (const profile of ["development", "production"]) {
    const relative = profile === "development" ? "development/page-types.js" : "page-types.js";
    const file = join(tooling, relative);
    const emitted = await readFile(join(installed, "dist", relative), "utf8");
    const publish = "await rename(temporary, filename);";

    assert.equal(await realpath(file), file);
    assert.equal(await readFile(file, "utf8"), emitted);

    const at = emitted.indexOf(publish);
    const close = emitted.indexOf("await handle.close();");
    const write = emitted.indexOf("await handle.writeFile(source);");

    assert.ok(write >= 0 && write < close && close < at && at === emitted.lastIndexOf(publish));
    assert.match(emitted.slice(close, at), /if \(failures\.length === 0\) \{\s+try \{\s*$/u);

    const pause = `if (filename === ${JSON.stringify(join(root, declaration))}) {
                const { mkdir } = await import("node:fs/promises");
                const { existsSync } = await import("node:fs");
                const { basename, join } = await import("node:path");
                const gate = ${JSON.stringify(gate)};
                const deadline = performance.now() + 60_000;
                await mkdir(join(gate, "${profile}." + process.pid + "." + basename(temporary)));
                while (!existsSync(join(gate, "release"))) {
                    if (existsSync(join(gate, "abort")) || performance.now() >= deadline)
                        throw new Error("Cold publication rendezvous interrupted");
                    await Bun.sleep(10);
                }
            }
            `;

    const patched = emitted.slice(0, at) + pause + emitted.slice(at);

    assert.equal(patched.replace(pause, ""), emitted);
    await writeFile(file, patched);
    assert.equal(await readFile(file, "utf8"), patched);
  }

  await symlink(join(installed, "node_modules"), join(copy, "node_modules"), "junction");
}

// This script owns the process. Forward every argument, including the original IPC
// callbacks, and return the original subprocess. Never use a worker preload.
function countWorkers(root: string, record: (event: string) => void) {
  const original = Bun.spawn;
  const exits: Promise<number>[] = [];
  const unclassified: number[] = [];
  const observations: unknown[] = [];

  function observe(event: string) {
    try {
      record(event);
    } catch (cause) {
      observations.push(cause);
    }
  }

  const observer = new Proxy(original, {
    apply(target, receiver, args) {
      const child: Bun.Subprocess = Reflect.apply(target, receiver, args);
      const [command, options] = args;

      if (
        Array.isArray(command) &&
        command[0] === process.execPath &&
        basename(command.at(-1) ?? "") === "project-worker.js" &&
        options?.cwd === root
      ) {
        const mode = options.ipc ? "session" : "ordinary";

        observe("start:" + mode + ":" + child.pid);
        exits.push(
          child.exited.then((code: number) => {
            observe("exit:" + mode + ":" + child.pid + ":" + code);
            return code;
          }),
        );
      } else {
        unclassified.push(child.pid);
        observe("unclassified:" + child.pid);
        exits.push(child.exited);
      }

      return child;
    },
  });

  Bun.spawn = observer;

  return async () => {
    const outcomes: PromiseSettledResult<number>[] = [];

    do {
      outcomes.push(...(await Promise.allSettled(exits.slice(outcomes.length))));
    } while (outcomes.length < exits.length);

    const continuous = Bun.spawn === observer;

    Bun.spawn = original;
    assert.ok(continuous, "Lost process observation");
    assert.deepEqual(unclassified, [], "Inconclusive: unclassified worker launches");
    if (observations.length) throw new AggregateError(observations, "Incomplete worker journal");

    for (const result of outcomes) {
      if (result.status === "rejected") throw result.reason;
      assert.equal(result.value, 0);
    }
  };
}

async function development(root: string) {
  const golden = dirname(dirname(root));
  const retire = countWorkers(root, (event) => {
    appendFileSync(join(golden, "worker-events"), event + "\n");
  });

  try {
    await import(pathToFileURL(join(golden, "optional-styling-development.ts")).href);
  } finally {
    await retire();
  }
}

async function control() {
  // Keep the application inventory separate from the copied Golden workspace links.
  const scratch = await mkdtemp(join(await realpath(import.meta.dir), ".golden-publication-"));
  const golden = join(scratch, "golden");
  const goldenModules = join(golden, "node_modules");
  const installed = join(workspace, "golden/node_modules");
  const root = join(scratch, fixture);
  const tooling = join(scratch, "packages/tooling/dist");
  const source = join(workspace, fixture);
  const mountURL = "/optional-styling/production";
  const baseURL = "/optional-styling/production/_hesperia/";
  const rows: string[] = [];
  const observed: string[] = [];
  const staged = new Set<string>();
  const errors: string[] = [];
  const started = Promise.withResolvers<void>();
  const journal = join(golden, "worker-events");
  const gate = join(scratch, "writers");
  const developmentStarts: string[] = [];
  const productionStarts: string[] = [];
  let stop: (() => void) | undefined;
  let close: (() => Promise<void>) | undefined;
  let productionClose: (() => Promise<void>) | undefined;
  let watcher: ReturnType<typeof watch> | undefined;
  let launches: ReturnType<typeof watch> | undefined;
  let ownerJoined = false;
  let admitted = false;
  let observerReady = false;
  let published = false;
  let expectedBody = "";
  let missedName = false;
  let cancelled = false;
  let overlap: string[] | undefined;
  const failures: unknown[] = [];
  const cleanup: unknown[] = [];

  function interrupt() {
    try {
      stop?.();
    } catch (cause) {
      cleanup.push(cause);
    }
  }

  let retireProduction: ReturnType<typeof countWorkers> | undefined;

  try {
    await verifyInputs(source);

    for (const name of inputs) {
      const output = join(root, name);

      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, await readFile(join(source, name)), { flag: "wx" });
    }

    assert.equal(await realpath(root), root);
    await verifyInputs(root);
    assert.deepEqual(await snapshotTree(root), [...inputs].sort());

    const modules = await Promise.all(
      inputs
        .filter((name) => name === "app.tsx" || name.startsWith("src/routes/"))
        .map(async (name) => ({
          filename: join(root, name),
          source: await readFile(join(root, name), "utf8"),
        })),
    );
    const expected = generatePageDeclarations(modules, { root });

    if (expected.routeError) throw expected.routeError;

    assert.equal(expected.declaration.filename, join(root, declaration));
    expectedBody = expected.declaration.source;
    await writeFile(journal, "", { flag: "wx" });
    await prepareWorkerFixture(tooling, root, gate);
    const { prepareBuild }: typeof import("@hesperia/tooling/project-service") = await import(
      pathToFileURL(join(tooling, "project-service.js")).href
    );

    await linkFrameworkPackages(golden, { hosting: true });

    for (const name of stylingPackages) {
      const link = join(goldenModules, name);

      await mkdir(dirname(link), { recursive: true });
      await symlink(await realpath(join(installed, name)), link, "junction");
    }

    for (const name of [
      "hesperia",
      "aeolia",
      "@hesperia/compiler",
      "@hesperia/tooling",
      "@hesperia/hosting",
      ...stylingPackages,
    ]) {
      const target = await realpath(join(installed, name));

      assert.equal(await realpath(join(goldenModules, name)), target, name);
    }

    const entry = "golden/optional-styling-development.ts";
    const wrapper = await readFile(join(workspace, entry));

    assert.equal(
      createHash("sha1")
        .update("blob " + wrapper.length + "\0")
        .update(wrapper)
        .digest("hex"),
      "96cfa0d1f3035dccbde5133d5f6e1d24f6827a28",
    );
    await writeFile(join(scratch, entry), wrapper, { flag: "wx" });
    const publication = join(scratch, "publish");

    await mkdir(publication);
    launches = watch(journal, () => {
      try {
        const event = readFileSync(journal, "utf8");

        if (event.startsWith("start:session:")) started.resolve();
        else if (event.length) started.reject(new Error("Unclassified first launch"));
      } catch (cause) {
        started.reject(cause);
      }
    });
    launches.on("error", (cause) => started.reject(cause));

    watcher = watch(root, (kind, filename) => {
      if (!filename) {
        missedName = true;
        return;
      }

      if (temporary.test(filename)) staged.add(filename);

      if (filename === declaration) {
        try {
          observed.push(readFileSync(join(root, declaration), "utf8"));
        } catch (cause) {
          errors.push(String(cause));
        }
      }

      rows.push("fs:" + kind + ":" + filename);
    });
    watcher.on("error", (cause) => errors.push(String(cause)));

    const origin = openDevelopmentListener({
      spawnChild() {
        return spawn(
          process.execPath,
          ["--conditions=development", import.meta.path, "development", root],
          {
            cwd: workspace,
            env: {
              ...process.env,
              HESPERIA_GOLDEN_OWNER_PIPE: "1",
              HESPERIA_GOLDEN_STARTUP_TRACE: "1",
            },
            stdio: ["pipe", "pipe", "inherit"],
          },
        );
      },
      startupInterrupted: new Error("Cold startup interrupted"),
      traceStartup(phase, event) {
        rows.push(phase + ":" + event);
      },
      register(request, resource) {
        stop = request;
        close = () => resource.close();
      },
      onReportedFailure() {
        errors.push("Development failed after readiness");
      },
      onJoined() {
        ownerJoined = true;
      },
    });

    // Bun also routes the owner's node:child_process spawn through Bun.spawn.
    // The child observes its own workers. Arm production before its first build can start.
    retireProduction = countWorkers(root, (event) => {
      if (event.startsWith("start:") && (admitted || staged.size)) errors.push("late start");

      rows.push("prod:" + event);

      if (event.startsWith("start:")) productionStarts.push(event);
    });

    const ready = origin.then((url) => {
      admitted = true;
      observerReady = readFileSync(journal, "utf8").includes("start:ordinary:");
      assert.ok(observerReady, "Inconclusive: missing fallback observation before readiness");
      rows.push("dev:ready");
      return url;
    });
    const production = (async () => {
      await Promise.race([
        started.promise,
        ready.then(() => {
          throw new Error("Missing development worker witness");
        }),
      ]);

      assert.equal(admitted, false);
      assert.equal(await Bun.file(join(root, declaration)).exists(), false);

      rows.push("prod:cold");
      const build = await prepareBuild(root);
      const output = await writeBuild(publication, build, {
        mountURL,
        generatedAssets: { baseURL },
      });
      const captured = await readTargetedBuild(output);

      assert.ok("deployment" in captured && captured.version === 4);
      assert.equal(captured.control.kind, "browser");
      assert.equal(captured.deployment.mountPathname, mountURL);
      assert.equal(captured.deployment.generatedAssets.root.kind, "path");
      assert.equal(captured.deployment.generatedAssets.root.pathname, baseURL);

      const resource = await createTargetedHost(captured);

      productionClose = () => resource.close();
      assert.equal(resource.kind, "browser");
      await rm(publication, { recursive: true, force: true });

      const request = new Request("http://127.0.0.1" + mountURL, {
        headers: { accept: "text/html" },
      });
      const response = resource.host.handle(request);

      assert.ok(response);
      const html = await response.text();

      assert.equal(response.status, 200);
      assert.ok(html.includes(baseURL), "Unexpected production asset root");
      published = true;
      rows.push("prod:ready");
    })();

    const rendezvous = (async () => {
      const deadline = performance.now() + 60_000;

      while (!cancelled) {
        const markers = readdirSync(gate);

        if (markers.length >= 2) {
          assert.equal(markers.length, 2);
          const development = readFileSync(journal, "utf8");
          const initial = /^start:session:(\d+)\n$/u.exec(development);
          const producer = /^start:session:(\d+)$/u.exec(productionStarts[0] ?? "");

          assert.ok(initial && producer);
          assert.notEqual(initial[1], producer[1]);
          assert.equal(productionStarts.length, 1);
          assert.ok(!admitted && !rows.some((row) => row.startsWith("prod:exit:")));

          const pair = ["development." + initial[1] + ".", "production." + producer[1] + "."].map(
            (owner) => {
              const marker = markers.find((name) => name.startsWith(owner));

              assert.ok(marker, "Unattributed declaration stage");
              const name = marker.slice(owner.length);

              assert.match(name, temporary);
              assert.deepEqual(readFileSync(join(root, name)), Buffer.from(expectedBody));
              return name;
            },
          );

          assert.notEqual(pair[0], pair[1]);
          const files = readdirSync(root).filter((name) => temporary.test(name));

          assert.deepEqual(files.sort(), [...pair].sort());
          assert.ok(pair.every((name) => existsSync(join(root, name))));
          assert.ok(!existsSync(join(root, declaration)));
          assert.equal(readFileSync(journal, "utf8"), development);
          assert.ok(!rows.some((row) => row.startsWith("prod:exit:")));
          overlap = pair;
          rows.push(...markers.map((name) => "writer:" + name));
          rows.push("cold:both-staged");
          await mkdir(join(gate, "release"));
          return;
        }

        assert.ok(performance.now() < deadline, "Inconclusive: missing cold writer");
        await Bun.sleep(10);
      }
    })();

    try {
      const [url] = await Promise.all([ready, production, rendezvous]);

      assert.equal(url.pathname, "/");
      const response = await fetch(url, { headers: { accept: "text/html" } });
      const document = await response.text();
      const generated = await readFile(join(root, declaration), "utf8");

      assert.equal(response.status, 200);
      assert.equal(response.url, url.href);
      assert.ok(document.includes('name="hesperia-development-publication"'));
      assert.ok(document.includes('name="hesperia-development-events"'));
      assert.match(
        document,
        /name="hesperia-development-events" content="[^"]*\/events(?:\?[^"]*)?"/u,
      );
      assert.equal(generated, expected.declaration.source);
      assert.ok(observed.length, "Inconclusive: no publication was sampled");
      assert.ok(
        observed.every((body) => body === generated),
        "Declaration captures disagreed",
      );
      await verifyInputs(root);
      await verifyInputs(source);
      assert.equal(await readFile(join(root, declaration), "utf8"), generated);
    } finally {
      cancelled = true;
      if (!overlap) await mkdir(join(gate, "abort")).catch((cause: unknown) => cleanup.push(cause));

      interrupt();
      const results = await Promise.allSettled([ready, production, rendezvous]);

      for (const result of results)
        if (result.status === "rejected" && !failures.includes(result.reason))
          failures.push(result.reason);
    }
  } catch (cause) {
    if (!failures.includes(cause)) failures.unshift(cause);
  } finally {
    interrupt();

    const retirements = await Promise.allSettled([
      ...(close ? [Promise.resolve().then(close)] : []),
      ...(productionClose ? [Promise.resolve().then(productionClose)] : []),
    ]);

    if (retireProduction) await retireProduction().catch((cause: unknown) => cleanup.push(cause));

    launches?.close();
    watcher?.close();

    for (const outcome of retirements)
      if (outcome.status === "rejected") cleanup.push(outcome.reason);

    try {
      if (ownerJoined) {
        const workerEvents = (await readFile(journal, "utf8")).trim().split("\n");

        for (const event of workerEvents) {
          if (event.startsWith("start:")) developmentStarts.push(event);
          if (event.startsWith("exit:")) assert.ok(event.endsWith(":0"), event);
        }

        rows.push(...workerEvents.map((event) => "dev:" + event));
      }

      await verifyInputs(source);
      await verifyInputs(root);
      assert.equal(await readFile(join(root, declaration), "utf8"), expectedBody);

      if (overlap) {
        const markers = readdirSync(gate).filter((name) => name !== "release");

        assert.equal(markers.length, 2);
        assert.deepEqual(
          markers.map((name) => "writer:" + name).sort(),
          rows.filter((row) => row.startsWith("writer:")).sort(),
        );
      }

      const inventory = await readdir(root);

      assert.deepEqual(
        inventory.filter((file) => temporary.test(file)),
        [],
      );
      assert.deepEqual(await snapshotTree(root), [...inputs, declaration].sort());

      if (ownerJoined && cleanup.length === 0) {
        for (const name of stylingPackages) await unlink(join(goldenModules, name));

        await unlinkFrameworkPackages(golden);
        await unlink(join(dirname(tooling), "node_modules"));
        await rm(scratch, { recursive: true, force: true });
      }
    } catch (cause) {
      cleanup.push(cause);
    }

    console.log(
      JSON.stringify({
        root,
        rows,
        errors,
        ownerJoined,
        admitted,
        published,
        observerReady,
        overlap,
        stages: staged.size,
        observed: observed.length,
      }),
    );
  }

  if (failures.length || cleanup.length)
    throw new AggregateError([...failures, ...cleanup], "Startup or retirement failed");

  // A rebuild can render identical bytes and leave the publication ID alone.
  // Count the entire child lifetime through close, including post-admission work.
  assert.ok(ownerJoined && admitted && published);
  assert.deepEqual(errors, []);
  assert.ok(observed.length > 0, "Inconclusive: no declaration body observed");

  assert.deepEqual(
    developmentStarts.map((row) => row.split(":")[1]),
    ["session", "ordinary"],
  );
  assert.deepEqual(
    productionStarts.map((row) => row.split(":")[1]),
    ["session"],
  );

  for (const role of ["dev", "prod"]) {
    const starts = rows.filter((row) => row.startsWith(role + ":start:"));
    const exits = rows.filter((row) => row.startsWith(role + ":exit:"));

    assert.deepEqual(
      exits.sort(),
      starts.map((event) => event.replace(":start:", ":exit:") + ":0").sort(),
    );
  }

  assert.ok(rows.includes("development-closed-marker:complete"));
  assert.ok(rows.includes("development-exit:complete"));
  assert.ok(rows.includes("development-pipes-close:complete"));
  assert.equal(missedName, false);
  assert.ok(rows.includes("fs:rename:" + declaration), "Missing declaration replacement event");
  assert.ok(overlap, "Inconclusive: no simultaneous complete cold stages");
  assert.deepEqual([...staged].sort(), overlap.sort(), "Inconclusive: incomplete stage history");
  assert.ok(
    observed.every((body) => body === expectedBody),
    "Late declaration capture disagreed",
  );
}

if (import.meta.main) {
  if (process.argv[2] === "development") await development(process.argv[3]!);
  else await control();
}
