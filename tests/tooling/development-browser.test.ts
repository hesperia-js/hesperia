import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareBuildLocal } from "../../packages/tooling/src/project.ts";
import { devProject, type ProjectServer } from "../../packages/tooling/src/server.ts";
import {
  startEmittedServer,
  stopEmittedServer,
  waitForEmittedServerURL,
  waitWithin,
} from "./emitted-server.ts";

const applicationFixture = join(import.meta.dir, "fixtures/applications/development-browser");
const browserDriver = join(import.meta.dir, "fixtures/drivers/development-browser.mjs");
const compatibleDriver = join(
  import.meta.dir,
  "fixtures/drivers/development-compatible-browser.mjs",
);

test(
  "development browsers forward authored unsafe warnings and reload fresh state after an edit",
  () => exerciseDevelopmentBrowsers("connected"),
  90_000,
);

test(
  "development browsers recover edits published while their EventSource request is held",
  () => exerciseDevelopmentBrowsers("held"),
  90_000,
);

async function exerciseDevelopmentBrowsers(mode: "connected" | "held") {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "development-browser-"));
  const cleanupRelative = relative(parent, resolve(root));

  if (
    isAbsolute(cleanupRelative) ||
    !cleanupRelative.startsWith("development-browser-") ||
    cleanupRelative.includes("/") ||
    cleanupRelative.includes("\\")
  )
    throw new Error("Invalid development fixture cleanup path");

  const deadline = performance.now() + 75_000;
  const failures: unknown[] = [];
  let child: Bun.ReadableSubprocess | undefined;
  let retiredChild: Promise<PromiseSettledResult<unknown>[]> | undefined;
  const reports: string[] = [];
  let opening: Promise<ProjectServer> | undefined;

  const pageSource = (version: string) => `import * as client from "hesperia/client";
export default function Page() {
  const count = client.state(0);
  const input = client.unsafeBind<HTMLInputElement>();
  return <main><span id="version">${version}</span><input bind={input} /><button id="count" on:click={() => count.update(value => value + 1)}>{count()}</button></main>;
}`;

  try {
    const route = join(root, "src/routes/nested/+page.tsx");

    await mkdir(resolve(route, ".."), { recursive: true });

    await copyFile(join(applicationFixture, "app.tsx"), join(root, "app.tsx"));

    await writeFile(route, pageSource("first"));

    await copyFile(
      join(applicationFixture, "src/routes/+loading.tsx"),
      join(root, "src/routes/+loading.tsx"),
    );

    opening = devProject(
      root,
      { port: 0, report: (message) => reports.push(message) },
      mode === "held"
        ? (project, signal) => prepareBuildLocal(project, true, undefined, signal)
        : undefined,
    );

    const server = await waitWithin(
      opening,
      Math.max(1, deadline - performance.now()),
      "Development server did not start",
    );

    child = Bun.spawn(
      [
        "node",
        browserDriver,
        pathToFileURL(resolve(import.meta.dir, "../../node_modules/playwright/index.mjs")).href,
        new URL("/nested", server.url).href,
        route,
        pageSource("second"),
        mode,
      ],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    const tasks = [
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ] as const;

    retiredChild = Promise.allSettled(tasks);
    const [status, output, errors] = await waitWithin(
      Promise.all(tasks),
      Math.max(1, deadline - performance.now()),
      "Development browser " + mode + " flow did not finish",
    );

    if (status !== 0)
      throw new Error(
        `Development browser flow failed\n${output}\n${errors}\nServer reports: ${JSON.stringify(reports)}`,
      );

    const expected =
      mode === "held"
        ? "held development subscription recovered"
        : "development warning and reload verified";

    expect(output.trim().split(/\r?\n/u)).toStrictEqual(
      ["chromium", "firefox", "webkit"].map((name) => name + " " + expected),
    );

    expect(
      reports.filter((message) => message.includes("unsafeBind")).length,
    ).toBeGreaterThanOrEqual(3);

    const diagnostics = reports.filter((message) => !message.includes("unsafeBind"));

    if (mode === "held") {
      const routeDiagnostic =
        "Route module src/routes/nested/+page.tsx must default-export a component";

      expect(diagnostics.some((message) => message.endsWith(routeDiagnostic))).toBe(true);
      expect(diagnostics.filter((message) => !message.endsWith(routeDiagnostic))).toStrictEqual([]);
    } else expect(diagnostics).toStrictEqual([]);
  } catch (error) {
    failures.push(error);
  } finally {
    let retired = true;

    try {
      if (child && child.exitCode === null) child.kill();

      if (retiredChild) {
        const results = await waitWithin(
          retiredChild,
          4000,
          "Browser process and output did not retire",
        );

        for (const result of results) {
          if (result.status === "rejected") {
            retired = false;
            if (!failures.includes(result.reason)) failures.push(result.reason);
          }
        }
      } else if (child) await waitWithin(child.exited, 4000, "Browser process did not retire");
    } catch (error) {
      retired = false;
      failures.push(error);
    }

    try {
      if (opening) {
        // Keep the close attached if startup finishes after the driver's deadline.
        const closed = opening.then(
          (started) => started.close(),
          (error: unknown) => {
            if (!failures.includes(error)) throw error;
          },
        );

        await waitWithin(closed, 4000, "Development server did not close");
      }
    } catch (error) {
      retired = false;
      failures.push(error);
    }

    if (retired) {
      try {
        await rm(root, { recursive: true, force: true });
      } catch (error) {
        failures.push(error);
      }
    }
  }

  if (failures.length)
    throw new AggregateError(failures, "Development browser " + mode + " flow failed at " + root);
}

test("development navigation retains the ready shell while incoming route CSS waits or fails", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "development-route-css-"));
  const cleanupRelative = relative(parent, resolve(root));

  if (
    isAbsolute(cleanupRelative) ||
    !cleanupRelative.startsWith("development-route-css-") ||
    cleanupRelative.includes("/") ||
    cleanupRelative.includes("\\")
  )
    throw new Error("Invalid route CSS fixture cleanup path");

  let server: ProjectServer | undefined;
  let child: Bun.ReadableSubprocess | undefined;
  const reports: string[] = [];

  try {
    await writeFile(
      join(root, "app.tsx"),
      `import type { Component, Rendered } from "hesperia";
import * as client from "hesperia/client";
import { navigation } from "hesperia/navigation";
import "./app.css";

function record(value: string) {
  const target = globalThis as unknown as { cssShell?: string[] };
  (target.cssShell ??= []).push(value);
}

function initialize() { record("initialize"); return 0; }

export default function App(props: Component.Props<{ children: Rendered }>) {
  const count = client.state(initialize());
  const outcome = client.state("idle");
  client.effect(() => { record("connect"); return () => record("cleanup"); });
  const go = (destination: string) => {
    outcome.set("pending");
    const result = navigation.navigate(destination);
    void Promise.allSettled([result.committed, result.finished]).then(results => {
      const values = results.map(result => result.status === "fulfilled"
        ? { status: result.status }
        : { status: result.status, kind: (result.reason as { kind?: unknown })?.kind, message: String(result.reason) });
      const target = globalThis as unknown as { cssOutcomes?: unknown[] };
      (target.cssOutcomes ??= []).push({ destination, values });
      outcome.set(values.map(value => value.status).join(":"));
    });
  };
  return <html><head><title>Route CSS navigation</title></head><body>
    <aside><button id="layout-count" on:click={() => count.update(value => value + 1)}>{count()}</button>
    <button id="navigate-delayed" on:click={() => go("/delayed")}>Delayed</button>
    <button id="navigate-broken" on:click={() => go("/broken")}>Broken</button>
    <button id="navigate-recovered" on:click={() => go("/recovered")}>Recovered</button>
    <output id="navigation-outcome">{outcome()}</output></aside>{props.children()}
  </body></html>;
}`,
    );

    await writeFile(join(root, "app.css"), "#layout-count { border: 5px solid rgb(1, 2, 3); }");

    for (const [name, color] of [
      ["nested", "rgb(210, 30, 40)"],
      ["delayed", "rgb(20, 40, 210)"],
      ["broken", "rgb(120, 40, 160)"],
      ["recovered", "rgb(20, 150, 40)"],
    ] as const) {
      const directory = join(root, "src/routes", name);

      await mkdir(directory, { recursive: true });

      await writeFile(join(directory, "route.css"), `#${name}-route { color: ${color}; }`);

      await writeFile(
        join(directory, "+page.tsx"),
        `import * as client from "hesperia/client";
import "./route.css";
export default function Page() {
  const count = client.state(0);
  const target = globalThis as unknown as { cssRouteEffects?: string[] };
  client.effect(() => {
    (target.cssRouteEffects ??= []).push("${name}:connect");
    return () => { (target.cssRouteEffects ??= []).push("${name}:cleanup"); };
  });
  return <main id="${name}-route"><span>${name}</span><button id="${name}-count" on:click={() => count.update(value => value + 1)}>{count()}</button></main>;
}`,
      );
    }

    server = await devProject(root, { port: 0, report: (message) => reports.push(message) });
    child = Bun.spawn(
      [
        "node",
        browserDriver,
        pathToFileURL(resolve(import.meta.dir, "../../node_modules/playwright/index.mjs")).href,
        new URL("/nested", server.url).href,
        "",
        "",
        "route-css",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );

    const [status, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (status !== 0)
      throw new Error(
        `Route CSS navigation failed\n${output}\n${errors}\nServer reports: ${JSON.stringify(reports)}`,
      );

    expect(output.trim().split(/\r?\n/u)).toStrictEqual([
      "chromium route CSS wait, failure and recovery verified",
      "firefox route CSS wait, failure and recovery verified",
      "webkit route CSS wait, failure and recovery verified",
    ]);
  } finally {
    try {
      if (child && child.exitCode === null) {
        child.kill();

        await child.exited;
      }
    } finally {
      try {
        await server?.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
}, 180_000);

test("development browsers retain V6 results across import failure, revocation, and later callback updates", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "development-compatible-"));
  const cleanupRelative = relative(parent, resolve(root));

  if (
    isAbsolute(cleanupRelative) ||
    !cleanupRelative.startsWith("development-compatible-") ||
    cleanupRelative.includes("/") ||
    cleanupRelative.includes("\\")
  )
    throw new Error("Invalid compatible development fixture cleanup path");

  let server: ReturnType<typeof startEmittedServer> | undefined;
  let bodyFailed = false;
  let bodyFailure: unknown;
  const cleanupFailures: unknown[] = [];
  let serverRetired = false;
  let child: Bun.ReadableSubprocess | undefined;
  const editedInitializerMark = "hesperia-v6-edited-count-initializer";
  const pageSource = (increment: number, initialCount?: number, queryType = "{}") => {
    const initializer =
      initialCount === undefined
        ? "0"
        : `(performance.mark(${JSON.stringify(editedInitializerMark)}), ${initialCount})`;

    return `import type { Page as PageTypes } from "hesperia";
import * as client from "hesperia/client";
type BoundClient = import("hesperia/client").Client;
function invokeUnknownHandler(event: Event) {
  const detail = (event as CustomEvent<{ client: BoundClient; target: HTMLButtonElement; shiftKey: boolean }>).detail;
  if (detail.shiftKey) detail.target.parentElement?.querySelector<HTMLButtonElement>("#count")?.click();
  detail.client.effect(() => {
    detail.target.dataset.invoked = "true";
    detail.target.dataset.invocationCount = String(Number(detail.target.dataset.invocationCount ?? "0") + 1);
  });
}
export default function Page(_props: PageTypes.Props<{ queryParams: ${queryType}; label?: string }>) {
  const count = client.state(${initializer});
  function retainedIncrement(event: Event) {
    [0].join();
    function localSentinel() {}
    count.update(value => value + ${increment + 4});
    const target = (event.currentTarget as HTMLButtonElement).parentElement?.querySelector<HTMLButtonElement>("#unknown");
    if (target) target.dispatchEvent(new CustomEvent("click", { detail: { client, target, shiftKey: (event as MouseEvent).shiftKey === true } }));
  }
  const retainedHandler = retainedIncrement;
  const retainedUnknownHandler = invokeUnknownHandler;
  const effects = client.state("");
  client.effect(() => {
    effects.update(value => value + "setup:${increment},");
    return () => effects.update(value => value + "cleanup:${increment},");
  });
  return <main id="compatible-page">
    <button id="count" on:click={() => count.update(value => value + ${increment})}>{count()}</button>
    <button id="retained" on:click={retainedHandler}>Retained</button>
    <button id="unknown" on:click={retainedUnknownHandler}>Unknown</button>
    <output id="effect-log">{effects()}</output>
  </main>;
}`;
  };

  try {
    const route = join(root, "src/routes/nested/+page.tsx");

    await mkdir(resolve(route, ".."), { recursive: true });

    await copyFile(join(applicationFixture, "app.tsx"), join(root, "app.tsx"));

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        allowUnsafeEmbed: false,
        channels: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      }),
    );

    await writeFile(route, pageSource(1));

    await copyFile(
      join(applicationFixture, "src/routes/+loading.tsx"),
      join(root, "src/routes/+loading.tsx"),
    );

    server = startEmittedServer(root, "dev", ["--conditions=development"]);
    const serverURL = await waitForEmittedServerURL(server, "dev");

    child = Bun.spawn(
      [
        "node",
        compatibleDriver,
        pathToFileURL(resolve(import.meta.dir, "../../node_modules/playwright/index.mjs")).href,
        new URL("/nested", serverURL).href,
        route,
        pageSource(2),
        pageSource(3, 100),
        resolve(import.meta.dir, "../../packages/hesperia"),
        pageSource(4),
        pageSource(5),
        pageSource(6),
        pageSource(7),
        pageSource(5, undefined, "{ filter?: string }"),
        editedInitializerMark,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [status, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (status !== 0)
      throw new Error(
        `Compatible development browser flow failed\n${output}\n${errors}\nServer stdout: ${server.stdout}\nServer stderr: ${server.stderr}`,
      );

    expect(output.trim().split(/\r?\n/u)).toStrictEqual([
      "chromium V6 failed import, resync, later install, and nested Client dispatch verified",
      "firefox V6 failed import, resync, later install, and nested Client dispatch verified",
      "webkit V6 failed import, resync, later install, and nested Client dispatch verified",
      "chromium nested Owner source suppression phases verified",
      "chromium V6 before-commit revoke and after-commit queued fence acknowledgements verified",
    ]);
  } catch (error) {
    bodyFailed = true;
    bodyFailure = error;
  } finally {
    try {
      if (child && child.exitCode === null) {
        child.kill();
        await child.exited;
      }
    } catch (error) {
      cleanupFailures.push(error);
    }

    if (server) {
      try {
        const shutdown = await stopEmittedServer(server.child);

        if (shutdown.signalRequestError)
          cleanupFailures.push(
            new Error(`Could not request CLI shutdown: ${shutdown.signalRequestError}`),
          );

        if (shutdown.forcedCleanup)
          cleanupFailures.push(new Error("CLI required forced termination"));

        if (!shutdown.signalRequested)
          cleanupFailures.push(new Error("CLI exited before shutdown"));

        if (shutdown.exitCode !== 0)
          cleanupFailures.push(new Error(`CLI exited with code ${shutdown.exitCode}`));

        if (shutdown.exitCode !== null) {
          await waitWithin(
            Promise.all([server.stdoutTask, server.stderrTask]),
            10_000,
            "CLI output capture did not settle after shutdown",
          );
          if (server.stdoutError) cleanupFailures.push(server.stdoutError);
          if (server.stderrError) cleanupFailures.push(server.stderrError);
          serverRetired = true;
        } else {
          server.child.unref();
        }
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (!server || serverRetired) {
      try {
        await rm(root, { recursive: true, force: true });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  if (bodyFailed || cleanupFailures.length)
    throw new AggregateError(
      [...(bodyFailed ? [bodyFailure] : []), ...cleanupFailures],
      `Compatible development browser flow failed\nServer stdout: ${server?.stdout ?? ""}\nServer stderr: ${server?.stderr ?? ""}`,
    );
}, 180_000);
