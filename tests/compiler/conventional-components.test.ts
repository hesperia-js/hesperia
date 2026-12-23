import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { mount, type Component } from "hesperia";
import { compile } from "../../packages/compiler/src/index.ts";
import { startProcessDiagnostics } from "../tooling/fixtures/drivers/process-diagnostics.mjs";

async function importGenerated<T extends object>(code: string): Promise<T> {
  const directory = resolve(import.meta.dir, "../../.hesperia", `conventional-${randomUUID()}`);

  await mkdir(directory, { recursive: true });

  const filename = join(directory, "module.mjs");

  await writeFile(filename, code);

  try {
    return (await import(pathToFileURL(filename).href)) as T;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("named default route components keep the server descriptor separate from the receiver", async () => {
  const source = `export default function Page() { return <main>Ready</main>; }
    export function pageBinding() { return Page; }`;
  const options = { filename: "src/routes/+page.tsx", renderIdentity: "default-page-descriptors" };
  const server = await compile(source, { ...options, renderTarget: "server" });
  const receiver = await compile(source, { ...options, renderTarget: "resume" });

  expect(server.diagnostics).toStrictEqual([]);
  expect(receiver.diagnostics).toStrictEqual([]);

  const component = server.renderPlan?.components.find((item) => item.name === "Page");

  if (!component) throw new Error("Expected a render plan for Page");

  const load = async (result: typeof server) => {
    if (!result.resumeExports) throw new Error("Expected a descriptor export");

    const generated = await importGenerated<{
      readonly default: Component;
      readonly pageBinding: () => Component;
      readonly [name: string]: unknown;
    }>(result.code);

    expect(typeof generated.default).toBe("function");
    expect(generated.pageBinding()).toBe(generated.default);

    const descriptors = generated[result.resumeExports.descriptors];

    if (!Array.isArray(descriptors)) throw new Error("Expected the descriptor array");

    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].componentId).toBe(component.id);
    expect(typeof descriptors[0].resume).toBe("function");

    return { definition: generated.default, descriptor: descriptors[0] };
  };

  const emitted = await load(server);
  const resumed = await load(receiver);

  expect(resumed.descriptor.definition).toBe(resumed.definition);
  expect(emitted.descriptor).not.toHaveProperty("definition");
  expect(emitted.descriptor).not.toHaveProperty("prepare");
  expect(emitted.descriptor).not.toHaveProperty("prepareStructure");
});

test("conventional default route functions are components even when they throw", async () => {
  const tryDiagnostics = <T>(run: () => T): T | undefined => {
    try {
      return run();
    } catch {
      return undefined;
    }
  };
  const diagnostics = tryDiagnostics(() =>
    startProcessDiagnostics({
      directory: resolve(
        import.meta.dir,
        "../../.hesperia/browser-diagnostics",
        `conventional-components-${randomUUID()}`,
      ),
      label: "bun-parent",
    }),
  );

  const mark = (phase: string, detail?: unknown): void => {
    tryDiagnostics(() => diagnostics?.mark(phase, detail));
  };

  mark("case-start");

  try {
    mark("compile-start");

    const result = await compile(
      `export default function Broken() {
      throw new Error("route failed");
    }
    export function helper() { return "ordinary"; }`,
      { filename: "src/routes/+error.tsx" },
    );

    mark("compile-complete");

    expect(result.diagnostics).toStrictEqual([]);

    expect([...result.semantics.components]).toStrictEqual(["Broken"]);

    mark("generated-import-start");

    const generated = await importGenerated<{
      default: Component;
      helper: () => string;
    }>(result.code);

    mark("generated-import-complete");

    expect(generated.helper()).toBe("ordinary");

    mark("window-create-start");

    const window = new Window();

    mark("window-create-complete");

    const errors: Error[] = [];

    mark("mount-start");

    const application = mount(
      window.document.body as unknown as Element,
      generated.default,
      {},
      {
        onError: (error) => errors.push(error instanceof Error ? error : new Error(String(error))),
      },
    );

    mark("mount-complete");

    mark("settled-start");

    await application.settled();

    mark("settled-complete");

    expect(errors[0]?.message).toBe("route failed");

    mark("application-dispose-start");

    application.dispose();

    mark("application-dispose-complete");

    mark("window-close-start");

    await window.happyDOM.close();

    mark("window-close-complete");

    mark("case-complete");
  } catch (error) {
    mark("case-failed", { error });

    throw error;
  } finally {
    tryDiagnostics(() => diagnostics?.dispose());
  }
});

test("conventional default aliases are components while ordinary helpers stay ordinary", async () => {
  const result = await compile(
    `const Page = () => null;
    const helper = () => null;
    export default Page;
    export { helper };`,
    { filename: "src/routes/+page.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect([...result.semantics.components]).toStrictEqual(["Page"]);

  const generated = await importGenerated<{
    default: Component;
    helper: () => null;
  }>(result.code);

  expect(generated.helper()).toBeNull();

  expect(() => generated.default({} as never)).toThrow("Components must be reached through JSX");
});

test("conventional direct default arrows and function expressions are registered components", async () => {
  for (const [filename, source] of [
    ["src/routes/+loading.tsx", "export default () => null;"],
    ["+loading.tsx", "export default () => null;"],
    ["src/routes/+not-found.tsx", "export default (function Missing() { return null; });"],
  ] as const) {
    const result = await compile(source, { filename });

    expect(result.diagnostics).toStrictEqual([]);

    const generated = await importGenerated<{ default: Component }>(result.code);

    expect(() => generated.default({} as never)).toThrow("Components must be reached through JSX");
  }
}, 30000);

test("conventional default sequence expressions mark and render their final component once", async () => {
  const result = await compile(
    `export const events: string[] = [];
export default (events.push("prefix"), () => { events.push("render"); return null; });`,
    { filename: "src/routes/+page.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const generated = await importGenerated<{ default: Component; events: string[] }>(result.code);

  expect(generated.events).toStrictEqual(["prefix"]);

  expect(() => generated.default({} as never)).toThrow("Components must be reached through JSX");

  expect(generated.events).toStrictEqual(["prefix"]);

  const window = new Window();
  const application = mount(window.document.body as unknown as Element, generated.default, {});

  try {
    await application.settled();

    expect(generated.events).toStrictEqual(["prefix", "render"]);
  } finally {
    application.dispose();

    await window.happyDOM.close();
  }
});

for (const source of [
  "function Page() { return null; } export default Page;",
  "function Page() { return null; } const Selected = Page; export default Selected;",
  "export const Page = () => null; export default Page;",
  "function Page() { return null; } export { Page as default };",
]) {
  test(`conventional defaults retain component identity through declarations: ${source}`, async () => {
    const result = await compile(source, { filename: "src/routes/+page.tsx" });

    expect(result.diagnostics).toStrictEqual([]);

    const generated = await importGenerated<{ default: Component }>(result.code);

    expect(() => generated.default({} as never)).toThrow("Components must be reached through JSX");

    const window = new Window();
    const errors: unknown[] = [];
    const application = mount(
      window.document.body as unknown as Element,
      generated.default,
      {},
      {
        onError: (error) => errors.push(error),
      },
    );

    await application.settled();

    expect(errors).toStrictEqual([]);

    expect(window.document.body.textContent).toBe("");

    application.dispose();

    await window.happyDOM.close();
  });
}

test("trusted component prop types identify null-returning components outside route conventions", async () => {
  const result = await compile(
    `import type { Component as C } from "hesperia";
export function Empty(_props: C.Props<{}>) { return null; }
export const EmptyArrow = (_props: C.Props<{}>) => null;
type Props<T> = T;
export function ordinary(_props: Props<{}>) { return null; }`,
    { filename: "empty-components.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const generated = await importGenerated<{
    Empty: Component;
    EmptyArrow: Component;
    ordinary: (props: object) => null;
  }>(result.code);

  expect(() => generated.Empty({} as never)).toThrow("Components must be reached through JSX");

  expect(() => generated.EmptyArrow({} as never)).toThrow("Components must be reached through JSX");

  expect(generated.ordinary({})).toBeNull();
});

test("an overloaded component mounts with its implementation's named props", async () => {
  const result = await compile(
    `import type { Component } from "hesperia";
type Named = Component.Props<{ label: string }>;
type Indexed = Named & Component.Props<Record<string, string>>;
function Card(props: Indexed): unknown;
function Card(props: Named): unknown;
function Card(this: void, props: Named) { return <span>{props.label()}</span>; }
export { Card };`,
    { filename: "overloaded-card.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const generated = await importGenerated<{ Card: Component<{ label: string }> }>(result.code);
  const window = new Window();

  try {
    const application = mount(window.document.body as unknown as Element, generated.Card, {
      label: "named value",
    });

    try {
      await application.settled();

      expect(window.document.body.querySelector("span")?.textContent).toBe("named value");
    } finally {
      await application.dispose();
    }
  } finally {
    await window.happyDOM.close();
  }
});
