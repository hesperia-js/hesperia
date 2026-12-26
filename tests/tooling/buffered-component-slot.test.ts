import { expect, test } from "bun:test";
import type { ResumeValue, RouteResumeCarrierV3 } from "hesperia/runtime";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import { createTargetedHost, readTargetedBuild } from "../../packages/hosting/src/index.ts";
import { prepareBuild, writeBuild } from "../../packages/tooling/src/project.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

function isInProcessTargetedCapture(
  capture: Awaited<ReturnType<typeof readTargetedBuild>>,
): capture is Exclude<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return capture.control.version === 3;
}

test("buffered component slot keeps the original row and both markers under tbody", async () => {
  await exerciseSlot("good");
}, 240_000);

test("buffered async slot keeps its alias distinct from its outer range and settled child", async () => {
  await exerciseSlot("async-slot");
}, 240_000);

test("a captured async slot keeps both original fragment elements in order", async () => {
  await exerciseSlot("async-fragment");
}, 240_000);

const refusals = {
  missing: "A buffered slot has no exact parsed envelope",
  swapped: "A buffered alias does not contain its exact settled child",
  duplicate: "Invalid or duplicate native layout Owner record",
  foreign: "A component output has another native Owner",
  reordered: "A buffered fragment has another settled element",
  substituted: "A buffered fragment has another settled element",
  truncated: "A buffered fragment has another settled shape",
  extended: "A buffered fragment has another settled shape",
};

type Damage = keyof typeof refusals;

function checkAsyncCarrier(
  raw: string,
  outerKey: string,
  innerKey: string,
  elementKey: string,
  otherKey: string,
  damage?: Damage,
  fragment = false,
) {
  const carrier = JSON.parse(raw) as RouteResumeCarrierV3;
  const { objects, root } = carrier.graph;

  expect(carrier.version).toBe(3);

  const resolveValue = (value: ResumeValue) => {
    if (!value || typeof value !== "object" || value.type !== "reference")
      throw new Error("Expected a reference into the response graph");

    const entry = objects[value.value];

    if (!entry) throw new Error("Missing response object");

    return entry;
  };
  const fields = (value: ResumeValue) => {
    const entry = resolveValue(value);

    if (entry.type !== "object" && entry.type !== "array")
      throw new Error("Expected component output data");

    return entry.properties;
  };
  const field = (value: ResumeValue, key: string) => {
    const matches = fields(value).filter((item) => item.key === key);

    if (matches.length !== 1) throw new Error("Missing or repeated field " + key);

    return matches[0]!.value;
  };
  const outputs = fields(field(root, "componentOutputs"));
  const outputFor = (owner: string) => {
    const rows = outputs.filter(({ value }) => field(value, "ownerId") === owner);

    if (rows.length !== 1) throw new Error("Expected one output for " + owner);

    return resolveValue(field(rows[0]!.value, "output"));
  };
  const components = fields(field(root, "components"));
  const captured = components.flatMap(({ value: component }) =>
    fields(field(component, "effects")).flatMap(({ value: effect }) =>
      fields(field(effect, "captures")).flatMap(({ value: capture }) => {
        const token = field(capture, "value");

        if (!token || typeof token !== "object" || token.type !== "reference") return [];

        const alias = resolveValue(token);

        if (alias.type !== "render-reference") return [];

        return [{ alias, component, effect }];
      }),
    ),
  );

  expect(captured).toHaveLength(1);

  const { alias, component, effect } = captured[0]!;

  expect(field(component, "owner")).toBe(alias.owner);
  expect(field(effect, "owner")).toBe(alias.owner);

  const inner = resolveValue(alias.output);

  if (inner.type !== "native-reference") throw new Error("Expected a native item range");

  const response = carrier.responseIdentity;
  const region = alias.owner + "/" + alias.slot;

  const receipts = fields(field(component, "nativeRanges")).filter(
    ({ value }) => field(value, "key") === outerKey,
  );

  expect(receipts).toHaveLength(1);
  expect(field(receipts[0]!.value, "ownerId")).toBe(region);
  expect(field(receipts[0]!.value, "parentOwnerId")).toBe(alias.owner);

  const items = components.filter(({ value }) => field(value, "owner") === inner.owner);

  expect(items).toHaveLength(1);
  expect(field(items[0]!.value, "parent")).toBe(region);
  expect(alias.response).toBe(response);
  expect(inner.response).toBe(response);
  expect(inner.kind).toBe("child");
  expect(JSON.parse(decodeURIComponent(innerKey))).toEqual([
    response,
    inner.owner,
    "region-output",
  ]);
  expect(JSON.parse(decodeURIComponent(outerKey))).toEqual([response, region, alias.slot]);
  expect(outputFor(alias.owner)).toMatchObject({
    type: "native-reference",
    kind: "child",
    owner: region,
    key: outerKey,
    response,
  });
  const settled = outputFor(inner.owner);

  if (fragment) {
    if (settled.type !== "array") throw new Error("Expected the intact settled fragment array");

    expect(inner.key).toBe(innerKey);
    const segments = fields(field(receipts[0]!.value, "segments"));

    expect(segments).toHaveLength(1);
    expect(field(segments[0]!.value, "key")).toBe(outerKey);
    expect(field(segments[0]!.value, "ordinal")).toBe(0);
    expect(settled.length).toBe(2);
    expect(settled.properties.map(({ key }) => key)).toEqual(["0", "1"]);
    expect(elementKey).not.toBe(otherKey);

    for (const [index, key] of [elementKey, otherKey].entries()) {
      const address: unknown = JSON.parse(decodeURIComponent(key));

      if (!Array.isArray(address) || address.length !== 3 || typeof address[2] !== "string")
        throw new Error("Invalid fragment element address");

      expect(address.slice(0, 2)).toEqual([response, inner.owner]);
      expect(resolveValue(settled.properties[index]!.value)).toMatchObject({
        type: "native-reference",
        kind: "element",
        owner: inner.owner,
        key,
        response,
      });
    }

    if (!damage) return raw;

    const first = settled.properties[0]!;
    const second = settled.properties[1]!;

    if (damage === "foreign") {
      const outer = outputs.find(({ value }) => field(value, "ownerId") === alias.owner)!;
      const foreign = field(outer.value, "output");

      expect(resolveValue(foreign)).toBe(outputFor(alias.owner));
      Object.assign(settled, { properties: [first, { ...second, value: foreign }] });
    } else if (damage === "reordered") {
      Object.assign(settled, {
        properties: [
          { ...first, value: second.value },
          { ...second, value: first.value },
        ],
      });
    } else if (damage === "substituted") {
      Object.assign(settled, { properties: [first, { ...second, value: first.value }] });
    } else if (damage === "truncated") {
      Object.assign(settled, { length: 1, properties: [first] });
    } else if (damage === "extended") {
      Object.assign(settled, {
        length: 3,
        properties: [first, second, { ...first, key: "2" }],
      });
    } else {
      throw new Error("Unknown fragment damage");
    }

    return JSON.stringify(carrier);
  }

  expect(settled).toMatchObject({
    type: "native-reference",
    kind: "element",
    owner: inner.owner,
    key: elementKey,
    response,
  });

  if (!damage) return raw;

  if (damage === "swapped") {
    // Change only the address. Both real elements belong to this item in this response.
    expect(JSON.parse(decodeURIComponent(otherKey)).slice(0, 2)).toEqual([response, inner.owner]);
    expect(elementKey).not.toBe(otherKey);
    Object.assign(settled, { key: otherKey });
  } else {
    const roster = resolveValue(field(component, "nativeRanges"));

    if (roster.type !== "array" || roster.length !== 1 || roster.properties.length !== 1)
      throw new Error("The fixture must have exactly the Page's outer slot receipt");

    const original = receipts[0]!;

    expect(original.key).toBe("0");

    const properties = damage === "missing" ? [] : [original, { ...original, key: "1" }];

    Object.assign(roster, { length: properties.length, properties });
  }

  return JSON.stringify(carrier);
}

async function exerciseSlot(name: "good" | "async-slot" | "async-fragment") {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "buffered-slot-"));
  let resource: Awaited<ReturnType<typeof createTargetedHost>> | undefined;
  let server: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    await linkFrameworkPackages(root, { hosting: true });
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      await readFile(
        join(import.meta.dir, "fixtures/applications/development-native-ssr/app.tsx"),
        "utf8",
      ),
    );

    const directory = join(root, "src/routes", name);

    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "+route.ts"),
      [
        'import { route } from "hesperia/routing";',
        'export default route({ render: { clientRender: "required", ssr: "required",',
        'stream: "forbidden", ssg: "forbidden", hydration: "required" } });',
      ].join("\n"),
    );

    const fixture = join(import.meta.dir, "fixtures/applications/buffered-slot/src/routes", name);

    await writeFile(join(directory, "+page.tsx"), await readFile(join(fixture, "+page.tsx")));

    if (name !== "good") {
      await writeFile(
        join(directory, "+loading.tsx"),
        await readFile(join(fixture, "+loading.tsx")),
      );
      await writeFile(
        join(root, "src/slot-ready.ts"),
        await readFile(resolve(fixture, "../../slot-ready.ts")),
      );
    }

    const build = await prepareBuild(root);
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The buffered slot fixture requires an in-process native build");

    resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The buffered slot fixture requires a server host");

    server = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });
    browser = await chromium.launch(browserLaunchOptions("chromium"));

    const activeBrowser = browser;
    const origin = server.server.url.origin;
    const visit = async (damage?: Damage) => {
      const context = await activeBrowser.newContext({ serviceWorkers: "block" });
      const page = await context.newPage();
      const gate = Promise.withResolvers<void>();
      const errors: string[] = [];
      const failedRequests: string[] = [];
      const documentRequests: string[] = [];
      const entryRequests: string[] = [];

      try {
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
        page.on("requestfailed", (request) => failedRequests.push(request.url()));
        page.on("request", (request) => {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame())
            documentRequests.push(request.url());
        });
        await page.route("**/*", async (route) => {
          const url = new URL(route.request().url());

          if (url.origin !== origin) {
            await route.abort();
            return;
          }

          if (/\/assets\/resume-[^/]+\.mjs$/u.test(url.pathname)) {
            entryRequests.push(url.href);
            await gate.promise;
          }

          await route.continue();
        });

        const entryRequest = page.waitForRequest(
          (request) => /\/assets\/resume-[^/]+\.mjs$/u.test(new URL(request.url()).pathname),
          { timeout: 20_000 },
        );
        const address = new URL("/" + name, origin).href;
        const response = await page.goto(address, { waitUntil: "commit", timeout: 20_000 });

        expect(response?.status()).toBe(200);
        const fragment = name === "async-fragment";

        await page.locator(fragment ? "#slot-other" : "#slot-item").waitFor({
          state: "attached",
          timeout: 20_000,
        });

        const saved = await page.evaluateHandle(
          (mode) => {
            const { asyncSlot, fragment: pair } = mode;
            const item = document.getElementById("slot-item");
            const parent = item?.parentNode;
            const first = item?.previousSibling;
            const other = pair ? document.getElementById("slot-other") : null;

            if (pair && (!other || item?.nextSibling !== other))
              throw new Error("Missing the second original fragment sibling");

            const last = other ? other.nextSibling : item?.nextSibling;
            const start = asyncSlot ? first?.previousSibling : first;
            const end = asyncSlot ? last?.nextSibling : last;

            if (!item || !parent || !first || !last || !start || !end)
              throw new Error("Missing server slot nodes");

            const key = (a: Node, b: Node) => {
              const prefix = "hesperia:child:";

              if (
                !(a instanceof Comment) ||
                !(b instanceof Comment) ||
                !a.data.startsWith(prefix) ||
                b.data !== "/" + a.data
              )
                throw new Error("Expected a matched pair of child markers");

              return a.data.slice(prefix.length);
            };

            const click = { onOriginal: false };

            if (pair) {
              window.addEventListener(
                "click",
                (event) => {
                  click.onOriginal = event.isTrusted && event.target === item;
                },
                { capture: true, once: true },
              );
            }

            return {
              click,
              item,
              other,
              parent,
              first,
              last,
              start,
              end,
              outer: key(start, end),
              inner: key(first, last),
              element: item.getAttribute("data-hesperia-key"),
              initial: item.textContent,
            };
          },
          { asyncSlot: name !== "good", fragment },
        );

        const checkFragment = async () => {
          expect(
            await saved.evaluate(
              ({ item, other, parent, first, last, start, end, outer, inner }) => {
                if (
                  !(start instanceof Comment) ||
                  !(first instanceof Comment) ||
                  !(last instanceof Comment) ||
                  !(end instanceof Comment) ||
                  start.data !== "hesperia:child:" + outer ||
                  first.data !== "hesperia:child:" + inner ||
                  last.data !== "/" + first.data ||
                  end.data !== "/" + start.data
                )
                  return false;

                if (!other || item !== document.getElementById("slot-item")) return false;
                if (other !== document.getElementById("slot-other")) return false;
                const nodes = [start, first, item, other, last, end];

                return (
                  item.tagName === "BUTTON" &&
                  item.textContent === "First" &&
                  other.tagName === "SPAN" &&
                  other.textContent === "Second" &&
                  nodes.every(
                    (node, index) =>
                      node.isConnected &&
                      node.parentNode === parent &&
                      (!index || nodes[index - 1]!.nextSibling === node),
                  )
                );
              },
            ),
          ).toBe(true);
        };

        if (fragment) {
          await checkFragment();
          expect(await saved.evaluate(({ item }) => item.hasAttribute("data-alias"))).toBe(false);
          expect(await saved.evaluate(({ item }) => item.hasAttribute("data-clicked"))).toBe(false);
        }

        const markers = await saved.evaluate(({ outer, inner, element }) => ({
          outer,
          inner,
          element,
        }));

        if (!markers.element) throw new Error("The server item has no keyed element");

        if (name !== "good") {
          const raw = await page.locator("script[data-hesperia-resume]").textContent();

          if (!raw) throw new Error("The buffered response has no carrier");

          expect(markers.outer).not.toBe(markers.inner);
          const other = await page.locator("#slot-other").getAttribute("data-hesperia-key");

          if (!other) throw new Error("No same-Owner element for the replacement control");

          if (fragment)
            expect(
              await saved.evaluate(({ other }) => other?.getAttribute("data-hesperia-key")),
            ).toBe(other);

          const altered = checkAsyncCarrier(
            raw,
            markers.outer,
            markers.inner,
            markers.element,
            other,
            damage,
            fragment,
          );

          if (damage) {
            expect(altered).not.toBe(raw);
            await page.locator("script[data-hesperia-resume]").evaluate((node, text) => {
              node.textContent = text;
            }, altered);
          }
        } else {
          expect(markers.inner).toBe(markers.outer);
          expect(await saved.evaluate(({ item }) => item.matches("table > tbody > tr"))).toBe(true);
        }

        const requested = await entryRequest;
        const entrySource = await page
          .locator("script[data-hesperia-resume-entry]")
          .getAttribute("src");

        if (!entrySource) throw new Error("The buffered document omitted its resume entry");

        const entry = new URL(entrySource, address).href;

        expect(requested.url()).toBe(entry);

        if (damage) {
          // The real complete SSR entry handles mismatches by remounting. Observe its
          // actual first claim refusal before that policy handles the exception.
          const session = await context.newCDPSession(page);
          const faults: string[] = [];
          const resumeErrors: unknown[] = [];

          session.on("Debugger.paused", (event) => {
            const description = event.data?.description;

            if (
              (event.reason === "exception" || event.reason === "promiseRejection") &&
              typeof description === "string"
            ) {
              const line = description.split("\n")[0]!;

              if (line.startsWith("RenderFault: ")) faults.push(line);
            }

            void session
              .send("Debugger.resume")
              .catch((error: unknown) => resumeErrors.push(error));
          });
          await session.send("Debugger.enable");
          await session.send("Debugger.setPauseOnExceptions", { state: "all" });

          try {
            gate.resolve();
            await page.evaluate(async (url) => {
              try {
                await import(url);
              } catch (error) {
                if (!(error instanceof Error) || error.message !== "Page factory replayed")
                  throw error;
              }
            }, entry);
          } finally {
            await session.detach();
          }

          expect(resumeErrors).toEqual([]);
          expect(faults[0]).toBe("RenderFault: " + refusals[damage]);
          expect(await saved.evaluate(({ item }) => item.hasAttribute("data-alias"))).toBe(false);
          expect(documentRequests).toEqual([address]);
          expect(entryRequests).toEqual([entry]);
          expect(failedRequests).toEqual([]);

          return;
        }

        gate.resolve();
        await page.evaluate(async (url) => {
          await import(url);
        }, entry);

        if (name !== "good")
          await page.locator('#slot-item[data-alias="item-range"]').waitFor({ state: "attached" });

        if (fragment) {
          await checkFragment();
          expect(await saved.evaluate(({ item }) => item.getAttribute("data-alias"))).toBe(
            "item-range",
          );
          expect(await saved.evaluate(({ item }) => item.hasAttribute("data-clicked"))).toBe(false);
        }

        await page.locator("#slot-item").click();

        expect(await page.locator("#slot-item").getAttribute("data-clicked")).toBe("yes");

        if (fragment) {
          await checkFragment();
          expect(
            await saved.evaluate(({ item, click }) => ({
              onOriginal: click.onOriginal,
              alias: item.getAttribute("data-alias"),
              clicked: item.getAttribute("data-clicked"),
            })),
          ).toEqual({ onOriginal: true, alias: "item-range", clicked: "yes" });
        } else {
          expect(
            await saved.evaluate(
              ({ item, parent, first, last, start, end, initial }) =>
                item === document.getElementById("slot-item") &&
                item.textContent === initial &&
                item.previousSibling === first &&
                item.nextSibling === last &&
                (first === start || first.previousSibling === start) &&
                (last === end || last.nextSibling === end) &&
                [item, first, last, start, end].every(
                  (node) => node.isConnected && node.parentNode === parent,
                ),
            ),
          ).toBe(true);
        }

        expect(documentRequests).toEqual([address]);
        expect(entryRequests).toEqual([entry]);
        expect(errors).toEqual([]);
        expect(failedRequests).toEqual([]);
      } finally {
        gate.resolve();
        await context.close();
      }
    };

    await visit();

    if (name === "async-slot") {
      await visit("missing");
      await visit("swapped");
      await visit("duplicate");
    } else if (name === "async-fragment") {
      await visit("reordered");
      await visit("substituted");
      await visit("truncated");
      await visit("extended");
      await visit("foreign");
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        if (server) await server.close();
        else await resource?.close();
      } finally {
        await unlinkFrameworkPackages(root);
        await rm(root, { recursive: true, force: true });
      }
    }
  }
}
