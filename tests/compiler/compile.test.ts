import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { mount } from "hesperia";
import type { Component, MountedApplication } from "hesperia";
import { parseFragment } from "parse5";
import {
  checkProjectModules,
  encodeCanonicalModule,
  checkVirtualModule,
  compile,
} from "../../packages/compiler/src/index.ts";
import { analyzeModule, emitAnalysis } from "../../packages/compiler/src/compilation.ts";
import { openCheckingProject } from "../../packages/compiler/src/checking.ts";
import { emitCheckingSession } from "../../packages/compiler/src/project-compilation.ts";
import { compileResultFingerprint } from "../../packages/compiler/src/typing-inputs.ts";
import { checkedRenderPair } from "../../packages/compiler/src/render-emission.ts";

const runtimeFixtureRoot = join(import.meta.dir, "fixtures/applications/runtime-semantics");

async function importGenerated<T extends object>(code: string): Promise<T> {
  const directory = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(directory, { recursive: true });

  const filename = join(directory, `compiler-test-${randomUUID()}.mjs`);

  await writeFile(filename, code);

  try {
    return await import(pathToFileURL(filename).href);
  } finally {
    await unlink(filename);
  }
}

async function withMountedApp(
  definition: Component<Record<string, never>>,
  check: (target: Element, application: MountedApplication) => Promise<void>,
  onError?: (cause: unknown) => void,
): Promise<void> {
  const window = new Window();
  const target = window.document.createElement("div") as unknown as Element;
  let application: MountedApplication | undefined;

  try {
    application = mount(target, definition, {}, onError ? { onError } : {});

    await check(target, application);
  } finally {
    try {
      await application?.dispose();
    } finally {
      await window.happyDOM.close();
    }
  }
}

describe("compiler foundation", () => {
  test("renders checked named JSX props through ordinary component accessors", async () => {
    const source = `import { AsyncBoundary as Boundary, type Component, type Rendered } from "hesperia";
let bodies = 0;
export function bodyCount() { return bodies; }
function Slot(props: Component.Props<{ icon: Rendered; other: Rendered; __proto__: Rendered; children: Rendered }>) {
  bodies++;
  return <main>{props.icon()}{props.other()}{props.children()}{props.__proto__()}</main>;
}
export function App() {
  function Boundary(props: Component.Props<{ icon: Rendered }>) {
    return <section>{props.icon()}</section>;
  }
  return <Slot icon={<svg id="named-icon"><path d="M0 0 1 1" /></svg>}
    other={<><span id="named-other">named</span></>}
    __proto__={<b id="named-own">own</b>}><Boundary icon={<i id="named-child">child</i>} /></Slot>;
}`;
    const compiled = await compile(source, { filename: "named-rendered-props.tsx" });

    expect(compiled.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      App: Component<Record<string, never>>;
      bodyCount(): number;
    }>(compiled.code);
    const window = new Window();
    const target = window.document.createElement("div");
    let application: ReturnType<typeof mount> | undefined;

    try {
      application = mount(target as unknown as Element, generated.App, {});
      await application.settled();

      expect(target.querySelector("main")?.textContent).toBe("namedchildown");
      expect(target.querySelectorAll("#named-icon")).toHaveLength(1);
      expect(target.querySelector("#named-icon")?.namespaceURI).toBe("http://www.w3.org/2000/svg");
      expect(target.querySelectorAll("#named-other, #named-own, #named-child")).toHaveLength(3);
      expect(generated.bodyCount()).toBe(1);
    } finally {
      application?.dispose();
      await window.happyDOM.close();
    }
  });

  test("retains checked named JSX props through the project's server and resume projections", async () => {
    const filename = "paired-rendered-props.tsx";
    const source = `import { type Component, type Rendered } from "hesperia";
function Slot(props: Component.Props<{ icon: Rendered }>) { return <main>{props.icon()}</main>; }
export function App() { return <Slot icon={<svg><path d="M0 0 1 1" /></svg>} />; }`;
    const session = await openCheckingProject([{ filename, source }], {
      root: resolve(import.meta.dir, "../.."),
    });

    try {
      const server = emitCheckingSession(session, {
        renderTarget: "server",
        renderIdentity: "paired-rendered-props",
      });
      const resume = emitCheckingSession(session, {
        renderTarget: "resume",
        renderIdentity: "paired-rendered-props",
      });

      expect(server.checking.diagnostics).toEqual([]);
      expect(resume.checking.diagnostics).toEqual([]);
      expect(checkedRenderPair(server, resume)?.modules.map((module) => module.filename)).toContain(
        filename,
      );

      const analysis = session.analyses.get(filename);

      if (!analysis) throw new Error("Missing paired analysis");

      const ir = analysis.result.ir;
      const member = Object.getOwnPropertyDescriptor(ir.body, "0");

      if (!member) throw new Error("Missing paired module statement");

      try {
        Object.defineProperty(ir.body, "0", { ...member, value: ir });
        expect(checkedRenderPair(server, resume)).toBeUndefined();
      } finally {
        Object.defineProperty(ir.body, "0", member);
      }

      expect(checkedRenderPair(server, resume)).toBeDefined();

      const original = Object.getOwnPropertyDescriptor(ir, "filename");
      const modules = Object.getOwnPropertyDescriptor(server, "modules");
      const inputs = Object.getOwnPropertyDescriptor(server.checking, "checkingInputs");

      if (!original || !modules || !inputs) throw new Error("Missing original pair inputs");

      let reads = 0;

      try {
        Object.defineProperty(server.checking, "checkingInputs", {
          ...inputs,
          value: Object.freeze([...server.checking.checkingInputs]),
        });

        expect(checkedRenderPair(server, resume)).toBeUndefined();
        Object.defineProperty(server.checking, "checkingInputs", inputs);

        // A module getter must not be able to repair an already stale analysis before validation.
        Object.defineProperty(ir, "filename", { ...original, value: "another-page.tsx" });
        Object.defineProperty(server, "modules", {
          configurable: true,
          get() {
            reads++;
            Object.defineProperty(ir, "filename", original);

            return modules.value;
          },
        });

        expect(checkedRenderPair(server, resume)).toBeUndefined();
        expect(reads).toBe(0);
        Object.defineProperty(server, "modules", modules);
        Object.defineProperty(ir, "filename", { ...original, enumerable: !original.enumerable });
        expect(checkedRenderPair(server, resume)).toBeUndefined();
        Object.defineProperty(ir, "filename", {
          configurable: true,
          get() {
            reads++;

            return filename;
          },
        });

        expect(checkedRenderPair(server, resume)).toBeUndefined();
        expect(reads).toBe(0);
      } finally {
        Object.defineProperty(server.checking, "checkingInputs", inputs);
        Object.defineProperty(server, "modules", modules);
        Object.defineProperty(ir, "filename", original);
      }

      expect(checkedRenderPair(server, resume)).toBeDefined();
    } finally {
      await session.dispose();
    }
  });

  test("refuses named JSX emission without the actual checked ordinary prop contract", async () => {
    for (const parameter of ["{ icon: unknown }", "Component.Props<{ icon: string }>"]) {
      const compiled = await compile(
        `import { type Component } from "hesperia";
function Slot(props: ${parameter}) { return null; }
export function App() { return <Slot icon={<svg />} />; }`,
        { filename: "unproved-rendered-prop.tsx" },
      );

      expect(compiled.diagnostics).toContainEqual(
        expect.objectContaining({ code: "HES-EXPRESSION" }),
      );
      expect(compiled.code).toBe("");
    }

    const raw = analyzeModule(
      `import { type Component, type Rendered } from "hesperia";
function Slot(props: Component.Props<{ icon: Rendered }>) { return null; }
export function App() { return <Slot icon={<svg />} />; }`,
      { filename: "raw-rendered-prop.tsx" },
    );
    const emitted = emitAnalysis({ ...raw, result: { ...raw.result, diagnostics: [] } });

    expect(emitted.diagnostics).toContainEqual(expect.objectContaining({ code: "HES-EXPRESSION" }));
    expect(emitted.code).toBe("");
  });

  test("requires the issuing checking session to remain active for named JSX emission", async () => {
    const filename = "retired-rendered-prop.tsx";
    const source = `import { type Component, type Rendered } from "hesperia";
function Slot(props: Component.Props<{ icon: Rendered }>) { return <main>{props.icon()}</main>; }
export function App() { return <Slot icon={<svg />} />; }`;
    const session = await openCheckingProject([{ filename, source }]);
    const analysis = session.analyses.get(filename);
    let server: ReturnType<typeof emitCheckingSession>;
    let resume: ReturnType<typeof emitCheckingSession>;

    try {
      if (!analysis) throw new Error("The checking session did not retain its analysis.");

      const live = emitAnalysis(analysis);

      expect(live.diagnostics).toEqual([]);
      expect(live.code.length).toBeGreaterThan(0);
      const copied = emitAnalysis({ ...analysis });

      expect(copied.diagnostics).toContainEqual(
        expect.objectContaining({ code: "HES-EXPRESSION" }),
      );
      expect(copied.code).toBe("");
      expect(emitAnalysis(analysis).code).toBe(live.code);

      server = emitCheckingSession(session, {
        renderTarget: "server",
        renderIdentity: "rendered-prop-issuer",
      });
      resume = emitCheckingSession(session, {
        renderTarget: "resume",
        renderIdentity: "rendered-prop-issuer",
      });

      expect(server.checking.diagnostics).toStrictEqual([]);
      expect(resume.checking.diagnostics).toStrictEqual([]);
      expect(checkedRenderPair(server, resume)?.modules.map((item) => item.filename)).toStrictEqual(
        [filename],
      );
    } finally {
      await session.dispose();
    }

    const retired = emitAnalysis(analysis);

    expect(retired.diagnostics).toContainEqual(expect.objectContaining({ code: "HES-EXPRESSION" }));
    expect(retired.code).toBe("");
    expect(checkedRenderPair(server, resume)?.modules.map((item) => item.filename)).toStrictEqual([
      filename,
    ]);
  });

  test("retains lazy native generator and delegated-yield semantics", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "generators.ts"), "utf8"),
      { filename: "generators.ts" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      events: string[];

      values(): Generator<number, number, number>;

      asyncValues(): AsyncGenerator<number, number, unknown>;

      bare(): Generator<undefined, number, number>;
    }>(result.code);

    const values = generated.values();

    expect(generated.events).toStrictEqual([]);

    expect(values.next()).toEqual({ value: 1, done: false });

    expect(generated.events).toStrictEqual(["start"]);

    expect(values.next(10)).toEqual({ value: 2, done: false });

    expect(values.next(20)).toEqual({ value: 21, done: true });

    expect(generated.events).toStrictEqual(["start", "input:10", "delegated:cleanup", "cleanup"]);

    generated.events.length = 0;

    const interrupted = generated.values();

    interrupted.next();

    interrupted.next(30);

    expect(interrupted.return(99)).toEqual({ value: 99, done: true });

    expect(generated.events).toStrictEqual(["start", "input:30", "delegated:cleanup", "cleanup"]);

    generated.events.length = 0;

    const asyncValues = generated.asyncValues();

    expect(generated.events).toStrictEqual([]);

    expect(await asyncValues.next()).toEqual({ value: 4, done: false });

    expect(await asyncValues.next()).toEqual({ value: 5, done: true });

    expect(generated.events).toStrictEqual(["async:start", "async:cleanup"]);

    const bare = generated.bare();

    expect(bare.next()).toEqual({ value: undefined, done: false });

    expect(bare.next(7)).toEqual({ value: 7, done: true });
  });

  test("compiles a native JSX counter through canonical IR and fresh AST generation", async () => {
    const result = await compile(
      `import { client } from "hesperia";
export function Counter() {
  const count = client.state(0);
  return <button disabled={count()} on:click={() => count.set(count() + 1)}>{count()}</button>;
}`,
      { filename: "Counter.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("defineComponent");

    expect(result.code).toContain("createClient");

    expect(result.code).toContain("element");

    expect(result.code).toContain("on:click");

    expect(result.ir.version).toBe(1);

    expect(result.semanticHash).toMatch(/^sha256-[0-9a-f]{64}$/);

    expect(Object.keys(result.debug.spans).length).toBeGreaterThan(0);
  });

  test("does not emit executable code after parser recovery reports an error", async () => {
    const result = await compile("export function Broken( {", { filename: "broken.tsx" });

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.severity === "error")).toBe(true);
  });

  test("creates explicit native row groups for contiguous static table runs", async () => {
    const source = [
      "export default function App(){ return <table>",
      "<caption>Items</caption><colgroup><col /></colgroup>",
      "<thead><tr><th>H</th></tr></thead>",
      "<tr><td>A<table><tr><td>N</td></tr></table></td></tr><><tr><td>B</td></tr></><tr><td>C</td></tr>",
      "<tbody><tr><td>C</td></tr></tbody><tr><td>D</td></tr>",
      "<tfoot><tr><td>F</td></tr></tfoot></table>; }",
    ].join("");
    const result = await compile(source, { filename: "static-table-rows.tsx" });

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      default: Component<Record<string, never>>;
    }>(result.code);
    const window = new Window();
    let application: ReturnType<typeof mount> | undefined;
    const cleanupFailures: unknown[] = [];
    let hasPrimaryFailure = false;
    let primaryFailure: unknown;

    try {
      const target = window.document.createElement("div");
      const mountedApplication = mount(target as unknown as Element, generated.default, {});

      application = mountedApplication;
      await mountedApplication.settled();

      const table = target.querySelector("table")!;
      const bodies = Array.from(table.children).filter((child) => child.localName === "tbody");
      const rows = Array.from(table.querySelectorAll("tr")).filter(
        (row) => row.closest("table") === table,
      );

      expect(table.querySelector("caption")?.textContent).toBe("Items");
      expect(bodies).toHaveLength(3);
      expect(rows).toHaveLength(7);
      expect(table.querySelector("colgroup > col")).not.toBeNull();
      expect(table.querySelector("thead")?.textContent).toBe("H");
      expect(table.querySelector("tfoot")?.textContent).toBe("F");
      expect(rows.filter((row) => row.parentElement === bodies[0])).toHaveLength(3);
      expect(bodies[0]?.textContent).toBe("ANBC");
      expect(bodies[1]?.textContent).toBe("C");
      expect(bodies[2]?.textContent).toBe("D");
      expect(rows[0]?.parentElement).toBe(table.querySelector("thead"));
      expect(rows[1]?.parentElement).toBe(bodies[0]);
      expect(rows[2]?.parentElement).toBe(bodies[0]);
      expect(rows[3]?.parentElement).toBe(bodies[0]);
      expect(rows[4]?.parentElement).toBe(bodies[1]);
      expect(rows[5]?.parentElement).toBe(bodies[2]);
      expect(rows[6]?.parentElement).toBe(table.querySelector("tfoot"));
      expect(rows[1]).not.toBe(rows[2]);

      const nestedTable = rows[1]?.querySelector("table");

      if (!nestedTable) throw new Error("The nested table was not created");

      const nestedBodies = Array.from(nestedTable.children).filter(
        (child) => child.localName === "tbody",
      );
      const nestedRow = nestedTable.querySelector("tr")!;

      expect(nestedBodies).toHaveLength(1);
      const nestedBody = nestedBodies[0];

      if (!nestedBody) throw new Error("The nested table body was not created");

      expect(nestedRow.parentElement).toBe(nestedBody);
    } catch (failure) {
      hasPrimaryFailure = true;
      primaryFailure = failure;
    } finally {
      try {
        if (application) await application.dispose();
      } catch (failure) {
        cleanupFailures.push(failure);
      }

      try {
        await window.happyDOM.close();
      } catch (failure) {
        cleanupFailures.push(failure);
      }
    }

    if (hasPrimaryFailure) {
      if (cleanupFailures.length > 0)
        throw new AggregateError(
          [primaryFailure, ...cleanupFailures],
          "static table compiler test assertions and cleanup failed",
          { cause: primaryFailure },
        );

      throw primaryFailure;
    }

    if (cleanupFailures.length > 0)
      throw new AggregateError(cleanupFailures, "static table compiler test cleanup failed", {
        cause: cleanupFailures[0],
      });
  });

  test("composes static, conditional, opaque, and async rows with a shared initializer", async () => {
    const sharedRows = "{renderedRows}{asynchronousRows}";
    const details = "<td>{row.details.map((detail) => <span key={detail}>{detail}</span>)}</td>";
    const fixture = (children: string, row: string) =>
      [
        'import { AsyncBoundary } from "hesperia";',
        "function OpaqueRow(){ return <tr><td>opaque</td></tr>; }",
        "function RowGroup(props){ return <>{props.children()}</>; }",
        "export default function App(){",
        "  const visible = true;",
        '  const rows = [{id: "a",label: "A",details: ["1"]},{id: "b",label: "B",details: ["2"]}];',
        "  const renderedRows = rows.map((row) => <tr key={row.id}><td>{row.label}</td></tr>);",
        "  const asynchronousRows = rows.map((row) => <AsyncBoundary key={row.id}",
        "    fallback={<tr><td colSpan={2}>loading {row.label}</td></tr>}>",
        row,
        "  </AsyncBoundary>);",
        "  if (visible) return <table>",
        "    <caption>Rows</caption><tr><td>before</td></tr>",
        "    {visible ? <tr><td>conditional</td></tr> : null}",
        children,
        "    <OpaqueRow /><tr><td>after</td></tr></table>;",
        `  return <table><tbody>${children}</tbody></table>;`,
        "}",
      ].join("\n");
    const projected = `<RowGroup>${sharedRows}</RowGroup>`;
    const validRow = `<tr><td>{row.label}</td>${details}</tr>`;
    const source = fixture(projected, validRow);
    const result = await compile(source, { filename: "mixed-table-rows.tsx" });

    expect(result.diagnostics).toEqual([]);

    const resumable = await compile(source, {
      filename: "mixed-table-rows.tsx",
      renderTarget: "resume",
    });

    expect(resumable.diagnostics).toEqual([]);
    expect(resumable.code).not.toBe("");

    const invalidRow =
      "<tr><td>{row.label}</td>{row.details.map((detail) => <td key={detail}>{detail}</td>)}</tr>";
    const cellList = fixture(projected, invalidRow);
    const invalidCells = await compile(cellList, { filename: "mapped-table-cells.tsx" });
    const rowStart = cellList.indexOf(invalidRow);

    expect(invalidCells.code).toBe("");
    expect(invalidCells.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-HTML-CONTEXT",
        severity: "error",
        span: { start: rowStart, end: rowStart + invalidRow.length },
      }),
    );

    const direct = fixture(sharedRows, validRow);
    const rejected = await compile(direct, { filename: "direct-table-rows.tsx" });

    expect(rejected.code).toBe("");
    expect(rejected.diagnostics).toHaveLength(2);

    for (const tag of ["table", "tbody"]) {
      const start = direct.indexOf(`<${tag}>`);
      const closing = `</${tag}>`;
      const end = direct.indexOf(closing) + closing.length;

      expect(rejected.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "HES-HTML-CONTEXT",
          severity: "error",
          span: { start, end },
        }),
      );
    }

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );
    const window = new Window();
    let application: ReturnType<typeof mount> | undefined;
    const cleanupFailures: unknown[] = [];
    let hasPrimaryFailure = false;
    let primaryFailure: unknown;

    try {
      const target = window.document.createElement("div");
      const mountedApplication = mount(target as unknown as Element, generated.default, {});

      application = mountedApplication;
      await mountedApplication.settled();

      const table = target.querySelector("table")!;
      const rows = Array.from(table.querySelectorAll("tr")).filter(
        (row) => row.closest("table") === table,
      );
      const bodies = Array.from(table.children).filter((child) => child.localName === "tbody");

      expect(rows.map((row) => row.textContent)).toEqual([
        "before",
        "conditional",
        "A",
        "B",
        "A1",
        "B2",
        "opaque",
        "after",
      ]);
      expect(bodies).toHaveLength(1);
      expect(rows.every((row) => row.parentElement === bodies[0])).toBe(true);
    } catch (failure) {
      hasPrimaryFailure = true;
      primaryFailure = failure;
    } finally {
      try {
        if (application) await application.dispose();
      } catch (failure) {
        cleanupFailures.push(failure);
      }

      try {
        await window.happyDOM.close();
      } catch (failure) {
        cleanupFailures.push(failure);
      }
    }

    if (hasPrimaryFailure) {
      if (cleanupFailures.length > 0)
        throw new AggregateError(
          [primaryFailure, ...cleanupFailures],
          "mixed table compiler test assertions and cleanup failed",
          { cause: primaryFailure },
        );

      throw primaryFailure;
    }

    if (cleanupFailures.length > 0)
      throw new AggregateError(cleanupFailures, "mixed table compiler test cleanup failed", {
        cause: cleanupFailures[0],
      });
  });

  test("retains projected table rows when a nested child updates", async () => {
    const source = [
      'import * as client from "hesperia/client";',
      "export let opaqueConstructions = 0;",
      "function OpaqueRow(){ opaqueConstructions += 1; return <tr><td>opaque</td></tr>; }",
      "function Slot(props){ return <section>{props.children()}</section>; }",
      'export default function App(){ const version = client.state("before"); const rows = [{id: "a",label: "A"}]; return <div><button on:click={() => version.set("after")}>update</button><Slot><p>{version()}</p><table><tr><td>before</td></tr>{rows.map((row) => <tr key={row.id}><td>{row.label}</td></tr>)}<OpaqueRow /><tr><td>after</td></tr></table></Slot></div>; }',
    ].join("");
    const result = await compile(source, { filename: "projected-table-rows.tsx" });

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      default: Component<Record<string, never>>;
      opaqueConstructions: number;
    }>(result.code);

    await withMountedApp(generated.default, async (target, application) => {
      await application.settled();
      const original = Array.from(target.querySelectorAll("table tr"));

      expect(target.querySelector("section > p")?.textContent).toBe("before");
      expect(original).toHaveLength(4);
      expect(generated.opaqueConstructions).toBe(1);

      target.querySelector("button")!.click();
      await application.settled();
      const rows = Array.from(target.querySelectorAll("table tr"));

      expect(target.querySelector("section > p")?.textContent).toBe("after");
      expect(rows).toHaveLength(4);
      expect(rows.every((row, index) => row === original[index])).toBe(true);
      expect(generated.opaqueConstructions).toBe(1);
    });
  });

  test("reuses a structural site when component children are reread", async () => {
    const source = [
      'import * as client from "hesperia/client";',
      "export let opaqueConstructions = 0;",
      "function OpaqueRow(){ opaqueConstructions += 1; return <tr><td>opaque</td></tr>; }",
      "export let lastChildRead;",
      "function Slot(props){",
      "  function readChildren(){",
      "    const children = props.children();",
      "    lastChildRead = props.version();",
      "    return children;",
      "  }",
      "  return <section><p>{props.version()}</p>{readChildren()}</section>;",
      "}",
      "export default function App(){",
      '  const version = client.state("before");',
      '  const tables = [{id: "main", rows: [{id: "a", label: "A"}]}];',
      '  return <div><button on:click={() => version.set("after")}>update</button>',
      "    <Slot version={version()}>",
      "      {tables.map((table) => <table key={table.id}>",
      "        <tr><td>before</td></tr>",
      "        {table.rows.map((row) => <tr key={row.id}><td>{row.label}</td></tr>)}",
      "        <OpaqueRow />",
      "        <tr><td>after</td></tr>",
      "      </table>)}",
      "    </Slot>",
      "  </div>;",
      "}",
    ].join("\n");
    const result = await compile(source, {
      filename: "repeated-structural-site.tsx",
      renderTarget: "resume",
    });

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      default: Component<Record<string, never>>;
      opaqueConstructions: number;
      lastChildRead: string;
    }>(result.code);

    await withMountedApp(generated.default, async (target, application) => {
      await application.settled();
      const originalRows = Array.from(target.querySelectorAll("table tr"));

      expect(generated.lastChildRead).toBe("before");
      expect(target.querySelector("section > p")?.textContent).toBe("before");
      expect(originalRows.map((row) => row.textContent)).toEqual([
        "before",
        "A",
        "opaque",
        "after",
      ]);
      expect(generated.opaqueConstructions).toBe(1);

      target.querySelector("button")!.click();
      await application.settled();
      const rows = Array.from(target.querySelectorAll("table tr"));

      expect(generated.lastChildRead).toBe("after");
      expect(target.querySelector("section > p")?.textContent).toBe("after");
      expect(rows).toHaveLength(4);
      expect(rows.every((row, index) => row === originalRows[index])).toBe(true);
      expect(generated.opaqueConstructions).toBe(1);
    });
  });

  test("uses only component-owned local table projections to select table context", async () => {
    const cases = [
      {
        filename: "table-slot-projected/+page.tsx",
        accepted: true,
        rowMarkers: [],
        source: [
          'import { AsyncBoundary } from "hesperia";',
          "async function LateRow() { return <tr><td>late</td></tr>; }",
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "export default function App() {",
          "  return <section><TableSlot>",
          "    <tr><td>row</td></tr>",
          "    <AsyncBoundary fallback={<tr><td>loading</td></tr>}>",
          "      <LateRow />",
          "    </AsyncBoundary>",
          "  </TableSlot></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-wrong-root/+page.tsx",
        accepted: false,
        rowMarkers: ["<tr>"],
        source: [
          "function SectionSlot(props) {",
          "  const children = props.children();",
          "  return <section>{children}</section>;",
          "}",
          "export default function App() {",
          "  return <section><SectionSlot><tr><td>row</td></tr></SectionSlot></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-reassigned/+page.tsx",
        accepted: false,
        rowMarkers: ["<tr>"],
        source: [
          "function TableSlot(props) {",
          "  let children = props.children();",
          "  children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "export default function App() {",
          "  return <section><TableSlot><tr><td>row</td></tr></TableSlot></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-escaped/+page.tsx",
        accepted: false,
        rowMarkers: ["<tr>"],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "const Alias = TableSlot;",
          "export default function App() {",
          "  return <section><Alias><tr><td>row</td></tr></Alias></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-shadowed/+page.tsx",
        accepted: false,
        rowMarkers: ["<tr>"],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "export default function App() {",
          "  function TableSlot(props) {",
          "    const children = props.children();",
          "    return <section>{children}</section>;",
          "  }",
          "  return <section><TableSlot><tr><td>row</td></tr></TableSlot></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-arrow-component/+page.tsx",
        accepted: true,
        rowMarkers: [],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "const App = () => <section><TableSlot><tr><td>arrow component</td></tr></TableSlot></section>;",
          "export default App;",
        ].join("\n"),
      },
      {
        filename: "table-slot-event-handler/+page.tsx",
        accepted: false,
        rowMarkers: ["<tr>"],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "function onClick() {",
          "  return <section><TableSlot><tr><td>event result</td></tr></TableSlot></section>;",
          "}",
          "export default function App() { return <button on:click={onClick}>open</button>; }",
        ].join("\n"),
      },
      {
        filename: "table-slot-explicit-children/+page.tsx",
        accepted: false,
        rowMarkers: ['<tr id="override">', '<tr id="authored">'],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "export default function App() {",
          '  return <section><TableSlot children={<tr id="override"><td>override</td></tr>}>',
          '    <tr id="authored"><td>authored</td></tr>',
          "  </TableSlot></section>;",
          "}",
        ].join("\n"),
      },
      {
        filename: "table-slot-mixed-parents/+page.tsx",
        accepted: false,
        rowMarkers: ['<tr id="safe-parent">', '<tr id="invalid-parent">'],
        source: [
          "function TableSlot(props) {",
          "  const children = props.children();",
          "  return <table>{children}</table>;",
          "}",
          "export default function App() {",
          '  return <><main><TableSlot><tr id="safe-parent"><td>safe</td></tr></TableSlot></main>',
          '    <select><TableSlot><tr id="invalid-parent"><td>invalid</td></tr></TableSlot></select></>;',
          "}",
        ].join("\n"),
      },
    ];

    for (const sample of cases) {
      const result = await compile(sample.source, { filename: sample.filename });

      if (sample.accepted) {
        expect(result.diagnostics).toEqual([]);
        expect(result.code).not.toBe("");

        continue;
      }

      expect(result.code).toBe("");
      const contextDiagnosticStarts = result.diagnostics
        .filter((item) => item.code === "HES-HTML-CONTEXT")
        .map((item) => item.span?.start);

      for (const marker of sample.rowMarkers)
        expect(contextDiagnosticStarts).toContain(sample.source.indexOf(marker));
    }
  });

  test("HTML template contents accept direct rows only in a row-only sequence", async () => {
    const row = "<tr><td>cell</td></tr>";
    const valid = "<template><template>" + row + " " + row + "</template></template>";

    for (const renderTarget of [undefined, "server", "resume"] as const) {
      const result = await compile("export default function App(){return " + valid + ";}", {
        filename: "template-rows.tsx",
        renderTarget,
      });

      expect(result.diagnostics).toEqual([]);
      expect(result.code).not.toBe("");
    }

    for (const invalid of [
      "<div>" + row + "</div>",
      "<template><div />" + row + "</template>",
      "<template>" + row + "<div /></template>",
      "<template><tr><div /></tr></template>",
      "<template><td>cell</td></template>",
    ]) {
      const result = await compile("export default function App(){return " + invalid + ";}", {
        filename: "invalid-template-rows.tsx",
      });

      expect(result.code).toBe("");
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: "HES-HTML-CONTEXT" }),
      );
    }
  });

  test("rejects a static nonsection table child at the table span", async () => {
    const source = "export default function App(){ return <table><div>invalid</div></table>; }";
    const result = await compile(source, { filename: "invalid-table-child.tsx" });
    const diagnostic = result.diagnostics.find((item) => item.code === "HES-HTML-CONTEXT");
    const start = source.indexOf("<table");
    const end = source.indexOf("</table>") + "</table>".length;

    expect(result.code).toBe("");
    expect(diagnostic).toMatchObject({
      severity: "error",
      code: "HES-HTML-CONTEXT",
      span: { start, end },
    });
  });

  test("keeps adjacent invalid table ranges separate across type erasure", async () => {
    const source =
      "export default function App(x: number){\r\n  return <main><table><div>x</div></table><table><div>y</div></table></main>; }";
    const result = await compile(source, { filename: "ranges.tsx" });
    const problems = result.diagnostics.filter((item) => item.code === "HES-HTML-CONTEXT");

    expect(result.code).toBe("");
    expect(problems).toHaveLength(2);
    expect(problems.map(({ span }) => source.slice(span!.start, span!.end))).toStrictEqual([
      "<table><div>x</div></table>",
      "<table><div>y</div></table>",
    ]);
  });

  test("accepts scalar textarea content and rejects nested native elements", async () => {
    const scalar = await compile(
      "export function App() { return <textarea>{<>seed {3}{null}</>}</textarea>; }",
      { filename: "textarea.tsx" },
    );

    expect(scalar.diagnostics).toEqual([]);
    expect(scalar.code).not.toBe("");

    const nested = await compile(
      "export function App() { return <textarea><span>nested</span></textarea>; }",
      { filename: "textarea-nested.tsx" },
    );

    expect(nested.code).toBe("");
    expect(nested.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);
  });

  test("accepts parser-safe paragraph markup", async () => {
    const result = await compile(
      "export function EmptyState() { return <p>No todos found.</p>; }",
      {
        filename: "paragraph.tsx",
      },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('"p"');
  });

  test("accepts paragraph phrasing children and HTML void elements", async () => {
    const result = await compile(
      'export function EmptyState() { return <p><strong>No todos</strong><br /><img alt="empty" /> found.</p>; }',
      { filename: "paragraph-phrasing.tsx" },
    );

    expect(result.diagnostics).toEqual([]);
  });

  test("rejects paragraph content that the browser reparses outside the paragraph", async () => {
    const result = await compile(
      "export function InvalidParagraph() { return <p><div>not valid</div></p>; }",
      { filename: "invalid-paragraph.tsx" },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);
  });

  test("rejects a paragraph nested directly in a paragraph", async () => {
    const result = await compile(
      "export function InvalidParagraph() { return <p><p>nested</p></p>; }",
      {
        filename: "nested-paragraph.tsx",
      },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);
  });

  test("canonical meaning is stable when only formatting changes", async () => {
    const a = await compile("export function App(){return <button>go</button>}", {
      filename: "app.tsx",
    });

    const b = await compile(
      "// comment\nexport function App() {\n  return <button>go</button>;\n}",
      {
        filename: "app.tsx",
      },
    );

    expect(a.semanticHash).toBe(b.semanticHash);
  });

  test("resolves shadowed names and keeps bound meaning stable across alpha renames", async () => {
    const first = await compile(
      "const value = 1; export default function App(value){ const inner = value; return <button>{inner}</button>; }",
      { filename: "bindings.tsx" },
    );

    const renamed = await compile(
      "const outer = 1; export default function App(input){ const nested = input; return <button>{nested}</button>; }",
      { filename: "bindings.tsx" },
    );

    expect(first.diagnostics).toEqual([]);

    expect(renamed.diagnostics).toEqual([]);

    expect(first.semanticHash).toBe(renamed.semanticHash);

    const element = first.ir.body.find((item) => item.kind === "export");

    expect(JSON.stringify(element)).toContain("referenceId");
  });

  test("resolves imported aliases and nested list captures without using source offsets", async () => {
    const result = await compile(
      `import * as api from "hesperia/client";
export default function App(){
  const prefix = api.state("item");
  const rows = api.state([{id: "a", label: "A"}]);
  return <ul>{rows().map((row) => <li key={row.id}>{prefix()}:{row.label}</li>)}</ul>;
}`,
      { filename: "captures.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const encoded = JSON.stringify(result.ir);

    expect(encoded).toContain('"referenceId":"m/b');

    expect(result.code).toContain("scope.row().label");

    expect(result.debug.spans.n000000).toBeDefined();
  });

  test.each([
    ["export const first = 1;", "export const second = 1;"],
    ["export function first(){return 1;}", "export function second(){return 1;}"],
    ["export const {key: first} = {key: 1};", "export const {key: second} = {key: 1};"],
  ])("public export renames change semantic identity: %s", async (first, second) => {
    const a = await compile(first);

    const b = await compile(second);

    expect(a.diagnostics).toStrictEqual([]);

    expect(b.diagnostics).toStrictEqual([]);

    expect(a.semanticHash).not.toBe(b.semanticHash);
  });

  test("local import aliases preserve semantic identity", async () => {
    const a = await compile('import {value as first} from "source"; export const output = first;');

    const b = await compile(
      'import {value as second} from "source"; export const output = second;',
    );

    expect(a.diagnostics).toStrictEqual([]);

    expect(b.diagnostics).toStrictEqual([]);

    expect(a.semanticHash).toBe(b.semanticHash);
  });

  test("local export aliases hash by binding identity and public name", async () => {
    const a = await compile("const value = 1; export { value as answer };");

    const b = await compile("const renamed = 1; export { renamed as answer };");

    const c = await compile("const value = 1; export { value as result };");

    expect(a.diagnostics).toStrictEqual([]);

    expect(b.diagnostics).toStrictEqual([]);

    expect(c.diagnostics).toStrictEqual([]);

    expect(a.semanticHash).toBe(b.semanticHash);

    expect(a.semanticHash).not.toBe(c.semanticHash);
  }, 30000);

  test("reports destructured declarations and only public export names in module semantics", async () => {
    const result = await compile(
      `const local = 0;
export const { value: first } = { value: 1 };
export const [second] = [2];
export default function App(){ return <span />; }`,
      { filename: "module-semantics.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect([...result.semantics.declarations]).toEqual(["local", "first", "second", "App"]);

    expect([...result.semantics.exports]).toEqual(["first", "second", "default"]);
  });

  test("arrow locals and computed object keys resolve to their lexical bindings", async () => {
    const a = await compile(
      'export const create = () => { const key = "result"; const value = 1; return {[key]: value}; };',
    );

    const b = await compile(
      'export const create = () => { const property = "result"; const output = 1; return {[property]: output}; };',
    );

    expect(a.diagnostics).toStrictEqual([]);

    expect(b.diagnostics).toStrictEqual([]);

    expect(a.semanticHash).toBe(b.semanticHash);

    expect(JSON.stringify(a.ir)).not.toContain("unresolved/key");

    expect(JSON.stringify(a.ir)).not.toContain("unresolved/value");

    const generated = await importGenerated<{ create(): { result: number } }>(a.code);

    expect(generated.create()).toStrictEqual({ result: 1 });
  });

  test("preserves optional member and call short-circuiting in generated JavaScript", async () => {
    const result = await compile(
      `export const read = (value) => value?.nested?.value ?? "fallback";
export const invoke = (value) => value?.run?.(3) ?? "fallback";`,
      { filename: "optional-chain.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      read(value: unknown): unknown;

      invoke(value: unknown): unknown;
    }>(result.code);

    expect(generated.read(null)).toBe("fallback");

    expect(generated.read({ nested: null })).toBe("fallback");

    expect(generated.read({ nested: { value: 4 } })).toBe(4);

    expect(generated.invoke(undefined)).toBe("fallback");

    expect(generated.invoke({ run: () => undefined })).toBe("fallback");

    expect(generated.invoke({ run: (value: number) => value + 1 })).toBe(4);
  });

  test("compiled object spreads preserve order and native own-property copying", async () => {
    const result = await compile(
      'export const merge = (source) => ({ before: "initial", ...source, after: "final" });',
    );

    expect(result.diagnostics).toStrictEqual([]);

    const generated = await importGenerated<{
      merge(source: unknown): Record<PropertyKey, unknown>;
    }>(result.code);

    const symbol = Symbol("copied");

    let reads = 0;

    const input = Object.create({ inherited: "not copied" });

    Object.defineProperties(input, {
      before: {
        enumerable: true,
        get: () => {
          reads++;

          return "spread";
        },
      },
      after: { enumerable: true, value: "overwritten" },
      hidden: { enumerable: false, value: "not copied" },
    });

    Object.defineProperty(input, "__proto__", { enumerable: true, value: "plain data" });

    Object.defineProperty(input, symbol, { enumerable: true, value: 3 });

    const merged = generated.merge(input);

    expect(merged.before).toBe("spread");

    expect(merged.after).toBe("final");

    expect(merged[symbol]).toBe(3);

    expect(reads).toBe(1);

    expect(Object.hasOwn(merged, "hidden")).toBe(false);

    expect(Object.hasOwn(merged, "inherited")).toBe(false);

    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);

    expect(Object.hasOwn(merged, "__proto__")).toBe(true);

    expect(merged.__proto__).toBe("plain data");

    expect(generated.merge(null)).toStrictEqual({ before: "initial", after: "final" });
  });

  test("preserves ordinary functions, object methods, and accessor descriptors", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "object-methods.ts"), "utf8"),
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      object: {
        value: number;

        method(first: number, second: number): number;

        doubled: number;
      };

      make(value: number): string;
    }>(result.code);

    expect(generated.object.method(2, 3)).toBe(11);

    expect(generated.object.method.call({ value: 1 }, 2, 3)).toBe(8);

    expect(generated.object.doubled).toBe(8);

    generated.object.doubled = 9;

    expect(generated.object.value).toBe(4);

    expect(generated.make(7)).toBe("local7");

    const descriptor = Object.getOwnPropertyDescriptor(generated.object, "doubled");

    expect(descriptor?.get).toBeTypeOf("function");

    expect(descriptor?.set).toBeTypeOf("function");
  });

  test("distinguishes method, ordinary function, and arrow semantic identities", async () => {
    const method = await compile("export const value = { run() { return 1; } };");

    const functionProperty = await compile(
      "export const value = { run: function() { return 1; } };",
    );

    const arrowProperty = await compile("export const value = { run: () => 1 };");

    expect(method.diagnostics).toEqual([]);

    expect(functionProperty.diagnostics).toEqual([]);

    expect(arrowProperty.diagnostics).toEqual([]);

    expect(method.semanticHash).not.toBe(functionProperty.semanticHash);

    expect(method.semanticHash).not.toBe(arrowProperty.semanticHash);

    expect(functionProperty.semanticHash).not.toBe(arrowProperty.semanticHash);
  });

  test("gives nested lexical blocks distinct binding identities", async () => {
    const result = await compile(
      "export default function App(){ const value = 1; { const value = 2; console.log(value); } return <span>{value}</span>; }",
      { filename: "shadow-block.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const encoded = JSON.stringify(result.ir);

    expect((encoded.match(/bindingId/g) ?? []).length).toBeGreaterThanOrEqual(3);

    expect((encoded.match(/referenceId/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  test("lowers an arrow component and preserves lazy props", async () => {
    const result = await compile(
      'const Child = (props) => <span>{props.label}</span>; export function App(){ return <Child label="x" />; }',
      { filename: "arrow.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("defineComponent");

    expect(result.code).toContain("component");
  });

  test("emits native defaults for named, arrow, and function-expression components", async () => {
    const result = await compile(
      `
import { state } from "hesperia/client";
export function Named(props: { label?: string } = {}) { return <span>{props.label ?? "named"}</span>; }
export const Arrow = (props: { label?: string } = {}) => <span>{props.label ?? "arrow"}</span>;
export const Expression = function Expression(props: { label?: string } = {}) { return <span>{props.label ?? "expression"}</span>; };
export function Marker(value = state(1)) { return <span>{typeof value === "function" ? value() : value}</span>; }
`,
      { filename: "component-defaults.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("createClient(owner).state(1)");

    const generated = await importGenerated<{
      Named: Component<{ label?: string }>;
      Arrow: Component<{ label?: string }>;
      Expression: Component<{ label?: string }>;
    }>(result.code);

    for (const [component, expected] of [
      [generated.Named, "named"],
      [generated.Arrow, "arrow"],
      [generated.Expression, "expression"],
    ] as const) {
      const window = new Window();

      const target = window.document.createElement("div") as unknown as Element;

      const application = mount(target, component, {});

      await application.settled();

      expect(target.textContent).toBe(expected);

      application.dispose();
    }
  });

  test("preserves authored component parameter bindings when names collide with runtime locals", async () => {
    const result = await compile(
      "export default function App(owner){ return <span>{owner.value()}</span>; }",
      { filename: "component-parameter.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<{ value: string }> }>(result.code);

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, { value: "authored" });

    await application.settled();

    expect(target.textContent).toBe("authored");

    application.dispose();
  });

  test("keeps component self references and reactive defaults available during parameter initialization", async () => {
    const result = await compile(
      `import { state } from "hesperia/client";
export function Named(props = {}, count = state(1)) { return <button on:click={() => count.set(count() + 1)}>{count()}</button>; }
export const Arrow = (props = {}, count = state(1)) => <button on:click={() => count.set(count() + 1)}>{count()}</button>;
export const Expression = function Self(props = {}, count = state(1), self = Self) { return <button on:click={() => count.set(count() + 1)}>{self === Self ? count() : "wrong"}</button>; };`,
      { filename: "component-default-ownership.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<Record<string, Component<Record<string, never>>>>(
      result.code,
    );

    for (const name of ["Named", "Arrow", "Expression"]) {
      const window = new Window();

      const target = window.document.createElement("div");

      const application = mount(target as unknown as Element, generated[name]!, {});

      try {
        await application.settled();

        const button = target.querySelector("button")!;

        expect(button.textContent).toBe("1");

        button.click();

        await application.settled();

        expect(target.querySelector("button")).toBe(button);

        expect(button.textContent).toBe("2");
      } finally {
        application.dispose();
      }
    }
  });

  test("lowers named client aliases through one owner-bound capability and preserves mixed imports", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "named-client-aliases.tsx"), "utf8"),
      { filename: "named-client-aliases.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('import { mount as preservedMount } from "hesperia"');

    expect(result.code).not.toContain('from "hesperia/client"');

    expect(result.code).toContain("__client.state(1)");

    expect(result.code).toContain("__client.derived(() => {\n\t\treturn value() * 2;\n\t})");

    expect(result.code).toContain("__client.effect(() =>");

    expect(result.code).toContain("__client.cleanup(() => {}");

    expect(result.code).toContain("__client.bind()");

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    const button = target.querySelector("button") as unknown as HTMLButtonElement;

    expect(button.textContent).toBe("2");

    button.click();

    await application.settled();

    expect(button.textContent).toBe("4");

    application.dispose();
  });

  test("does not recreate a named client alias when a component parameter shadows its import", async () => {
    const result = await compile(
      `import { state as makeState } from "hesperia/client";
export default function App(makeState){ return <span>{makeState.value()}</span>; }`,
      { filename: "shadowed-client-alias.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).not.toContain("const makeState = __client.state");

    const generated = await importGenerated<{ default: Component<{ value: string }> }>(result.code);

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, { value: "shadow" });

    await application.settled();

    expect(target.textContent).toBe("shadow");

    application.dispose();
  });

  test("keeps body-local client shadowing lexical while lowering the imported binding by ID", async () => {
    const result = await compile(
      `import { state } from "hesperia/client";
export default function App(){
  const value = state(1);
  const local = () => { const state = () => "local"; return state(); };
  return <span>{value()}:{local()}</span>;
}`,
      { filename: "body-local-client-shadow.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("__client.state(1)");

    expect(result.code).not.toContain("__client.state()");

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.textContent).toBe("1:local");

    application.dispose();
  });

  test("classifies native handles and aliases as components while retaining ordinary ternaries", async () => {
    const component = await compile(
      `export default function App(){
  const content = <main>handle</main>;
  const alias = content;
  return alias;
}`,
      { filename: "local-native-handle.tsx" },
    );

    expect(component.diagnostics).toEqual([]);

    expect(component.code).toContain("defineComponent");

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      component.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.textContent).toBe("handle");

    application.dispose();

    const values = await compile(
      `export const choose = (show) => show ? "yes" : "no";
export function pick(show){ return show ? "yes" : "no"; }`,
      { filename: "ordinary-ternaries.tsx" },
    );

    expect(values.diagnostics).toEqual([]);

    expect(values.code).not.toContain("defineComponent");

    const valueModule = await importGenerated<{
      choose: (show: boolean) => string;
      pick: (show: boolean) => string;
    }>(values.code);

    expect(valueModule.choose(true)).toBe("yes");

    expect(valueModule.choose(false)).toBe("no");

    expect(valueModule.pick(true)).toBe("yes");

    expect(valueModule.pick(false)).toBe("no");
  });

  test("preserves side-effect imports while lowering marker imports", async () => {
    const result = await compile(
      `import "side-effect";
import { state as makeState } from "hesperia/client";
export function App(){ const value = makeState(1); return <span>{value()}</span>; }`,
      { filename: "side-effect-import.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('import "side-effect";');

    expect(result.code).not.toContain('from "hesperia/client"');
  });

  test("retains destructured keyed list bindings in the stable native row factory", async () => {
    const result = await compile(
      'export default function App(){ const rows = [{ id: "a", label: "A" }]; return <ul>{rows.map(({ id, label }) => <li key={id}>{label}</li>)}</ul>; }',
      { filename: "destructured-list.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.textContent).toBe("A");

    application.dispose();
  });

  test("compiles and mounts a keyed list from a block-bodied single-return callback", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "block-keyed-list.tsx"), "utf8"),
      { filename: "block-keyed-list.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    try {
      await application.settled();

      expect(target.querySelectorAll("li")).toHaveLength(2);

      expect(target.textContent).toBe("AlphaBeta");
    } finally {
      application.dispose();

      await window.happyDOM.close();
    }
  });

  test("captures fallback expressions in destructured keyed list defaults", async () => {
    const result = await compile(
      'export default function App(){ const fallback = "fallback"; const rows = [{ id: "a" }]; return <ul>{rows.map(({ id, label = fallback }) => <li key={id}>{label}</li>)}</ul>; }',
      { filename: "default-list.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.textContent).toBe("fallback");

    application.dispose();
  });

  test("keeps nested keyed list factories distinct and executable", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "nested-lists.tsx"), "utf8"),
      { filename: "nested-lists.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    const group = target.querySelector('li[data-group="G"]')!;

    const item = group.querySelector('span[data-item="i"]')!;

    expect(group.textContent).toBe("G:LG:J");

    (target.querySelector("#update") as unknown as HTMLButtonElement).click();

    await application.settled();

    const updatedGroup = target.querySelector('li[data-group="G2"]')!;

    expect(updatedGroup).toBe(group);

    expect(updatedGroup.textContent).toBe("G2:L2G2:J2");

    expect(updatedGroup.querySelector('span[data-item="i"]')).toBe(item);

    (target.querySelector("#reorder") as unknown as HTMLButtonElement).click();

    await application.settled();

    const reorderedGroup = target.querySelector('li[data-group="G3"]')!;

    expect(reorderedGroup).toBe(group);

    expect(reorderedGroup.textContent).toBe("G3:J3G3:L3");

    expect(reorderedGroup.querySelector('span[data-item="i"]')).toBe(item);

    application.dispose();
  });

  test("preserves template content with live component and list values", async () => {
    const result = await compile(
      [
        'import * as client from "hesperia/client";',
        "export default function App() {",
        '  const prefix = client.state("P");',
        '  const rows = client.state([{ id: "a", label: "A" }]);',
        "  return <>",
        "    {rows().map(({ id, label }) => <template key={id}><span>{prefix()}{label}</span></template>)}",
        '    <button id="update-prefix" on:click={() => prefix.set("Q")}>prefix</button>',
        '    <button id="update-label" on:click={() => rows.set([{ id: "a", label: "B" }])}>label</button>',
        "  </>;",
        "}",
      ].join("\n"),
      { filename: "template-content.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );
    const window = new Window();
    let application: ReturnType<typeof mount> | undefined;

    try {
      const target = window.document.createElement("div");

      application = mount(target as unknown as Element, generated.default, {});
      await application.settled();

      const template = target.querySelector("template");

      if (!template) throw new Error("The template node was not created");

      const span = template.content.querySelector("span");

      if (!span) throw new Error("The template span was not created");

      expect(span.textContent).toBe("PA");

      const updatePrefix = Array.from(target.querySelectorAll("button")).find(
        (button) => button.id === "update-prefix",
      );

      if (!updatePrefix) throw new Error("The prefix update button was not created");

      updatePrefix.click();
      await application.settled();

      const templateAfterPrefixUpdate = target.querySelector("template");

      if (!templateAfterPrefixUpdate)
        throw new Error("The template node was removed after the prefix update");

      const spanAfterPrefixUpdate = templateAfterPrefixUpdate.content.querySelector("span");

      if (!spanAfterPrefixUpdate)
        throw new Error("The template span was removed after the prefix update");

      expect(templateAfterPrefixUpdate).toBe(template);
      expect(spanAfterPrefixUpdate).toBe(span);
      expect(span.textContent).toBe("QA");

      const updateLabel = Array.from(target.querySelectorAll("button")).find(
        (button) => button.id === "update-label",
      );

      if (!updateLabel) throw new Error("The label update button was not created");

      updateLabel.click();
      await application.settled();

      const templateAfterLabelUpdate = target.querySelector("template");

      if (!templateAfterLabelUpdate)
        throw new Error("The template node was removed after the label update");

      const spanAfterLabelUpdate = templateAfterLabelUpdate.content.querySelector("span");

      if (!spanAfterLabelUpdate)
        throw new Error("The template span was removed after the label update");

      expect(templateAfterLabelUpdate).toBe(template);
      expect(spanAfterLabelUpdate).toBe(span);
      expect(span.textContent).toBe("QB");
    } finally {
      try {
        if (application) await application.dispose();
      } finally {
        await window.happyDOM.close();
      }
    }
  });

  test("keeps shadowed outer and inner keyed-list bindings distinct", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "shadowed-nested-lists.tsx"), "utf8"),
      { filename: "shadowed-nested-lists.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.textContent).toBe("L1L2");

    application.dispose();
  });

  test("serializes hoisted list captures by binding and keeps alpha-renamed meaning stable", async () => {
    const source = `export default function App(){
  const groups = [{ id: "g", items: [{ id: "i", label: "L" }] }];
  return <ul>{groups.map((group) => <li key={group.id}>{group.items.map((item) => <span key={item.id}>{group.label}:{item.label}</span>)}</li>)}</ul>;
}`;
    const alias = `export default function App(){
  const collections = [{ id: "g", items: [{ id: "i", label: "L" }] }];
  return <ul>{collections.map((bucket) => <li key={bucket.id}>{bucket.items.map((entry) => <span key={entry.id}>{bucket.label}:{entry.label}</span>)}</li>)}</ul>;
}`;
    const options = { filename: "list-captures.tsx" };
    const first = await compile(source, options);
    const renamed = await compile(alias, options);

    expect(first.diagnostics).toEqual([]);
    expect(renamed.diagnostics).toEqual([]);
    expect(first.semanticHash).toBe(renamed.semanticHash);
    expect(encodeCanonicalModule(first.ir)).toBe(encodeCanonicalModule(renamed.ir));

    function lists(ir: typeof first.ir) {
      const entry = ir.body[0];

      if (entry?.kind !== "export" || entry.declaration.kind !== "function")
        throw new Error("Expected the exported list component");

      const statement = entry.declaration.body.body[1];

      if (statement?.kind !== "return" || statement.argument?.kind !== "element")
        throw new Error("Expected the component to return a list host");

      const outer = statement.argument.children[0];

      if (outer?.kind !== "list" || outer.body.kind !== "element")
        throw new Error("Expected the group list");

      const inner = outer.body.children[0];

      if (inner?.kind !== "list") throw new Error("Expected the nested item list");

      return { outer, inner };
    }

    for (const [input, result, group, item] of [
      [source, first, "group", "item"],
      [alias, renamed, "bucket", "entry"],
    ] as const) {
      const normalized = analyzeModule(input, options).normalized!.code;
      const { outer, inner } = lists(result.ir);

      function capture(bindingId: string, name: string) {
        const marker = normalized.indexOf(".map((" + name + ")");

        expect(marker).toBeGreaterThanOrEqual(0);

        const start = marker + ".map((".length;

        return { bindingId, name, bindingSpan: { start, end: start + name.length } };
      }

      const parent = capture("m/f1/l1/b0", group);

      expect(outer.captures).toStrictEqual([parent]);
      expect(inner.captures).toStrictEqual([parent, capture("m/f1/l1/l1/b0", item)]);
    }

    const moved = structuredClone(first.ir);
    const binding = lists(moved).outer.captures[0]!;

    expect(Reflect.set(binding.bindingSpan, "start", binding.bindingSpan.start + 1)).toBe(true);
    expect(encodeCanonicalModule(moved)).toBe(encodeCanonicalModule(first.ir));
    expect(compileResultFingerprint({ ...first, ir: moved })).not.toBe(
      compileResultFingerprint(first),
    );

    const baseline = analyzeModule(source, options);

    for (const changed of [
      source.replace("group.label", "item.label"),
      source.replace("item.label", "item.name"),
      source.replace("key={item.id}", "key={item.label}"),
    ]) {
      const analysis = analyzeModule(changed, options);

      expect(analysis.result.diagnostics).toEqual([]);
      expect(analysis.result.semanticHash).not.toBe(baseline.result.semanticHash);
    }

    expect(first.code).toContain("groups.map((group)");

    expect(first.code).toContain("scope.group().items.map((item)");
  });

  test("composes generated and final Oxc source maps back to authored TSX", async () => {
    const result = await compile("export function App(){ return <button>go</button>; }", {
      filename: "mapped.tsx",
    });

    const map = result.map as { readonly sources?: readonly string[]; readonly mappings?: string };

    expect(map.sources).toEqual(["mapped.tsx"]);

    expect(typeof map.mappings).toBe("string");
  });

  test("reports TypeScript 7 diagnostics from a virtual module", async () => {
    const result = await checkVirtualModule({
      filename: "checker.ts",
      source: "const value: string = 1;",
    });

    expect(
      result.diagnostics.some((item) => item.code === "TS2322" && item.severity === "error"),
    ).toBe(true);
  });

  test("checks JSX through native element views and maps errors to authored offsets", async () => {
    const source = 'const input = <input aria-label="Name" />; input.focus(); input.nonexistent();';

    const result = await checkProjectModules([{ filename: "native.tsx", source }]);

    const diagnostic = result.diagnostics.find((item) => item.code === "TS2339");

    expect(diagnostic?.message).toContain("HTMLInputElement");

    expect(diagnostic?.span).toEqual({
      start: source.indexOf("nonexistent"),
      end: source.indexOf("nonexistent") + "nonexistent".length,
    });
  });

  test("checks a component body and caller binding in one project view", async () => {
    const source = `import { type Component } from "hesperia";
import * as client from "hesperia/client";
type Output = { focus(): void };
function Child(props: Component.Props<{ bind: Output }>) {
  const input = <input />;
  client.effect(() => props.bind.set({ focus: () => input.focus() }));
  return <label>{input}</label>;
}
export function App() {
  const binding = client.bind<Output>();
  return <Child bind={binding} />;
}`;

    expect(
      (await checkProjectModules([{ filename: "component.tsx", source }])).diagnostics,
    ).toEqual([]);
  });

  test("preserves authored inline JSX spacing around dynamic children", async () => {
    const result = await compile(
      "export default function App(){ const count = 1; return <button>Count: {count}</button>; }",
      { filename: "spacing.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('"Count: "');
  });

  test("ignores JSX boundary indentation while keeping spaces beside inline children", async () => {
    const result = await compile(
      [
        "export default function App() {",
        "  const count = 1;",
        "  return <main>",
        "    <button>  ",
        "      First",
        "    </button>",
        "    <span>Count: {count} items</span>",
        "  </main>;",
        "}",
      ].join("\r\n"),
      { filename: "fragment-spacing.tsx" },
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain('"First"');
    expect(result.code).toContain('"Count: "');
    expect(result.code).toContain('" items"');
  });

  test("lowers component conditionals through a stable structural region slot", async () => {
    const result = await compile(
      'import * as client from "hesperia/client"; function A(){ return <i />; } function B(){ return <b />; } export default function App(){ const show = client.state(true); return <main>{show() ? <A /> : <B />}</main>; }',
      { filename: "conditional.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const slots = [...result.code.matchAll(/"conditional:([^"]+)"/gu)].map((match) => match[1]);

    expect(slots).toHaveLength(3);

    expect(new Set(slots).size).toBe(1);

    expect(result.code).toContain("componentItem");
  });

  test("lowers native conditionals and keyed lists through stable factories", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "native-structures.tsx"), "utf8"),
      { filename: "native-structures.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("nativeItem");

    const slots = [...result.code.matchAll(/region\(owner, "([^"]+)"/gu)].map((match) => match[1]!);

    expect(slots).toHaveLength(2);

    expect(slots[0]).toStartWith("conditional:");

    expect(slots[1]).toStartWith("list:");

    expect(slots[0]!.split(":")[1]).not.toBe(slots[1]!.split(":")[1]);

    expect(result.code).toContain("scope.row().label");

    expect(result.code).toContain("row.id");
  });

  test("lowers JSX fragments as multi-node native render values", async () => {
    const result = await compile(
      "export default function App(){ return <><input /><span>ready</span></>; }",
      { filename: "fragment.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("return [");

    expect((result.code.match(/element/g) ?? []).length).toBeGreaterThanOrEqual(2);

    expect(result.code).toContain('"input"');

    expect(result.code).toContain('"span"');
  });

  test("creates nested SVG, foreignObject, and MathML descendants in their authored namespaces", async () => {
    const markup =
      `<svg><title>Graphic</title><a><circle></circle></a><math><mi></mi></math><foreignObject><math><mi></mi></math><div><span></span><math><mi></mi></math></div></foreignObject><desc><em></em></desc></svg>` +
      `<math><mrow><svg><circle></circle></svg></mrow><mtext><math><mrow></mrow></math></mtext><mi><span></span><math><mrow></mrow></math></mi><mo><mglyph></mglyph></mo><annotation-xml encoding="text/html"><div></div></annotation-xml><annotation-xml><svg><circle></circle></svg></annotation-xml></math>`;

    const result = await compile(`export default function App(){ return <>${markup}</>; }`, {
      filename: "namespaces.tsx",
    });

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    const svg = target.querySelector("svg")!;

    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svg.querySelector("title")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svg.querySelector("title")?.textContent).toBe("Graphic");

    expect(svg.querySelector("a")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svg.querySelector("circle")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svg.querySelector("foreignObject")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svg.querySelector("foreignObject div")?.namespaceURI).toBe(
      "http://www.w3.org/1999/xhtml",
    );

    expect(svg.querySelector("foreignObject div math")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(svg.querySelector("foreignObject > math")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(svg.querySelector("desc em")?.namespaceURI).toBe("http://www.w3.org/1999/xhtml");

    expect(svg.querySelector(":scope > math")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    const math = [...target.querySelectorAll("math")].find(
      (element) => element.parentElement === target,
    )!;

    expect(math.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");

    expect(math.querySelector("mrow > svg")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(math.querySelector("mi > math")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(math.querySelector("mtext > math")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(math.querySelector("mi span")?.namespaceURI).toBe("http://www.w3.org/1999/xhtml");

    expect(math.querySelector("annotation-xml div")?.namespaceURI).toBe(
      "http://www.w3.org/1999/xhtml",
    );

    expect(math.querySelector("mo mglyph")?.namespaceURI).toBe(
      "http://www.w3.org/1998/Math/MathML",
    );

    expect(math.querySelector("annotation-xml:not([encoding]) > svg")?.namespaceURI).toBe(
      "http://www.w3.org/2000/svg",
    );

    const parsed: Array<{ readonly nodeName: string; readonly namespaceURI: string | undefined }> =
      [];

    const visit = (node: { readonly childNodes?: readonly unknown[] }) => {
      for (const child of node.childNodes ?? []) {
        const element = child as { readonly nodeName?: string; readonly namespaceURI?: string };

        if (element.nodeName && element.nodeName !== "#text") {
          parsed.push({ nodeName: element.nodeName, namespaceURI: element.namespaceURI });

          visit(element as { readonly childNodes?: readonly unknown[] });
        }
      }
    };

    visit(parseFragment(markup) as { readonly childNodes?: readonly unknown[] });

    const generatedElements = [...target.querySelectorAll("*")].map((element) => ({
      nodeName: element.localName,
      namespaceURI: element.namespaceURI ?? undefined,
    }));

    expect(generatedElements).toEqual(parsed);

    application.dispose();
  });

  test("lowers HTML scalar text parents without child ranges and keeps native property order", async () => {
    const source = [
      'import * as client from "hesperia/client";',
      "export default function App(){",
      '  const titleText = client.state("document");',
      '  const styleText = client.state("body");',
      '  const textareaText = client.state("default");',
      '  const jsonText = client.state("true");',
      '  const prefix = client.state("prefix");',
      '  const child = client.state("child");',
      "  return <>",
      "    <title>{titleText()}</title>",
      '    <style>{"  body  "}</style>',
      "    <style>{styleText()}</style>",
      "    <textarea>{textareaText()}</textarea>",
      '    <script type="application/json">{"  true  "}</script>',
      '    <script type="application/json">{jsonText()}</script>',
      "    <title textContent={prefix()}>{child()}</title>",
      '    <section><div textContent="fixed">tail</div></section>',
      "    <button on:click={() => {",
      '      titleText.set("updated");',
      '      styleText.set(".updated");',
      '      textareaText.set("changed");',
      '      jsonText.set("false");',
      '      prefix.set("next");',
      '      child.set("later");',
      "    }}>update</button>",
      "  </>",
      "}",
    ].join("\n");
    const result = await compile(source, { filename: "scalar-text.tsx" });

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      default: Component<Record<string, never>>;
    }>(result.code);
    const window = new Window();
    let application: ReturnType<typeof mount> | undefined;
    const cleanupFailures: unknown[] = [];
    let hasPrimaryFailure = false;
    let primaryFailure: unknown;

    try {
      const target = window.document.createElement("div");
      const mountedApplication = mount(target as unknown as Element, generated.default, {});

      application = mountedApplication;
      await mountedApplication.settled();

      const titles = target.querySelectorAll("title");
      const styles = target.querySelectorAll("style");
      const textareas = target.querySelectorAll("textarea");
      const scripts = target.querySelectorAll("script");

      expect(titles[0]?.textContent).toBe("document");
      expect(titles[0]?.childNodes).toHaveLength(1);
      expect(titles[0]?.firstChild?.nodeType).toBe(3);
      expect(styles[0]?.textContent).toBe("  body  ");
      expect(styles[1]?.textContent).toBe("body");
      expect(textareas[0]?.textContent).toBe("default");
      expect(scripts[0]?.textContent).toBe("  true  ");
      expect(scripts[1]?.textContent).toBe("true");
      expect(titles[1]?.textContent).toBe("prefixchild");
      expect(target.querySelector("section > div")?.textContent).toBe("fixedtail");
      expect(target.querySelector("section > div")?.getAttribute("textcontent")).toBeNull();

      target.querySelector("button")?.click();
      await application.settled();

      expect(titles[0]?.textContent).toBe("updated");
      expect(styles[1]?.textContent).toBe(".updated");
      expect(textareas[0]?.textContent).toBe("changed");
      expect(scripts[1]?.textContent).toBe("false");
      expect(titles[1]?.textContent).toBe("next");
    } catch (failure) {
      hasPrimaryFailure = true;
      primaryFailure = failure;
    } finally {
      try {
        if (application) await application.dispose();
      } catch (failure) {
        cleanupFailures.push(failure);
      }

      try {
        await window.happyDOM.close();
      } catch (failure) {
        cleanupFailures.push(failure);
      }
    }

    if (hasPrimaryFailure) {
      if (cleanupFailures.length > 0)
        throw new AggregateError(
          [primaryFailure, ...cleanupFailures],
          "scalar text compiler test assertions and cleanup failed",
          { cause: primaryFailure },
        );

      throw primaryFailure;
    }

    if (cleanupFailures.length > 0)
      throw new AggregateError(cleanupFailures, "scalar text compiler test cleanup failed", {
        cause: cleanupFailures[0],
      });
  });

  test("lowers native bind attributes as raw binding endpoints", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "native-bind.tsx"), "utf8"),
      { filename: "native-bind.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("{ bind: circle }");

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      result.code,
    );

    const window = new Window();

    const target = window.document.createElement("div") as unknown as Element;

    const application = mount(target, generated.default, {});

    await application.settled();

    expect(target.querySelector("circle")?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(target.querySelector("output")?.textContent).toBe("http://www.w3.org/2000/svg");

    application.dispose();
  });

  test("resets raw fragment context after an SVG HTML integration point", async () => {
    const result = await compile(
      `import * as client from "hesperia/client";
export default function App(){ return <svg><foreignObject><div>{client.unsafeHTML(<></>, "<span></span>")}</div></foreignObject></svg>; }`,
      { filename: "raw-native-context.tsx", allowUnsafeHTML: true },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('"div", "http://www.w3.org/1999/xhtml"');
  });

  test("rejects an annotation-xml child namespace that a dynamic encoding cannot prove", async () => {
    const result = await compile(
      `export default function App(){ const encoding = getEncoding(); return <math><annotation-xml encoding={encoding}><div /></annotation-xml></math>; }`,
      { filename: "dynamic-annotation-xml.tsx" },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-HTML-CONTEXT",
        message:
          "Dynamic annotation-xml encoding cannot determine the namespace of its JSX children.",
      }),
    );
  });

  test("rejects dynamic annotation-xml encoding around a native expression child", async () => {
    const result = await compile(
      `export default function App(){ const input = <div />; const encoding = getEncoding(); return <math><annotation-xml encoding={encoding}>{input}</annotation-xml></math>; }`,
      { filename: "dynamic-annotation-expression.tsx" },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-HTML-CONTEXT" }),
    );
  });

  test("rejects unkeyed JSX at the list item returned by the callback", async () => {
    const item = "<li>{row}</li>";
    const source = `export default function App(){ const rows = [1, 2]; return <ul>{rows.map((row) => ${item})}</ul>; }`;
    const result = await compile(source, { filename: "list.tsx" });
    const start = source.indexOf(item);
    const span = { start, end: start + item.length };

    expect(result.code).toBe("");

    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "HES-KEY", severity: "error", span }),
        expect.objectContaining({ code: "HES-LIST", severity: "error", span }),
      ]),
    );
  });

  test("lowers async component bodies into the explicit owner-bound driver", async () => {
    const result = await compile(
      "async function App(){ const value = await load(); return <div>{value}</div>; }",
      { filename: "async.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("runAsyncBody");

    expect(result.code).toContain("function* ()");

    expect(result.code).toContain("yield load()");
  });

  test("resolves AsyncBoundary imports by binding and preserves ordinary same-name components", async () => {
    const result = await compile(
      await readFile(join(runtimeFixtureRoot, "async-boundary.tsx"), "utf8"),
      { filename: "async-boundary.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("awaitComponent");

    expect(result.code).toContain("asyncBoundary");

    expect(result.code).toContain("function* ()");

    expect(result.code).toContain("yield _$.awaitComponent");

    const cases = [
      {
        filename: "async-boundary-named-alias.tsx",
        source: `import { AsyncBoundary as Boundary } from "hesperia";
export default function App(){ return <Boundary fallback={<span>loading</span>}><span>named alias</span></Boundary>; }`,
        expected: "named alias",
      },
      {
        filename: "async-boundary-namespace.tsx",
        source: `import * as Hesperia from "hesperia";
export default function App(){ return <Hesperia.AsyncBoundary fallback={<span>loading</span>}><span>namespace</span></Hesperia.AsyncBoundary>; }`,
        expected: "namespace",
      },
      {
        filename: "async-boundary-local-name.tsx",
        source: `function AsyncBoundary(props){ return <span>{props.fallback()}</span>; }
export default function App(){ return <AsyncBoundary fallback="ordinary component" />; }`,
        expected: "ordinary component",
      },
      {
        filename: "async-boundary-shadowed-alias.tsx",
        source: `import { AsyncBoundary as Boundary } from "hesperia";
export default function App(){ function Boundary(props){ return <span>{props.fallback()}</span>; } return <Boundary fallback="shadowed alias" />; }`,
        expected: "shadowed alias",
      },
      {
        filename: "async-boundary-shadowed-namespace.tsx",
        source: `import * as Hesperia from "hesperia";
function LocalBoundary(props){ return <span>{props.fallback()}</span>; }
export default function App(){ const Hesperia = { AsyncBoundary: LocalBoundary }; return <Hesperia.AsyncBoundary fallback="shadowed namespace" />; }`,
        expected: "shadowed namespace",
      },
    ];

    for (const { filename, source, expected } of cases) {
      const compiled = await compile(source, { filename });

      expect(compiled.diagnostics).toEqual([]);

      const generated = await importGenerated<{
        default: Component<Record<string, never>>;
      }>(compiled.code);

      const window = new Window();
      const target = window.document.createElement("div");
      let application: ReturnType<typeof mount> | undefined;

      try {
        const mountedApplication = mount(target as unknown as Element, generated.default, {});

        application = mountedApplication;

        await mountedApplication.settled();

        expect(target.textContent).toBe(expected);
      } finally {
        application?.dispose();

        await window.happyDOM.close();
      }
    }

    const shadowedJsxFallback = await compile(
      `import { AsyncBoundary as Boundary } from "hesperia";
export default function App(){ function Boundary(){ return <span>ordinary</span>; } return <Boundary fallback={<span>unsupported prop</span>} />; }`,
      { filename: "async-boundary-shadowed-jsx-fallback.tsx" },
    );

    expect(shadowedJsxFallback.diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-EXPRESSION" }),
    );
  });

  test("compiles and imports an AsyncBoundary with an awaited fallback", async () => {
    const awaitedFallback = await compile(
      `import { AsyncBoundary } from "hesperia";
async function Loading(){ return <span>loading</span>; }
export async function App(){ return <AsyncBoundary fallback={await <Loading/>}><span>ready</span></AsyncBoundary>; }`,
      { filename: "async-boundary-awaited-fallback.tsx" },
    );

    expect(awaitedFallback.diagnostics).toEqual([]);

    const awaitedFallbackModule = await importGenerated<{ App: () => unknown }>(
      awaitedFallback.code,
    );

    expect(awaitedFallbackModule.App).toBeTypeOf("function");
  });

  test("mounts consecutive child awaits in both AsyncBoundary views", async () => {
    const directory = resolve(import.meta.dir, "../../.hesperia");
    const name = `boundary-api-${randomUUID()}.ts`;
    const apiFile = join(directory, name);

    await mkdir(directory, { recursive: true });
    await writeFile(
      apiFile,
      `import { createGraph, createQuery, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";

const detailStarted = Promise.withResolvers<void>();
const detail = Promise.withResolvers<string>();
const pending = Promise.withResolvers<string>();
const message = createQuery({
  name: "message",
  key: (key: string) => key,
  fetch: (key) => {
    if (key === "content") return pending.promise;
    detailStarted.resolve();
    return detail.promise;
  },
});
const contract = defineContract({ namespace: "boundary-waits", operations: { message } });
const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);

export const waiting = detailStarted.promise;
export function reveal(){ detail.resolve("detail"); }
export function release() { pending.resolve("done"); }
export function retire() { return graph.retire(); }
`,
    );

    let app: {
      default: Component<Record<string, never>>;
      waiting: Promise<void>;
      loadingEffects: number;
      reveal(): void;
      loadingReady: Promise<void>;
      contentReady: Promise<void>;
      release(): void;
      retire(): Promise<void>;
    };

    try {
      const compiled = await compile(
        `import { AsyncBoundary } from "hesperia";
import { effect } from "hesperia/client";
import { api } from "./${name}";
export { waiting, reveal, release, retire } from "./${name}";

const loading = Promise.withResolvers<void>();
const complete = Promise.withResolvers<void>();
export let loadingEffects = 0;
export const loadingReady = loading.promise;
export const contentReady = complete.promise;

async function Loading(){
  effect(() => { loadingEffects++; });
  return <span>loading</span>;
}
async function Detail(){
  const value = await api.message("detail");
  effect(() => loading.resolve());
  return <span>{value()}</span>;
}
async function Content(){
  const value = await api.message("content");
  return <span>{value()}</span>;
}
async function Tail(){
  effect(() => complete.resolve());
  return <span>tail</span>;
}
export async function Inner(){
  return <AsyncBoundary fallback={<>{await <Loading/>}{await <Detail/>}</>}>{await <Content/>}{await <Tail/>}</AsyncBoundary>;
}
export default function App(){
  return <AsyncBoundary fallback={<span>outer</span>}><Inner /></AsyncBoundary>;
}`,
        { filename: join(directory, "boundary-waits.tsx") },
      );

      expect(compiled.diagnostics).toEqual([]);
      expect(compiled.code.match(/bindImported\(owner, api\)/g)?.length).toBe(2);
      app = await importGenerated<typeof app>(compiled.code);
    } finally {
      await unlink(apiFile);
    }

    const failure = Promise.withResolvers<never>();
    const errors: unknown[] = [];
    const timeout = setTimeout(() => {
      failure.reject(new Error("The loading view or its content did not finish"));
    }, 10_000);

    void failure.promise.catch(() => undefined);

    try {
      await withMountedApp(
        app.default,
        async (target, application) => {
          try {
            await Promise.race([app.waiting, failure.promise]);
            await Promise.race([application.settled(), failure.promise]);
            expect(app.loadingEffects).toBe(0);
            app.reveal();
            await Promise.race([app.loadingReady, failure.promise]);
            expect(target.textContent).toBe("loadingdetail");
            expect(app.loadingEffects).toBe(1);
          } finally {
            app.reveal();
            app.release();
          }

          await Promise.race([app.contentReady, failure.promise]);
          expect(target.textContent).toBe("donetail");
        },
        (cause) => {
          errors.push(cause);
          failure.reject(cause);
        },
      );
    } finally {
      clearTimeout(timeout);
      app.reveal();
      app.release();
      await app.retire();
    }

    expect(errors).toEqual([]);
  });

  test("preserves authored bindings in the fallback and content of an AsyncBoundary", async () => {
    const result = await compile(
      `import { AsyncBoundary } from "hesperia";
import { effect } from "hesperia/client";
const activation = Promise.withResolvers<void>();
export const ready = activation.promise;
async function Child(){
  effect(() => activation.resolve());
  return <span>ready</span>;
}
export default function App(){
  const loadingOwner = "loading";
  const loadingOwner_1 = " authored";
  const contentOwner = "content";
  const contentOwner_1 = " authored";
  return <AsyncBoundary fallback={<span>{loadingOwner}{loadingOwner_1}</span>}><div><strong>{contentOwner}{contentOwner_1}</strong><Child /></div></AsyncBoundary>;
}`,
      { filename: "async-boundary-owner-name-collision.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    const generated = await importGenerated<{
      default: Component<Record<string, never>>;
      ready: Promise<void>;
    }>(result.code);

    await withMountedApp(generated.default, async (target) => {
      expect(target.textContent).toBe("loading authored");

      await generated.ready;

      expect(target.querySelector("strong")?.textContent).toBe("content authored");
      expect(target.querySelector("span")?.textContent).toBe("ready");
    });
  });

  test("requires permission for unsafeHTML and preserves authored host attributes", async () => {
    const source = `import * as client from "hesperia/client";
export default function App(){
  const rawOwner = "authored";
  const rawOwner_1 = "host";
  return client.unsafeHTML(<article title={rawOwner} data-kind={rawOwner_1} />, "<span>text</span>");
}`;

    const result = await compile(source, { filename: "raw.tsx" });

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-RAW-DISABLED")).toBe(true);

    const allowed = await compile(source, { filename: "raw.tsx", allowUnsafeHTML: true });

    expect(allowed.diagnostics).toEqual([]);

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      allowed.code,
    );

    await withMountedApp(generated.default, async (target, application) => {
      await application.settled();

      const host = target.querySelector("article");

      expect(host?.getAttribute("title")).toBe("authored");
      expect(host?.getAttribute("data-kind")).toBe("host");
      expect(host?.querySelector("span")?.textContent).toBe("text");
    });
  });

  test("lowers the unsafeHTML fragment form without an implicit host", async () => {
    const source =
      'import { unsafeHTML } from "hesperia/client"; export default function App(){ return unsafeHTML(<></>, html); }';

    const denied = await compile(source, { filename: "raw-fragment.tsx" });

    expect(denied.code).toBe("");

    expect(denied.diagnostics.some((item) => item.code === "HES-RAW-DISABLED")).toBe(true);

    const result = await compile(source, { filename: "raw-fragment.tsx", allowUnsafeHTML: true });

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("rawHTML");

    expect(result.code).toContain("null");
  });

  test("does not mistake an unrelated unsafeHTML method for the compiler marker", async () => {
    const result = await compile(
      'const object = { unsafeHTML() { return "plain"; } }; export default function App(){ return object.unsafeHTML(<article />, html); }',
      { filename: "unrelated-raw.tsx", allowUnsafeHTML: true },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-RAW-DISABLED")).toBe(false);

    expect(result.diagnostics.some((item) => item.code === "HES-EXPRESSION")).toBe(true);
  });

  test("passes the authored native context to hostless raw fragments", async () => {
    const result = await compile(
      'import { unsafeHTML } from "hesperia/client"; export default function App(){ return <select>{unsafeHTML(<></>, html)}</select>; }',
      { filename: "raw-context.tsx", allowUnsafeHTML: true },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("rawHTML");

    expect(result.code).toContain('"select"');
  });

  test("preserves native default parameter evaluation and destructuring", async () => {
    const result = await compile(await readFile(join(runtimeFixtureRoot, "defaults.ts"), "utf8"), {
      filename: "defaults.ts",
    });

    expect(result.diagnostics).toEqual([]);

    expect(result.ir.body.some((item) => JSON.stringify(item).includes('"kind":"default"'))).toBe(
      true,
    );

    const generated = await importGenerated<{
      defaults(first?: number, second?: number): number;

      sideEffect(value?: number): number;

      calls(): number;

      shadow(value?: number): number;

      nested(value?: { value?: number }): number;

      closure(first?: () => string, later?: string): string[];
    }>(result.code);

    expect(generated.defaults()).toBe(5);

    expect(generated.defaults(5)).toBe(11);

    expect(generated.sideEffect(0)).toBe(0);

    expect(generated.calls()).toBe(0);

    expect(generated.sideEffect()).toBe(7);

    expect(generated.calls()).toBe(1);

    expect(generated.nested()).toBe(4);

    expect(generated.nested({ value: 9 })).toBe(9);

    expect(generated.shadow()).toBe(13);

    expect(generated.shadow(2)).toBe(5);

    expect(generated.closure()).toStrictEqual(["body", "parameter", "parameter"]);
  });

  test("keeps default binding meaning stable across alpha renames", async () => {
    const a = await compile(
      "const base = 3; export function read(value = base) { return value; }",
      {
        filename: "default-hash.ts",
      },
    );

    const b = await compile(
      "const renamed = 3; export function read(input = renamed) { return input; }",
      { filename: "default-hash.ts" },
    );

    const c = await compile("const base = 3; export function read(value = 4) { return value; }", {
      filename: "default-hash.ts",
    });

    expect(a.diagnostics).toEqual([]);

    expect(b.diagnostics).toEqual([]);

    expect(c.diagnostics).toEqual([]);

    expect(a.semanticHash).toBe(b.semanticHash);

    expect(a.semanticHash).not.toBe(c.semanticHash);
  });

  test("separates body declarations only when parameter defaults need it", async () => {
    const simple = await compile("export function read(value) { var value = 1; return value; }");

    const defaulted = await compile(
      "export function read(value = 0) { var value = 1; return value; }",
    );

    expect(simple.diagnostics).toEqual([]);

    expect(defaulted.diagnostics).toEqual([]);

    const simpleFunction = simple.ir.body.find((item) => item.kind === "export");

    const defaultedFunction = defaulted.ir.body.find((item) => item.kind === "export");

    if (simpleFunction?.kind !== "export" || defaultedFunction?.kind !== "export")
      throw new Error("Expected exported function declarations.");

    if (
      simpleFunction.declaration.kind !== "function" ||
      defaultedFunction.declaration.kind !== "function"
    )
      throw new Error("Expected exported function declarations.");

    const simpleParameter = simpleFunction.declaration.parameters[0];

    const defaultedParameter = defaultedFunction.declaration.parameters[0];

    const simpleBodyPattern = simpleFunction.declaration.body.body[0];

    const defaultedBodyPattern = defaultedFunction.declaration.body.body[0];

    if (!simpleParameter || !defaultedParameter || !simpleBodyPattern || !defaultedBodyPattern)
      throw new Error("Expected exported function parameters and body declarations.");

    const defaultedLeft =
      defaultedParameter.kind === "default" ? defaultedParameter.left : defaultedParameter;

    if (
      simpleParameter.kind !== "identifier" ||
      defaultedLeft.kind !== "identifier" ||
      simpleBodyPattern.kind !== "variable" ||
      defaultedBodyPattern.kind !== "variable" ||
      simpleBodyPattern.declarations[0]?.pattern.kind !== "identifier" ||
      defaultedBodyPattern.declarations[0]?.pattern.kind !== "identifier"
    )
      throw new Error("Expected identifier parameter and variable patterns.");

    expect(simpleBodyPattern.declarations[0]!.pattern.bindingId).toBe(simpleParameter.bindingId);

    expect(defaultedBodyPattern.declarations[0]!.pattern.bindingId).not.toBe(
      defaultedLeft.bindingId,
    );
  });

  test("fails closed for unsupported import attributes", async () => {
    const result = await compile(
      'import data from "./data.json" with { type: "json" }; export default function App(){ return <div>{data}</div>; }',
      { filename: "unsupported-import.tsx" },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-IMPORT",
        message: "Import attributes are not supported by this compiler profile.",
      }),
    );
  });

  test("keeps empty and type-only exports as runtime-empty module markers", async () => {
    for (const source of ["export {};", "export type { Widget };"]) {
      const result = await compile(source, { filename: "type-only.tsx" });

      expect(result.diagnostics).toEqual([]);

      expect(result.code).not.toBe("");
    }
  });

  test("drops type-only imports while preserving runtime export specifier lists", async () => {
    const typeOnly = await compile(
      'import type { Widget } from "./widget"; export default function App(){ return <div />; }',
      { filename: "type-import.tsx" },
    );

    expect(typeOnly.diagnostics).toEqual([]);

    expect(typeOnly.code).toContain("export default");

    const exportList = await compile("const value = 1; export { value as answer };", {
      filename: "export-list.tsx",
    });

    expect(exportList.diagnostics).toEqual([]);

    expect(exportList.code).toContain("export { value as answer }");

    expect(exportList.semantics.exports).toContain("answer");
  });

  test("keeps local and re-export aliases live in emitted ESM", async () => {
    const source = await compile(
      "export let value = 1; export { value as localAlias }; export function bump(){ ++value; }",
      { filename: "source.ts" },
    );

    const barrel = await compile(
      'export { value as forwarded, bump } from "./source.mjs"; export * as namespace from "./source.mjs";',
      { filename: "barrel.ts" },
    );

    expect(source.diagnostics).toEqual([]);

    expect(barrel.diagnostics).toEqual([]);

    expect(source.ir.body.some((item) => item.kind === "export-list")).toBe(true);

    expect(barrel.ir.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "export-list", source: "./source.mjs" }),
        expect.objectContaining({
          kind: "export-all",
          source: "./source.mjs",
          exported: "namespace",
        }),
      ]),
    );

    const directory = resolve(import.meta.dir, "../../.hesperia");

    await mkdir(directory, { recursive: true });

    const stem = `compiler-reexport-${randomUUID()}`;

    const sourceFile = join(directory, `${stem}-source.mjs`);

    const barrelFile = join(directory, `${stem}-barrel.mjs`);

    await writeFile(sourceFile, source.code);

    await writeFile(barrelFile, barrel.code.replaceAll("./source.mjs", `./${stem}-source.mjs`));

    try {
      const generated = await import(pathToFileURL(barrelFile).href);

      expect(generated.forwarded).toBe(1);

      expect(generated.namespace.value).toBe(1);

      generated.bump();

      expect(generated.forwarded).toBe(2);

      expect(generated.namespace.localAlias).toBe(2);
    } finally {
      await unlink(barrelFile);

      await unlink(sourceFile);
    }
  });

  test("preserves sourced empty lists and string-named re-exports", async () => {
    const empty = await compile('export {} from "./side-effect.mjs";', { filename: "empty.ts" });

    const named = await compile('export { "not-valid" as answer } from "./source.mjs";', {
      filename: "named.ts",
    });

    expect(empty.diagnostics).toEqual([]);

    expect(empty.ir.body).toContainEqual(
      expect.objectContaining({ kind: "export-list", source: "./side-effect.mjs", specifiers: [] }),
    );

    expect(empty.code).toContain('export {} from "./side-effect.mjs"');

    expect(named.diagnostics).toEqual([]);

    expect(named.code).toContain('"not-valid" as answer');
  });

  test("preserves authored null values instead of turning them into missing returns", async () => {
    const result = await compile(
      "export default function App() { const value = null; return value === null ? null : <div />; }",
      { filename: "null-value.tsx" },
    );

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain("const value = null");

    expect(result.code).toContain("? null :");
  });

  test("fails closed for malformed keyed JSX list callback bodies", async () => {
    const result = await compile(
      "export default function App() { const rows = [1]; return <ul>{rows.map((row, index) => <li key={row}>{index}</li>)}</ul>; }",
      { filename: "list-callback.tsx" },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-LIST",
        message: "Keyed JSX list callbacks must declare exactly one item parameter.",
      }),
    );
  });
});
