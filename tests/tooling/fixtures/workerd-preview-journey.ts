import { browserLaunchOptions } from "../../support/browser-launch.mjs";
import { expect } from "bun:test";
import { chromium, type Browser } from "playwright";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TargetedDeploymentCapturedBuildV4 } from "../../../packages/hosting/src/index.ts";

type WorkerdServerCapture = Extract<
  TargetedDeploymentCapturedBuildV4,
  { readonly control: { readonly kind: "server" } }
>;

export async function copyWorkerdApplicationBase(root: string): Promise<void> {
  await cp(join(import.meta.dir, "applications/production-host"), root, { recursive: true });
}

export async function writeWorkerdApplication(root: string): Promise<void> {
  const routeRoot = join(root, "src", "routes");

  await mkdir(join(routeRoot, "raw"), { recursive: true });
  await mkdir(join(routeRoot, "progressive"), { recursive: true });
  await mkdir(join(routeRoot, "release"), { recursive: true });

  await writeFile(
    join(routeRoot, "workerd-state.ts"),
    [
      "const rawBodyStates = new Map<string, string>();",
      "const progressiveGates = new Map<string, { promise: Promise<void>; release: () => void }>();",
      "const releasedProgressiveGates = new Set<string>();",
      "const completedProgressiveGates = new Set<string>();",
      "",
      "export function rawBodyState(id: string): string {",
      '  return rawBodyStates.get(id) ?? "unobserved";',
      "}",
      "",
      "export function setRawBodyState(id: string, state: string): void {",
      "  rawBodyStates.set(id, state);",
      "}",
      "",
      "export function waitForProgressive(id: string): Promise<void> {",
      "  if (releasedProgressiveGates.has(id)) return Promise.resolve();",
      "",
      "  let gate = progressiveGates.get(id);",
      "",
      "  if (!gate) {",
      "    let release!: () => void;",
      "    const promise = new Promise<void>((resolve) => {",
      "      release = resolve;",
      "    });",
      "",
      "    gate = { promise, release };",
      "    progressiveGates.set(id, gate);",
      "  }",
      "",
      "  return gate.promise;",
      "}",
      "",
      "export function releaseProgressive(id: string): void {",
      "  releasedProgressiveGates.add(id);",
      "  const gate = progressiveGates.get(id);",
      "",
      "  if (!gate) return;",
      "",
      "  progressiveGates.delete(id);",
      "  gate.release();",
      "}",
      "",
      "export function markProgressiveComplete(id: string): void {",
      "  completedProgressiveGates.add(id);",
      "}",
      "",
      "export function progressiveComplete(id: string): boolean {",
      "  return completedProgressiveGates.has(id);",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "",
      "",
      "export default route({",
      "  render: {",
      '    clientRender: "required",',
      '    ssr: "required",',
      '    stream: "required",',
      '    ssg: "forbidden",',
      '    hydration: "required",',
      "  },",
      "  load: ({ request }) => {",
      "    const url = new URL(request.url);",
      '    const mode = url.searchParams.get("mode") ?? "normal";',
      "",
      '    if (mode === "throw-undefined") throw undefined;',
      "",
      "    return {",
      '      id: url.searchParams.get("id") ?? "anonymous",',
      "      mode,",
      "    };",
      "  },",
      "});",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "+page.tsx"),
    [
      'import "./home.css";',
      'import type { Page } from "hesperia";',
      "",
      "export default function Home(props: Page.Props) {",
      '  const data = props.routeData["/"]();',
      "",
      "  return (",
      "    <main>",
      "      <h1>Workerd request owner</h1>",
      '      <output id="request-id">{data.id}</output>',
      '      <output id="request-mode">{data.mode}</output>',
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "raw/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      'import { rawBodyState, setRawBodyState } from "../workerd-state";',
      "",
      "const encoder = new TextEncoder();",
      "",
      "function responseFor(request: Request): Response {",
      "  const url = new URL(request.url);",
      '  const id = url.searchParams.get("id") ?? "raw";',
      '  const action = url.searchParams.get("action") ?? "complete";',
      "",
      '  if (action === "state")',
      '    return new Response(rawBodyState(id), { headers: { "content-type": "text/plain" } });',
      "",
      '  if (action === "not-found")',
      '    return new Response("raw-not-found:" + id, {',
      "      status: 404,",
      '      statusText: "Raw Not Found",',
      '      headers: { "x-raw-response": id, "content-type": "text/plain" },',
      "    });",
      "",
      '  if (action === "cancel") {',
      '    setRawBodyState(id, "pending");',
      "",
      "    return new Response(",
      "      new ReadableStream<Uint8Array>({",
      "        start(controller) {",
      '          controller.enqueue(encoder.encode("raw-first:" + id));',
      "        },",
      "        cancel() {",
      '          setRawBodyState(id, "cancelled");',
      "        },",
      "      }),",
      "      {",
      "        status: 207,",
      '        statusText: "Multi-Status",',
      '        headers: { "x-raw-response": id, "content-type": "text/plain" },',
      "      },",
      "    );",
      "  }",
      "",
      "  let pullCount = 0;",
      "  const body = new ReadableStream<Uint8Array>({",
      "    pull(controller) {",
      "      if (pullCount === 0) {",
      "        pullCount += 1;",
      '        controller.enqueue(encoder.encode("raw-first:" + id));',
      "        return;",
      "      }",
      "",
      '      setRawBodyState(id, "eof");',
      "      controller.close();",
      "    },",
      "    cancel() {",
      '      setRawBodyState(id, "cancelled");',
      "    },",
      "  });",
      "",
      "  return new Response(body, {",
      "    status: 206,",
      '    statusText: "Partial Content",',
      '    headers: { "x-raw-response": id, "content-type": "text/plain" },',
      "  });",
      "}",
      "",
      "export default route({",
      "  render: {",
      '    clientRender: "required",',
      '    ssr: "required",',
      '    stream: "required",',
      '    ssg: "forbidden",',
      '    hydration: "required",',
      "  },",
      "  load: ({ request }) => responseFor(request),",
      "});",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "raw/+page.tsx"),
    [
      "export default function RawPage() {",
      "  return <main>Raw route response.</main>;",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "progressive/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "",
      "export default route({",
      "  render: {",
      '    clientRender: "required",',
      '    ssr: "required",',
      '    stream: "required",',
      '    ssg: "forbidden",',
      '    hydration: "required",',
      "  },",
      "  load: ({ request }) => ({",
      '    id: new URL(request.url).searchParams.get("id") ?? "progressive",',
      "  }),",
      "});",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "progressive/+page.tsx"),
    [
      'import { AsyncBoundary, type Component, type Page } from "hesperia";',
      'import { markProgressiveComplete, waitForProgressive } from "../workerd-state";',
      "",
      "async function Pending(props: Component.Props<{ id: string }>) {",
      "  await waitForProgressive(props.id());",
      "  markProgressiveComplete(props.id());",
      "",
      '  return <output id="progressive-ready">{props.id()}</output>;',
      "}",
      "",
      "export default function ProgressivePage(props: Page.Props) {",
      '  const data = props.routeData["/progressive"]();',
      "",
      "  return (",
      "    <main>",
      "      <AsyncBoundary",
      '        fallback={<output id="progressive-shell">loading:{data.id}</output>}',
      "      >",
      "        <Pending id={data.id} />",
      "      </AsyncBoundary>",
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "release/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      'import { progressiveComplete, releaseProgressive } from "../workerd-state";',
      "",
      "export default route({",
      "  load: ({ request }) => {",
      "    const url = new URL(request.url);",
      '    const id = url.searchParams.get("id") ?? "progressive";',
      "",
      '    if (url.searchParams.get("action") === "state")',
      "      return { id, complete: progressiveComplete(id) };",
      "",
      "    releaseProgressive(id);",
      "",
      "    return { id, complete: progressiveComplete(id) };",
      "  },",
      "});",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(routeRoot, "release/+page.tsx"),
    [
      'import type { Page } from "hesperia";',
      "",
      "export default function ReleasePage(props: Page.Props) {",
      '  const data = props.routeData["/release"]();',
      "",
      '  return <output id="progressive-release">{data.id}</output>;',
      "}",
      "",
    ].join("\n"),
  );
}

export async function verifyWorkerdPreviewJourney(
  origin: URL,
  inventory: WorkerdServerCapture["inventory"],
): Promise<void> {
  let browser: Browser | undefined;

  try {
    const appURL = (pathname: string, parameters: Record<string, string> = {}): URL => {
      const url = new URL("/dashboard" + pathname, origin);

      for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);

      return url;
    };
    const expectRawBodyState = async (id: string, expected: string): Promise<void> => {
      const deadline = Date.now() + 10_000;
      let lastState = "unobserved";

      while (Date.now() < deadline) {
        const response = await fetch(appURL("/raw", { id, action: "state" }));

        if (!response.ok)
          throw new Error("The Workerd raw response state endpoint returned " + response.status);

        lastState = await response.text();

        if (lastState === expected) return;

        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      throw new Error(
        "Expected Workerd raw response " +
          id +
          " state " +
          expected +
          "; last observed " +
          lastState,
      );
    };
    const requestHeaders = { accept: "text/html" };
    const [firstResponse, secondResponse] = await Promise.all([
      fetch(appURL("/", { id: "request-one" }), { headers: requestHeaders }),
      fetch(appURL("/", { id: "request-two" }), { headers: requestHeaders }),
    ]);
    const [firstHTML, secondHTML] = await Promise.all([
      firstResponse.text(),
      secondResponse.text(),
    ]);

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(firstHTML).toContain("request-one");
    expect(firstHTML).not.toContain("request-two");
    expect(secondHTML).toContain("request-two");
    expect(secondHTML).not.toContain("request-one");

    const stylesheet = inventory.hosting.assets.find((asset) =>
      asset.contentType.startsWith("text/css"),
    );

    if (!stylesheet) throw new Error("The Workerd build should contain a stylesheet asset");

    const assetResponse = await fetch(appURL("/_hesperia" + stylesheet.path), {
      headers: requestHeaders,
    });
    const expectedAsset = inventory.files.get(stylesheet.path);

    if (!expectedAsset) throw new Error("The Workerd capture is missing its stylesheet bytes");

    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get("content-type")).toBe(stylesheet.contentType);
    expect(new Uint8Array(await assetResponse.arrayBuffer())).toEqual(
      new Uint8Array(await expectedAsset.arrayBuffer()),
    );

    const head = await fetch(appURL("/_hesperia" + stylesheet.path), {
      method: "HEAD",
      headers: requestHeaders,
    });

    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe(stylesheet.contentType);
    expect(head.body).toBeNull();

    const fallback = await fetch(new URL("/outside-the-application-mount", origin));

    expect(fallback.status).toBe(404);
    expect(await fallback.text()).toBe("Not Found");

    const raw = await fetch(appURL("/raw", { id: "complete", action: "complete" }));

    expect(raw.status).toBe(206);
    expect(raw.statusText).toBe("Partial Content");
    expect(raw.headers.get("x-raw-response")).toBe("complete");
    expect(await raw.text()).toBe("raw-first:complete");

    const rawState = await fetch(appURL("/raw", { id: "complete", action: "state" }));

    expect(await rawState.text()).toBe("eof");

    const rawMissing = await fetch(appURL("/raw", { id: "raw-missing", action: "not-found" }));

    expect(rawMissing.status).toBe(404);
    expect(rawMissing.statusText).toBe("Raw Not Found");
    expect(await rawMissing.text()).toBe("raw-not-found:raw-missing");

    const rawCancel = await fetch(appURL("/raw", { id: "cancel", action: "cancel" }));
    const rawCancelReader = rawCancel.body?.getReader();

    if (!rawCancelReader) throw new Error("The Workerd raw response must retain its body");

    const firstRawChunk = await rawCancelReader.read();

    expect(firstRawChunk.done).toBe(false);
    expect(new TextDecoder().decode(firstRawChunk.value)).toBe("raw-first:cancel");

    await rawCancelReader.cancel();

    await expectRawBodyState("cancel", "cancelled");

    const headRaw = await fetch(appURL("/raw", { id: "head-cancel", action: "cancel" }), {
      method: "HEAD",
    });

    expect(headRaw.status).toBe(207);
    expect(headRaw.statusText).toBe("Multi-Status");
    expect(headRaw.headers.get("x-raw-response")).toBe("head-cancel");
    expect(headRaw.body).toBeNull();

    await expectRawBodyState("head-cancel", "cancelled");

    const failed = await fetch(appURL("/", { id: "undefined-failure", mode: "throw-undefined" }), {
      headers: requestHeaders,
    });

    expect(failed.status).toBe(500);
    await failed.arrayBuffer();

    const afterFailure = await fetch(appURL("/", { id: "after-failure" }), {
      headers: requestHeaders,
    });

    expect(afterFailure.status).toBe(200);
    expect(await afterFailure.text()).toContain("after-failure");

    const progressive = await fetch(appURL("/progressive", { id: "progressive-one" }), {
      headers: requestHeaders,
    });

    expect(progressive.status).toBe(200);

    const progressiveReader = progressive.body?.getReader();

    if (!progressiveReader)
      throw new Error("The Workerd progressive response must retain its body");

    const decoder = new TextDecoder();
    let progressiveHTML = "";

    while (!progressiveHTML.includes("loading:progressive-one")) {
      const next = await progressiveReader.read();

      if (next.done)
        throw new Error("The Workerd progressive response closed before its shell was delivered");

      progressiveHTML += decoder.decode(next.value, { stream: true });
    }

    const concurrent = await fetch(appURL("/", { id: "request-during-open-stream" }), {
      headers: requestHeaders,
    });
    const concurrentHTML = await concurrent.text();

    expect(concurrent.status).toBe(200);
    expect(concurrentHTML).toContain("request-during-open-stream");
    expect(concurrentHTML).not.toContain("progressive-one");

    const release = await fetch(appURL("/release", { id: "progressive-one" }), {
      headers: requestHeaders,
    });

    expect(release.status).toBe(200);
    await release.arrayBuffer();

    while (true) {
      const next = await progressiveReader.read();

      if (next.done) break;

      progressiveHTML += decoder.decode(next.value, { stream: true });
    }

    progressiveHTML += decoder.decode();

    expect(progressiveHTML).toContain("progressive-ready");
    expect(progressiveHTML).toContain("progressive-one");

    const cancelledProgressive = await fetch(appURL("/progressive", { id: "progressive-cancel" }), {
      headers: requestHeaders,
    });
    const cancelledReader = cancelledProgressive.body?.getReader();

    if (!cancelledReader)
      throw new Error("The Workerd progressive cancellation control needs a body");

    const cancellationDecoder = new TextDecoder();
    let cancellationShell = "";

    while (!cancellationShell.includes("loading:progressive-cancel")) {
      const next = await cancelledReader.read();

      if (next.done)
        throw new Error("The Workerd progressive response closed before its cancellation shell");

      cancellationShell += cancellationDecoder.decode(next.value, { stream: true });
    }

    const cancelPromise = cancelledReader.cancel();
    const releaseCancelled = await fetch(appURL("/release", { id: "progressive-cancel" }), {
      headers: requestHeaders,
    });

    expect(releaseCancelled.status).toBe(200);
    await releaseCancelled.arrayBuffer();
    await cancelPromise;

    const afterCancellation = await fetch(appURL("/", { id: "after-progressive-cancel" }), {
      headers: requestHeaders,
    });

    expect(afterCancellation.status).toBe(200);
    expect(await afterCancellation.text()).toContain("after-progressive-cancel");

    const entryPath = /<script type="module" src="([^"]+)"[^>]*data-hesperia-resume-entry=/u.exec(
      progressiveHTML,
    )?.[1];

    if (!entryPath) throw new Error("The Workerd response has no managed resume entry");

    const browserDeadline = async <T>(operation: Promise<T>, message: string): Promise<T> => {
      let timeout: ReturnType<typeof setTimeout> | undefined;

      try {
        return await Promise.race([
          operation,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error(message)), 20_000);
          }),
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
    };

    const entryURL = new URL(entryPath, origin).href;

    browser = await chromium.launch(browserLaunchOptions("chromium"));

    for (const control of ["valid", "region", "attribute", "chain"] as const) {
      const id = "progressive-browser-" + control;
      const page = await browser.newPage();
      const errors: string[] = [];
      let releaseEntry: () => void = () => {};
      const entryRelease = new Promise<void>((resolve) => {
        releaseEntry = resolve;
      });

      page.on("pageerror", (error) => errors.push(error.message));
      await page.route(entryURL, async (route) => {
        await entryRelease;
        await route.continue();
      });

      try {
        const entryRequested = page.waitForRequest(entryURL, { timeout: 20_000 });

        void entryRequested.catch(() => undefined);
        const response = await page.goto(appURL("/progressive", { id }).href, {
          waitUntil: "commit",
          timeout: 20_000,
        });

        if (!response) throw new Error("The Workerd browser document response is missing");

        expect(response.status()).toBe(200);
        await page.locator("#progressive-shell").waitFor({ timeout: 20_000 });
        expect(await page.locator("#progressive-shell").textContent()).toBe("loading:" + id);
        expect(await page.locator("#progressive-ready").count()).toBe(0);
        const root = await page.locator("#progressive-shell").locator("..").elementHandle();

        if (!root) throw new Error("The Workerd progressive shell root is missing");

        const browserRelease = await fetch(appURL("/release", { id }), {
          headers: requestHeaders,
        });

        expect(browserRelease.status).toBe(200);
        await browserRelease.arrayBuffer();
        expect(
          await browserDeadline(response.finished(), "The Workerd browser response did not finish"),
        ).toBeNull();
        await entryRequested;
        await page.waitForFunction(
          () => {
            const frames = [
              ...document.querySelectorAll("script[data-hesperia-progressive-frame]"),
            ];

            return frames.some(
              (frame) => JSON.parse(frame.textContent ?? "null")?.kind === "complete",
            );
          },
          undefined,
          { timeout: 20_000 },
        );

        const carriers = await page.evaluate(
          ({ id, control }) => {
            const entries = document.querySelectorAll<HTMLScriptElement>(
              'script[type="module"][data-hesperia-resume-entry][src]',
            );
            const scripts = [
              ...document.querySelectorAll<HTMLScriptElement>(
                "script[data-hesperia-progressive-frame]",
              ),
            ];
            const frames = scripts.map((script) => ({
              sequence: Number(script.getAttribute("data-hesperia-progressive-frame")),
              response: script.getAttribute("data-hesperia-progressive-response"),
              frame: JSON.parse(script.textContent ?? "null"),
            }));
            const terminal = frames.find(({ frame }) => frame.kind === "boundary-terminal");
            const complete = frames.find(({ frame }) => frame.kind === "complete");
            const regions = [
              ...document.querySelectorAll<HTMLTemplateElement>(
                "template[data-hesperia-progressive-region]",
              ),
            ];
            const region = regions.find((candidate) =>
              candidate.content.querySelector("#progressive-ready"),
            );
            const ready = region?.content.querySelector("#progressive-ready");

            const [entry] = entries;

            if (entries.length !== 1 || !entry || !terminal || !complete || !region || !ready)
              throw new Error("The Workerd document is missing its entry or progressive carriers");

            if (ready.textContent !== id)
              throw new Error("The Workerd native region belongs to another request");

            const regionKey = region.getAttribute("data-hesperia-progressive-region");
            const regionResponse = region.getAttribute("data-hesperia-progressive-response");
            const commits = [
              ...document.querySelectorAll<HTMLTemplateElement>(
                "template[data-hesperia-progressive-commit]",
              ),
            ].map((commit) => ({
              sequence: Number(commit.getAttribute("data-hesperia-progressive-commit")),
              response: commit.getAttribute("data-hesperia-progressive-response"),
            }));

            if (control === "region") ready.textContent = id + "-corrupt";
            if (control === "attribute") ready.setAttribute("id", "progressive-ready-corrupt");

            if (control === "chain") {
              const script = scripts.find(
                (candidate) => JSON.parse(candidate.textContent ?? "null")?.kind === "complete",
              );
              const before = script?.textContent ?? "";
              const [digestField, digest] = /"digest":"([0-9a-f]{64})"/u.exec(before) ?? [];

              if (!script || digestField === undefined || digest === undefined)
                throw new Error("The complete frame has no canonical digest");

              const changed = (digest[0] === "0" ? "1" : "0") + digest.slice(1);

              script.textContent = before.replace(digestField, '"digest":"' + changed + '"');
            }

            return {
              entryURL: entry.src,
              frames: frames.map(({ sequence, response, frame }) => ({
                sequence,
                response,
                frame,
              })),
              commits,
              regionKey,
              regionResponse,
              regionId: ready.id,
              regionText: ready.textContent,
            };
          },
          { id, control },
        );

        expect(carriers.entryURL).toBe(entryURL);
        expect(carriers.frames.map(({ frame }) => frame.kind)).toEqual([
          "shell",
          "boundary-terminal",
          "complete",
        ]);
        const [shell, terminal, complete] = carriers.frames;

        if (!shell || !terminal || !complete)
          throw new Error("The Workerd document is missing a verified progressive frame");

        expect(carriers.frames.map(({ sequence }) => sequence)).toEqual([0, 1, 2]);
        expect(carriers.frames.map(({ response }) => response)).toEqual([
          shell.frame.responseIdentity,
          shell.frame.responseIdentity,
          shell.frame.responseIdentity,
        ]);
        expect(carriers.commits).toEqual(
          carriers.frames.map(({ sequence, response }) => ({ sequence, response })),
        );
        expect(terminal.frame.outcome).toBe("fulfilled");
        expect(terminal.frame.boundary.key).toBe(carriers.regionKey);
        expect(carriers.regionResponse).toBe(shell.frame.responseIdentity);
        expect(complete.frame.sequence).toBe(2);
        expect(carriers.regionText).toBe(control === "region" ? id + "-corrupt" : id);
        expect(carriers.regionId).toBe(
          control === "attribute" ? "progressive-ready-corrupt" : "progressive-ready",
        );

        releaseEntry();
        const entry = await browserDeadline(
          page.evaluate(async (source) => {
            try {
              await import(source);
              return { fulfilled: true, messages: [] as string[] };
            } catch (failure) {
              const pending: unknown[] = [failure];
              const seen = new Set<unknown>();
              const messages: string[] = [];

              while (pending.length) {
                const error = pending.pop();

                if (seen.has(error)) continue;

                seen.add(error);

                if (error instanceof Error) {
                  messages.push(error.message);
                  if (error.cause !== undefined) pending.push(error.cause);
                  if (error instanceof AggregateError) pending.push(...error.errors);
                }
              }

              return { fulfilled: false, messages };
            }
          }, entryURL),
          "The Workerd resume entry did not settle for " + control,
        );

        expect(await root.evaluate((element) => element === document.querySelector("main"))).toBe(
          true,
        );

        if (control === "valid") {
          expect(entry.fulfilled).toBe(true);
          expect(await page.locator("#progressive-ready").textContent()).toBe(id);
          expect(errors).toEqual([]);
        } else if (control === "region" || control === "attribute") {
          expect(entry.fulfilled).toBe(false);
          expect(entry.messages).toContain(
            "A progressive template does not match its native output digest",
          );
          expect(await page.locator("#progressive-ready, #progressive-ready-corrupt").count()).toBe(
            0,
          );
          expect(await page.locator("#progressive-shell").textContent()).toBe("loading:" + id);
        } else {
          expect(entry.fulfilled).toBe(false);
          expect(entry.messages).toContain(
            "The progressive completion digest or sequence does not match",
          );
          expect(await page.locator("#progressive-ready").textContent()).toBe(id);
        }
      } finally {
        releaseEntry();
        await page.close();
      }
    }
  } finally {
    await browser?.close();
  }
}
