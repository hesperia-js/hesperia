import { verifyPreviewInstall } from "../../scripts/ci/aeolia-preview.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { expect, test } from "bun:test";
import { readAeoliaInstallSource, writePackageManifest } from "./package-manifest.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import {
  chromium,
  type ConsoleMessage,
  type Page,
  type Request,
  type Response as BrowserResponse,
} from "playwright";

const packageRoot = resolve(
  process.env.HESPERIA_PACKAGE_TEST_ROOT ?? resolve(import.meta.dir, "../.."),
);

const stylingFixtureRoot = join(import.meta.dir, "fixtures/applications/styling");

function observeRevision(page: Page) {
  const traffic = { streams: 0, streamStatus: 0, sheets: 0, sheetStatus: 0, failedSheets: 0 };
  let latest = "unobserved";
  let samples = 0;

  const response = (result: BrowserResponse) => {
    const type = result.request().resourceType();

    if (type === "eventsource") {
      traffic.streams++;
      traffic.streamStatus = result.status();
    } else if (type === "stylesheet") {
      traffic.sheets++;
      traffic.sheetStatus = result.status();
    }
  };
  const failure = (request: Request) => {
    if (request.resourceType() === "stylesheet") traffic.failedSheets++;
  };
  // Each link reports a digest prefix, sheet presence, disabled bit and effective media.
  // a = all, x = not all, o = other. Never forward arbitrary console text.
  const shape = /^Q10-CSS (?:old|other) (?:(?:[a-f0-9]{12}|unknown):[01]:[01]:[axo] ){0,6}end$/u;
  const sample = (message: ConsoleMessage) => {
    if (samples >= 16 || message.type() !== "debug") return;

    const text = message.text();

    if (text.length <= 180 && shape.test(text)) {
      latest = text;
      samples++;
    }
  };

  page.on("response", response);
  page.on("requestfailed", failure);
  page.on("console", sample);

  return {
    traffic,
    latest: () => ({ state: latest, samples }),
    stop() {
      try {
        page.off("console", sample);
        page.off("requestfailed", failure);
        page.off("response", response);
      } catch {
        // Closing the page also retires its listeners.
      }
    },
  };
}

interface PackedManifest {
  readonly name: string;
  readonly version: string;
  readonly files?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, unknown>>;
}

async function run(cwd: string, ...args: string[]): Promise<string> {
  const process_ = Bun.spawn([process.execPath, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [status, stdout, stderr] = await Promise.all([
    process_.exited,
    new Response(process_.stdout).text(),
    new Response(process_.stderr).text(),
  ]);

  if (status !== 0) throw new Error(`${args.join(" ")} failed (${status})\n${stdout}\n${stderr}`);

  return stdout;
}

async function runTar(operation: string, archive: string, ...args: string[]): Promise<string> {
  const archivePath = resolve(packageRoot, archive);
  const process_ = Bun.spawn(["tar", operation, `./${basename(archivePath)}`, ...args], {
    cwd: dirname(archivePath),
    stdout: "pipe",
    stderr: "pipe",
  });

  const [status, stdout, stderr] = await Promise.all([
    process_.exited,
    new Response(process_.stdout).text(),
    new Response(process_.stderr).text(),
  ]);

  if (status !== 0)
    throw new Error(`tar ${[operation, archive, ...args].join(" ")} failed (${status})\n${stderr}`);

  return stdout;
}

async function readPackedManifest(tarball: string): Promise<PackedManifest> {
  return JSON.parse(await runTar("-xOf", tarball, "package/package.json")) as PackedManifest;
}

async function pack(workspace: string, root: string): Promise<string> {
  const supplied = await suppliedReleaseArchive(root);

  if (supplied) return supplied;

  const before = new Set(await readdir(workspace));

  await run(root, "pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet");

  const [name] = (await readdir(workspace)).filter(
    (item) => item.endsWith(".tgz") && !before.has(item),
  );

  if (!name) throw new Error(`Packing ${root} produced no new tarball`);

  return join(workspace, name).replaceAll("\\", "/");
}

function captureStderr(stream: ReadableStream<Uint8Array>) {
  const limit = 16_384;
  let tail = new Uint8Array(0);
  let truncated = false;
  let finished = false;
  let readFailure: string | undefined;

  const done = (async () => {
    try {
      const reader = stream.getReader();

      try {
        while (true) {
          const chunk = await reader.read();

          if (chunk.done) break;

          const current = chunk.value.subarray(Math.max(0, chunk.value.byteLength - limit));
          const retained = Math.min(tail.byteLength, limit - current.byteLength);
          const next = new Uint8Array(retained + current.byteLength);

          next.set(tail.subarray(tail.byteLength - retained));
          next.set(current, retained);
          truncated ||= retained < tail.byteLength || current.byteLength < chunk.value.byteLength;
          tail = next;
        }
      } finally {
        reader.releaseLock();
      }
    } catch (error) {
      try {
        const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);

        readFailure = detail.slice(0, 1_024);
      } catch {
        readFailure = "Unprintable stderr stream error";
      }
    } finally {
      finished = true;
    }
  })();

  return {
    done,
    snapshot(): string {
      let state = finished ? "complete" : "still draining";

      if (readFailure !== undefined) state = `read failed: ${readFailure}`;

      const prefix = truncated ? "earlier bytes discarded; " : "";

      return `[stderr ${prefix}${state}]\n${new TextDecoder().decode(tail)}`;
    },
  };
}

async function waitForServer(
  process_: ReturnType<typeof Bun.spawn>,
  stderr: ReturnType<typeof captureStderr>,
): Promise<string> {
  const reader = (process_.stdout as ReadableStream<Uint8Array>).getReader();

  const decoder = new TextDecoder();
  let output = "";
  let lineStart = 0;

  try {
    while (true) {
      const chunk = await reader.read();

      if (chunk.done) {
        output += decoder.decode();
        const [status] = await Promise.all([process_.exited, stderr.done]);

        throw new Error(
          `Hesperia server exited before listening (${status})\n${output}\n${stderr.snapshot()}`,
        );
      }

      output += decoder.decode(chunk.value, { stream: true });

      for (
        let lineEnd = output.indexOf("\n", lineStart);
        lineEnd !== -1;
        lineEnd = output.indexOf("\n", lineStart)
      ) {
        const line = output.slice(lineStart, lineEnd).trimEnd();

        lineStart = lineEnd + 1;
        const url = /^Hesperia (?:dev|preview): (http:\/\/\S+)$/u.exec(line)?.[1];

        if (url) return new URL(url).href;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function waitForServerExit(child: ReturnType<typeof Bun.spawn>): Promise<number | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      child.exited,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1_500);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function retireServer(
  child: ReturnType<typeof Bun.spawn>,
  name: string,
  afterFailure: boolean,
  stage: (message: string) => void,
): Promise<void> {
  stage("signal " + name + " server " + child.pid);

  if (child.exitCode === null) child.kill();

  stage("await " + name + " server exit " + child.pid);
  const status = afterFailure ? await waitForServerExit(child) : await child.exited;

  if (status !== undefined) {
    stage(name + " server exited with status " + status);
    return;
  }

  stage("force " + name + " server exit " + child.pid);

  if (child.exitCode === null) child.kill("SIGKILL");

  const forcedStatus = await waitForServerExit(child);

  if (forcedStatus === undefined) throw new Error(name + " server exit was not observed");

  throw new Error(name + " server exceeded its graceful exit bound (status " + forcedStatus + ")");
}

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

test("packed PostCSS, Tailwind, and StyleX work in an installed development and production app", async () => {
  const stage = (name: string) => console.error(`[Q10-STYLING] ${name}`);

  stage("create temporary workspace");
  const tempRoot = resolve(tmpdir());

  const workspace = await mkdtemp(join(tempRoot, "hesperia-styling-installed-"));

  const application = join(workspace, "application with spaces");

  let devServer: ReturnType<typeof Bun.spawn> | undefined;
  let devStderr: ReturnType<typeof captureStderr> | undefined;

  let previewServer: ReturnType<typeof Bun.spawn> | undefined;
  let previewStderr: ReturnType<typeof captureStderr> | undefined;

  let passed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    stage("prepare package archives");
    if (!isInside(tempRoot, workspace)) throw new Error(`Unsafe temp workspace path: ${workspace}`);

    const tarballs = {
      hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia")),
      "@hesperia/compiler": await pack(workspace, resolve(packageRoot, "packages/compiler")),
      "@hesperia/hosting": await pack(workspace, resolve(packageRoot, "packages/hosting")),
      "@hesperia/tooling": await pack(workspace, resolve(packageRoot, "packages/tooling")),
      "@hesperia/language-server": await pack(
        workspace,
        resolve(packageRoot, "packages/language-server"),
      ),
      "@hesperia/postcss": await pack(workspace, resolve(packageRoot, "packages/postcss")),
      "@hesperia/tailwind": await pack(workspace, resolve(packageRoot, "packages/tailwind")),
      "@hesperia/stylex": await pack(workspace, resolve(packageRoot, "packages/stylex")),
    };

    const manifests = {
      postcss: await readPackedManifest(tarballs["@hesperia/postcss"]),
      tailwind: await readPackedManifest(tarballs["@hesperia/tailwind"]),
      stylex: await readPackedManifest(tarballs["@hesperia/stylex"]),
    };

    const tailwindPostcssVersion = manifests.tailwind.dependencies?.["@hesperia/postcss"];

    expect(manifests.postcss.name).toBe("@hesperia/postcss");

    expect(manifests.tailwind.name).toBe("@hesperia/tailwind");

    expect(manifests.stylex.name).toBe("@hesperia/stylex");

    expect(tailwindPostcssVersion).toBe(manifests.postcss.version);

    expect(tailwindPostcssVersion).not.toMatch(/^workspace:/);

    for (const [manifest, tarball] of [
      [manifests.postcss, tarballs["@hesperia/postcss"]],
      [manifests.tailwind, tarballs["@hesperia/tailwind"]],
      [manifests.stylex, tarballs["@hesperia/stylex"]],
    ] as const) {
      expect(manifest.files).toContain("dist");

      const rootExport = manifest.exports?.["."] as
        | { readonly import?: string; readonly types?: string }
        | undefined;

      expect(rootExport?.import).toBe("./dist/index.js");

      expect(rootExport?.types).toBe("./dist/index.d.ts");

      const entries = (await runTar("-tzf", tarball)).split(/\r?\n/u);

      expect(entries).toContain("package/dist/index.js");

      expect(entries).toContain("package/dist/index.d.ts");
    }

    stage("create application");
    await run(
      packageRoot,
      resolve(packageRoot, "packages/create-hesperia/dist/cli.js"),
      application,
      "--no-install",
      "--host",
      "none",
    );

    await writeFile(
      join(application, "installed.css"),
      await readFile(join(stylingFixtureRoot, "installed.css"), "utf8"),
    );

    await writeFile(
      join(application, "src/routes/+page.tsx"),
      await readFile(join(stylingFixtureRoot, "src/routes/+page.tsx"), "utf8"),
    );

    await writeFile(
      join(application, "src/routes/+route.ts"),
      await readFile(join(stylingFixtureRoot, "src/routes/+route.ts"), "utf8"),
    );

    await writeFile(
      join(application, "hesperia.config.ts"),
      await readFile(join(stylingFixtureRoot, "hesperia.config.ts"), "utf8"),
    );

    const manifestPath = join(application, "package.json");

    const applicationManifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      overrides?: Record<string, string>;
    };

    const aeolia = await readAeoliaInstallSource(packageRoot);

    applicationManifest.dependencies = {
      ...applicationManifest.dependencies,
      hesperia: tarballs.hesperia,
      aeolia,
      "@stylexjs/stylex": "0.19.1",
    };

    applicationManifest.devDependencies = {
      ...applicationManifest.devDependencies,
      "@hesperia/tooling": tarballs["@hesperia/tooling"],
      "@hesperia/language-server": tarballs["@hesperia/language-server"],
      "@hesperia/postcss": tarballs["@hesperia/postcss"],
      "@hesperia/tailwind": tarballs["@hesperia/tailwind"],
      "@hesperia/stylex": tarballs["@hesperia/stylex"],
      postcss: "8.5.28",
    };

    applicationManifest.overrides = {
      ...applicationManifest.overrides,
      aeolia,
      ...tarballs,
    };

    await writePackageManifest(manifestPath, applicationManifest);

    stage("install application dependencies");
    await run(application, "install", "--ignore-scripts");
    await verifyPreviewInstall(application);

    stage("check application");
    expect(await run(application, "run", "check")).toContain("Hesperia checking passed");

    const errors: string[] = [];

    stage("launch browser");
    const browser = await chromium.launch(browserLaunchOptions("chromium"));
    let browserFailure: { error: unknown } | undefined;
    let revision: ReturnType<typeof observeRevision> | undefined;

    try {
      stage("start development server");
      devServer = Bun.spawn(
        [process.execPath, "node_modules/@hesperia/tooling/dist/cli.js", "dev", "--port", "0"],
        {
          cwd: application,
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      devStderr = captureStderr(devServer.stderr as ReadableStream<Uint8Array>);
      const devUrl = await waitForServer(devServer, devStderr);

      stage("exercise development app");
      const devPage = await browser.newPage();

      devPage.on("pageerror", (error) => errors.push(error.message));

      const css = observeRevision(devPage);

      revision = css;

      await devPage.goto(devUrl);

      await devPage.locator("#counter").waitFor();

      expect(
        await devPage.locator("#postcss-proof").evaluate((node) => getComputedStyle(node).color),
      ).toBe("rgb(12, 34, 56)");

      expect(
        await devPage.locator("#tailwind-proof").evaluate((node) => {
          const style = getComputedStyle(node);

          return { paddingLeft: style.paddingLeft, backgroundColor: style.backgroundColor };
        }),
      ).toMatchObject({ paddingLeft: "28px" });

      expect(
        await devPage
          .locator("#tailwind-proof")
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      ).not.toBe("rgba(0, 0, 0, 0)");

      const stylex = devPage.locator("#stylex-proof");

      expect(await stylex.getAttribute("style")).toContain("--x-color:rebeccapurple");

      expect(await stylex.evaluate((node) => getComputedStyle(node).color)).toBe(
        "rgb(102, 51, 153)",
      );

      await stylex.click();

      expect(await stylex.getAttribute("style")).toContain("--x-color:steelblue");

      // Use the existing browser read so diagnostics add no wait before the edit.
      const before = await stylex.evaluate((node) => {
        const color = getComputedStyle(node).color;

        try {
          const proof = document.querySelector("#css-update-proof");
          const background = proof && getComputedStyle(proof).backgroundColor;
          const revisions = Array.from(
            document.head.querySelectorAll<HTMLLinkElement>("link[data-hesperia-style-revision]"),
          )
            .slice(0, 6)
            .map((link) => {
              const revision = link.getAttribute("data-hesperia-style-revision") ?? "";

              return /^[a-f0-9]{64}$/u.test(revision) ? revision.slice(0, 12) : "unknown";
            });

          return {
            color,
            proof:
              background === "rgb(201, 14, 25)"
                ? "old"
                : background === "rgb(20, 180, 60)"
                  ? "green"
                  : "other",
            revisions,
          };
        } catch {
          return { color, proof: "unobserved", revisions: [] };
        }
      });

      expect(before.color).toBe("rgb(70, 130, 180)");

      const counter = devPage.locator("#counter");

      await counter.click();

      await counter.click();

      expect(await counter.textContent()).toBe("Count: 2");

      const counterNode = await counter.elementHandle();

      if (!counterNode) throw new Error("Counter disappeared before the CSS revision");

      const cssPath = join(application, "installed.css");

      const originalCss = await readFile(cssPath, "utf8");

      const revisedCss = await readFile(join(stylingFixtureRoot, "installed.revised.css"), "utf8");

      if (revisedCss === originalCss)
        throw new Error("CSS fixture update did not change its input");

      const baseline = { ...css.traffic, errors: errors.length };

      await writeFile(cssPath, revisedCss);
      stage("CSS revision input written");

      try {
        await devPage.waitForFunction(
          (sample) => {
            const proof = document.querySelector("#css-update-proof")!;
            const color = getComputedStyle(proof).backgroundColor;

            if (color === "rgb(20, 180, 60)") return true;

            if (sample.count >= 16) return false;

            try {
              const background = color === "rgb(201, 14, 25)" ? "old" : "other";
              const links = document.head.querySelectorAll<HTMLLinkElement>(
                "link[data-hesperia-style-revision]",
              );
              const sheets = Array.from(links)
                .slice(0, 6)
                .map((link) => {
                  const revision = link.getAttribute("data-hesperia-style-revision") ?? "";
                  const id = /^[a-f0-9]{64}$/u.test(revision) ? revision.slice(0, 12) : "unknown";
                  const media = link.sheet?.media.mediaText ?? link.media;
                  const selection =
                    !media || media === "all" ? "a" : media === "not all" ? "x" : "o";

                  return [id, Number(!!link.sheet), Number(link.disabled), selection].join(":");
                });
              const state = [background, ...sheets, "end"].join(" ");

              if (state !== sample.last) {
                sample.last = state;
                sample.count++;
                console.debug(`Q10-CSS ${state}`);
              }
            } catch {
              // Sampling cannot decide whether the edit became visible.
            }

            return false;
          },
          { last: "", count: 0 },
          { timeout: 15_000 },
        );
      } catch (error) {
        try {
          stage(
            "CSS revision observations " +
              JSON.stringify({
                before: { proof: before.proof, revisions: before.revisions, ...baseline },
                latest: css.latest(),
                after: { ...css.traffic, errors: errors.length },
              }),
          );
        } catch {
          // Preserve the original browser failure.
        }

        throw error;
      }

      stage("CSS revision visible");
      css.stop();
      revision = undefined;

      expect(await counter.textContent()).toBe("Count: 2");

      expect(await counter.evaluate((node, original) => node === original, counterNode)).toBe(true);

      expect(await stylex.getAttribute("style")).toContain("--x-color:steelblue");

      await counterNode.dispose();

      expect(errors).toStrictEqual([]);

      await devPage.close();

      stage("stop development server");
      devServer.kill();

      await devServer.exited;

      devServer = undefined;

      stage("build application");
      expect(await run(application, "run", "build")).toContain("Built browser application");

      stage("start preview server");
      previewServer = Bun.spawn(
        [process.execPath, "node_modules/@hesperia/tooling/dist/cli.js", "preview", "--port", "0"],
        {
          cwd: application,
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      previewStderr = captureStderr(previewServer.stderr as ReadableStream<Uint8Array>);
      const previewUrl = await waitForServer(previewServer, previewStderr);

      stage("exercise preview app");
      const previewPage = await browser.newPage();

      previewPage.on("pageerror", (error) => errors.push(error.message));

      await previewPage.goto(previewUrl);

      await previewPage.locator("#counter").waitFor();

      expect(
        await previewPage
          .locator("#postcss-proof")
          .evaluate((node) => getComputedStyle(node).color),
      ).toBe("rgb(12, 34, 56)");

      expect(
        await previewPage
          .locator("#tailwind-proof")
          .evaluate((node) => getComputedStyle(node).paddingLeft),
      ).toBe("28px");

      expect(
        await previewPage
          .locator("#css-update-proof")
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      ).toBe("rgb(20, 180, 60)");

      const previewStylex = previewPage.locator("#stylex-proof");

      expect(await previewStylex.getAttribute("style")).toContain("--x-color:rebeccapurple");

      await previewStylex.click();

      expect(await previewStylex.getAttribute("style")).toContain("--x-color:steelblue");

      expect(await previewStylex.evaluate((node) => getComputedStyle(node).color)).toBe(
        "rgb(70, 130, 180)",
      );

      expect(errors).toStrictEqual([]);

      await previewPage.close();
    } catch (error) {
      browserFailure = { error };
      console.error("[Q10-STYLING] browser exercise failed", error);

      try {
        if (devServer && devStderr)
          console.error("[Q10-STYLING] development server stderr tail", devStderr.snapshot());

        if (previewServer && previewStderr)
          console.error("[Q10-STYLING] preview server stderr tail", previewStderr.snapshot());
      } catch {
        // The stderr diagnostic must not replace the browser failure.
      }
    } finally {
      revision?.stop();
      stage("close browser");

      try {
        await browser.close();
      } catch (error) {
        browserFailure = {
          error: browserFailure
            ? new AggregateError(
                [browserFailure.error, error],
                "Browser exercise and close failed",
                { cause: browserFailure.error },
              )
            : error,
        };
      }
    }

    if (browserFailure) throw browserFailure.error;

    passed = true;
  } catch (error) {
    primaryFailure = { error };
  } finally {
    stage("clean up application");

    try {
      if (devServer) await retireServer(devServer, "development", !passed, stage);

      if (previewServer) await retireServer(previewServer, "preview", !passed, stage);

      if (!passed && process.env.HESPERIA_PACKAGE_TEST_KEEP_TEMP_ON_FAILURE === "1") {
        console.error(`Retained failed optional-styling consumer at ${workspace}`);
      } else if (!isInside(tempRoot, workspace)) {
        console.error(`Skipped cleanup outside the temp root: ${workspace}`);
      } else {
        stage("remove temporary workspace");
        await rm(workspace, { recursive: true, force: true });
        stage("temporary workspace removed");
      }
    } catch (error) {
      console.error(`Retained optional-styling consumer after cleanup failure at ${workspace}`);

      primaryFailure = {
        error: primaryFailure
          ? new AggregateError([primaryFailure.error, error], "Styling test and cleanup failed", {
              cause: primaryFailure.error,
            })
          : error,
      };
    }
  }

  if (primaryFailure) throw primaryFailure.error;
}, 300_000);
