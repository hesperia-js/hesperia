import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyzeBrowserCapabilities, compile } from "../../packages/compiler/src/index.ts";
import { readFinalManagedFunctionCreations } from "../../packages/compiler/src/capability-analysis.ts";
import { compatibleStateSiteCapture } from "../../packages/compiler/src/compatible-state-sites.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import {
  openCheckingProject,
  analyzeModule,
  emitAnalysis,
  readEmittedAnalysisReferenceSource,
  readEmittedManagedFunctionCreationReferences,
  readFinalManagedImportExpressionSites,
  readFinalManagedNativeUseFactoryScope,
  readFinalManagedNativeUseReservations,
  readFinalManagedQualifiedNativeUseCalls,
  requestTypingEvidenceCapture,
} from "../../packages/compiler/src/tooling.ts";

test.each([
  "switch (process.env.KEY) { default: break; } export const value = 1;",
  "switch (1) { case process.env.KEY: break; } export const value = 1;",
  "export const value = (0, globalThis).process.env.SECRET;",
  "export function value(scope) { return (process.env.SECRET, scope.constructor).name; }",
  "let value; switch (1) { case 1: const callback = () => process.env.SECRET; value = callback; } export { value };",
  "export function value(...[input = process.env.SECRET]) { return input; }",
  "const [...[value = () => process.env.SECRET]] = []; export { value };",
  "const { safe, ...value } = { safe: 1, read: () => process.env.SECRET }; export { value };",
])("switch and rest bindings retain their host provenance: %s", (source) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      { filename: "api.ts", source },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test("generated startup makes app.config.ts a browser entry even without a shell import", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source: "export default function App() { return <html><head/><body/></html>; }",
      },
      {
        filename: "app.config.ts",
        source: "export default { pageCacheSize: Number(process.env.CACHE_SIZE) };",
      },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);

  expect(diagnostics[0]!.filename).toBe("app.config.ts");
});

test.each([
  { source: "export function read() { return process.cwd(); }", code: "HES-CAPABILITY" },
  { source: "export function read(", code: "HES-CAPABILITY-UNRESOLVED" },
])(
  "explicit browser roots analyze their imports without reading disconnected sources: $code",
  ({ source, code }) => {
    const root = resolve(".");
    const startup = {
      filename: "fixture/startup.ts",
      source: 'import { read } from "./used.ts"; export const value = read();',
    };
    const used = {
      filename: "fixture/used.ts",
      source,
    };
    const unrelatedSource = "export {";
    let unrelatedReads = 0;
    const unrelated = {
      filename: "fixture/unrelated.ts",
      get source() {
        unrelatedReads += 1;
        return unrelatedSource;
      },
    };
    const resolver = new ModuleResolver(
      root,
      new Map([
        [startup.filename, startup.source],
        [used.filename, used.source],
        [unrelated.filename, unrelatedSource],
      ]),
      "development",
    );

    const diagnostics = analyzeBrowserCapabilities([startup, used, unrelated], root, resolver, [
      "./fixture/startup.ts",
      "fixture/missing.ts",
    ]);

    expect(diagnostics[0]).toMatchObject({
      code: "HES-CAPABILITY-RESOLVE",
      filename: "fixture/missing.ts",
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({ code, filename: used.filename }));
    expect(unrelatedReads).toBe(0);
    expect(analyzeBrowserCapabilities([startup, used, unrelated], root, resolver, [])).toEqual([]);
    expect(unrelatedReads).toBe(0);
  },
);

test("an unclassified import reports the first compiler error at its authored location", () => {
  const source =
    "type Input = { value: string };\nexport function read(input: Input) { let value; ({value = 1} = input); return value; }";
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "startup.ts",
        source: 'import { read } from "./used.ts"; export const value = read({ value: 2 });',
      },
      { filename: "used.ts", source },
    ],
    ".",
    undefined,
    ["startup.ts"],
  );

  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({
    code: "HES-CAPABILITY-UNRESOLVED",
    filename: "used.ts",
    span: { start: source.indexOf("{value = 1}") },
  });
  expect(diagnostics[0]!.message).toContain("startup.ts -> ./used.ts");
  expect(diagnostics[0]!.message).toContain("HES-ASSIGN");
});

function checkReader(source: string, constants = 'export const key = Symbol.for("sample.key");') {
  return analyzeBrowserCapabilities(
    [
      {
        filename: "startup.ts",
        source: 'import { read } from "./reader.ts"; export const result = read({});',
      },
      { filename: "reader.ts", source },
      { filename: "keys.ts", source: 'export { key as symbol } from "./constants.ts";' },
      { filename: "constants.ts", source: constants },
    ],
    ".",
    undefined,
    ["startup.ts"],
  );
}

test("empty statements in a browser dependency leave surrounding expressions visible", () => {
  expect(checkReader("export function read() { return 1; };")).toEqual([]);
  expect(checkReader("export function read() { if (process.env.KEY); return 1; };")).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY", filename: "reader.ts" }),
  );
});

test("browser analysis checks symbol bindings against the original receiver and lexical key", () => {
  const header = 'import { symbol as token } from "./keys.ts"; ';
  const inspect = (body: string, constants?: string) => checkReader(header + body, constants);
  const nested =
    "export function read(input) { const { info: { [token]: data, ...other }, ...rest } = input; return [data, other, rest]; }";

  expect(inspect(nested)).toEqual([]);
  expect(
    inspect(
      'const window = { [token]: () => "ok" }; const { [token]: read } = window; export { read };',
    ),
  ).toEqual([]);
  expect(
    analyzeModule(header + nested, { filename: "reader.ts" }).result.diagnostics,
  ).toContainEqual(expect.objectContaining({ code: "HES-PATTERN" }));

  for (const body of [
    "const { [token]: read } = globalThis; export { read };",
    "const scope = window; const { [token]: read } = scope; export { read };",
    "const { info: { [token]: read } = self } = {}; export { read };",
    "function f() {} const { [token]: read } = f; export { read };",
    "const alias = self; const { [token]: scope } = { [token]: alias }; export const read = () => scope.process;",
  ]) {
    expect(inspect(body)).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "reader.ts" }),
    );
  }

  for (const body of [
    "const { [token]: read } = { get [token]() { return process.cwd; } }; export { read };",
    "const { [token]: cb } = { [token]: () => process.cwd() }; export function read() { return cb(); }",
    "const { [token]: data, ...rest } = { get extra() { return process.cwd; } }; export const read = () => rest;",
    "const { [token]: data = process.env.KEY } = {}; export const read = () => data;",
  ]) {
    expect(inspect(body)).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY", filename: "reader.ts" }),
    );
  }

  for (const diagnostics of [
    inspect(nested, 'export let key = Symbol.for("sample.key");'),
    inspect(
      nested,
      'const Symbol = { for: (x) => x }; export const key = Symbol.for("sample.key");',
    ),
    inspect("export function read(token) { const { [token]: data } = {}; return data; }"),
    inspect("export function read({ [token]: data } = window) { return data; }"),
    inspect("export function read({ [token]: data }) { return data; }"),
  ]) {
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-UNRESOLVED", filename: "reader.ts" }),
    );
  }
});

test("browser analysis follows writes from object and array destructuring statements", () => {
  const source = `export async function read(reader, buffer, index) {
    let value, done, message;
    ({ value, done } = await reader.read());
    [message, buffer] = [buffer.slice(0, index), buffer.slice(index)];
    return [value, done, message, buffer];
  }`;

  expect(checkReader(source)).toEqual([]);
  expect(analyzeModule(source, { filename: "reader.ts" }).result.diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-ASSIGN" }),
  );

  for (const body of [
    "const scope = self; let Bun; ({ Bun } = scope); export const read = () => Bun;",
    "let read; ({ read } = { read: () => process.cwd() }); export { read };",
    "let next, read; [next, read] = [1, () => process.cwd()]; export { read };",
    "let rest, message; [rest, message] = [process.env.X, '']; export const read = () => message;",
    "let data; ({ data } = { get data() { return process.cwd(); } }); export const read = () => 1;",
  ]) {
    expect(checkReader(body)).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY", filename: "reader.ts" }),
    );
  }

  expect(
    checkReader(
      "let window; const globalThis = { window: { process: 1 } }; ({ window } = globalThis); export const read = () => window.process;",
    ),
  ).toEqual([]);

  const callback = "let callback; [callback] = [() => process.cwd()];";
  const shadow =
    "export function read() { let callback; [callback] = [() => 1]; return callback(); }";

  expect(checkReader(callback + shadow)).toEqual([]);
  expect(checkReader(callback + " export function read() { return callback(); }")).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY", filename: "reader.ts" }),
  );

  const method = (result: string) =>
    `class Reader {
      run() { let callback; [callback] = [() => process.cwd()]; return ${result}; }
    }
    export function read() { return new Reader().run(); }`;

  expect(checkReader(method("1"))).toEqual([]);
  expect(checkReader(method("callback()"))).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY", filename: "reader.ts" }),
  );

  const globalRead = "let process; ({ process } = globalThis); export const read = () => process;";

  expect(checkReader(globalRead)).toMatchObject([
    { code: "HES-CAPABILITY", span: { start: globalRead.indexOf("globalThis") } },
  ]);

  for (const body of [
    "let scope; [scope] = [globalThis]; export const read = () => scope.process;",
    "let scope; ({scope} = {scope: window}); export const read = () => scope.process;",
  ]) {
    expect(checkReader(body)).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "reader.ts" }),
    );
  }

  for (const body of [
    "let window; ({ window } = globalThis);",
    "const scope = window; let self; ({ self } = scope);",
    "({ item } = {});",
    "let item; ({ [key]: item } = {});",
    "let item; ({ ...item } = {});",
    "let item; [item] = input;",
    "let item; [item] = [...input];",
    "let item; [item.value] = [1];",
  ]) {
    expect(checkReader(body + " export function read() { return 0; }")).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-UNRESOLVED", filename: "reader.ts" }),
    );
  }
});

test("reachable generator yield operands retain host capability provenance", () => {
  const diagnostics = analyzeBrowserCapabilities([
    {
      filename: "app.tsx",
      source:
        'import { load } from "./route.ts"; export default function App() { load(); return <html><head/><body/></html>; }',
    },
    {
      filename: "route.ts",
      source: "export function* load() { yield globalThis.process.env.SECRET; }",
    },
  ]);

  expect(diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: "HES-CAPABILITY" })]),
  );
});

test("browser analysis follows generator methods without enabling their emission", async () => {
  const inspect = (source: string) =>
    analyzeBrowserCapabilities(
      [
        {
          filename: "startup.ts",
          source: 'import { Queue } from "./queue.ts"; export const queue = new Queue();',
        },
        { filename: "queue.ts", source },
      ],
      ".",
      undefined,
      ["startup.ts"],
    );
  const safe = "export class Queue { async *read() { yield 1; } }";

  expect(inspect(safe)).toEqual([]);
  expect(inspect("export class Queue { async *read(process) { yield process.cwd(); } }")).toEqual(
    [],
  );
  const compiled = await compile(safe, { filename: "queue.ts" });

  expect(compiled.diagnostics).toContainEqual(expect.objectContaining({ code: "HES-CLASS" }));
  expect(compiled.code).toBe("");

  for (const source of [
    "export class Queue { async *read() { yield process.cwd(); } }",
    "export class Queue { *read(value = process.cwd()) { yield value; } }",
    "export class Queue { async *read() { yield* process.argv; } }",
  ]) {
    expect(inspect(source)).toMatchObject([
      {
        code: "HES-CAPABILITY",
        filename: "queue.ts",
        span: { start: source.indexOf("process") },
      },
    ]);
  }
});

test("generated async component continuations cannot conceal a yielded host operation", async () => {
  const compiled = await compile(
    `export default async function Page() {
      const value = await globalThis.process.load();
      return <span>{value}</span>;
    }`,
    { filename: "async-page.tsx" },
  );

  expect(compiled.diagnostics).toStrictEqual([]);

  expect(compiled.code).toContain("yield globalThis.process.load()");

  const filename = resolve("generated-async-page.js");
  const diagnostics = analyzeBrowserCapabilities(
    [{ filename, source: compiled.code }],
    process.cwd(),
    undefined,
    [filename],
  );

  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      filename,
      code: "HES-CAPABILITY",
      message: expect.stringContaining("process"),
    }),
  );

  expect(diagnostics.some((item) => item.code === "HES-CAPABILITY-UNRESOLVED")).toBe(false);
});

test("an unreferenced nested app.tsx file is not a browser entry by its basename", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source: "export default function App() { return <html><head/><body/></html>; }",
      },
      {
        filename: "server/app.tsx",
        source: "export default function read() { return process.env.SECRET; }",
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test.each([
  "var value = () => process.env.SECRET;",
  "for (var value of [() => process.env.SECRET]) {}",
  "for (var value in { allowed: true }) {}",
])("a catch-local var write does not taint its separate exported hoisted binding: %s", (body) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source: `try {} catch (value) { ${body} } export { value };`,
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test("a nested var iteration exposes its callable value through the function scope", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source: "{ for (var value of [() => process.env.SECRET]) {} } export { value };",
      },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test("an escaping catch-local var initializer retains its host capability", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source:
          "let value; try { throw 1; } catch (caught) { var caught = () => process.env.SECRET; value = caught; } export { value };",
      },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test.each([
  "try { process.env.SECRET; } catch {}",
  "try { throw 1; } catch (error) { process.env.SECRET; }",
  "try {} finally { process.env.SECRET; }",
  "try { throw {}; } catch ({ value = process.env.SECRET }) {}",
  "const values = [...process.env.VALUES];",
])("try and spread execution retain host provenance: %s", (body) => {
  const entry = {
    filename: "app.tsx",
    source:
      'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
  };

  for (const source of [`${body} export const value = 1;`, `export function value() { ${body} }`]) {
    const diagnostics = analyzeBrowserCapabilities([entry, { filename: "api.ts", source }], ".");

    expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);

    expect(diagnostics[0]!.message).toContain("process");
  }
});

test("a catch binding shadows an outer host-backed helper", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source:
          'const process = () => Bun.env.SECRET; export function value() { try { throw { message: "caught" }; } catch (process) { return process.message; } }',
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test.each([
  "let value; try { throw {}; } catch ({ callback = () => process.env.SECRET }) { value = callback; } export { value };",
  "let value; try { throw 1; } catch { const callback = () => process.env.SECRET; value = callback; } export { value };",
  "let value; try {} finally { const callback = () => process.env.SECRET; value = callback; } export { value };",
])("exported catch and finally closures retain their captured host values: %s", (source) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      { filename: "api.ts", source },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test("an unused catch default callback is not executed by binding initialization", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source:
          "try { throw {}; } catch ({ callback = () => process.env.SECRET }) {} export const value = 1;",
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test.each([
  "for (const item of process.env.ITEMS) {}",
  "for (const key in process.env.ITEMS) {}",
  "for (let index = process.env.START; index < 2; index++) {}",
  "for (let index = 0; index < process.env.END; index++) {}",
  "for (let index = 0; index < 2; index += process.env.STEP) {}",
  "while (process.env.RUN) { break; }",
  "do { break; } while (process.env.RUN);",
  "outer: for (const item of [1]) { process.env.READ; continue outer; }",
  "for (const { value = process.env.DEFAULT } of [{}]) {}",
  "const target = {}; for (target[process.env.KEY] of [1]) {}",
])("loop execution and retained functions preserve host provenance: %s", (body) => {
  const entry = {
    filename: "app.tsx",
    source:
      'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
  };

  for (const source of [
    `${body} export const value = "ok";`,
    `export function value() { ${body} }`,
  ]) {
    const diagnostics = analyzeBrowserCapabilities([entry, { filename: "api.ts", source }], ".");

    expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);

    expect(diagnostics[0]!.message).toContain("process");
  }
});

test.each([
  "var value = () => process.env.SECRET; for (var value; false;) {} export { value };",
  "for (var value = () => process.env.SECRET; false;) {} export { value };",
  "let value; for (const callback of [() => process.env.SECRET]) { value = callback; } export { value };",
  "let value; for (value of [() => process.env.SECRET]) {} export { value };",
  "let value; { const callback = () => process.env.SECRET; value = callback; } export { value };",
])("escaping loop and block bindings retain their callable values: %s", (source) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      { filename: "api.ts", source },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test("unused loop closures stay deferred and local loop bindings do not inherit a global name", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      {
        filename: "api.ts",
        source:
          "for (const callback of [() => process.env.SECRET]) {} export function value() { for (const process of [{ value: 1 }]) { return process.value; } }",
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test("browser re-exports reject route declarations before following their server dependencies", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      { filename: "api.ts", source: 'export { default as value } from "./src/routes/+route.ts";' },
      {
        filename: "src/routes/+route.ts",
        source:
          'import { readFileSync } from "node:fs"; export default { load: () => readFileSync("secret") };',
      },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-ROUTE-SERVER"]);

  expect(diagnostics[0]!.filename).toBe("src/routes/+route.ts");

  expect(diagnostics[0]!.message).toContain("./api.ts");
});

test.each([
  "let output; output = process.env.SECRET; return output;",
  "const output = {}; output[process.env.KEY] = 1; return output;",
  "let output = 0; output ||= process.env.SECRET; return output;",
  "let output; output ??= process.env.SECRET; return output;",
  "return Math.max(...process.env.VALUES);",
  "return new Array(...process.env.VALUES);",
])("assignment and argument evaluation retain host provenance: %s", (body) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value()}</body></html>; }',
      },
      { filename: "api.ts", source: `export function value() { ${body} }` },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);

  expect(diagnostics[0]!.message).toContain("process");
});

test("module assignments execute while unused callback assignments remain deferred", () => {
  const entry = {
    filename: "app.tsx",
    source:
      'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
  };

  const check = (source: string) =>
    analyzeBrowserCapabilities([entry, { filename: "api.ts", source }], ".");

  expect(
    check('export const value = "ok"; let result; result = process.env.SECRET;').map(
      (item) => item.code,
    ),
  ).toStrictEqual(["HES-CAPABILITY"]);

  expect(
    check(
      'export const value = "ok"; function unused() { let result; result = process.env.SECRET; return result; }',
    ),
  ).toStrictEqual([]);
});

test("a used binding retains callable values assigned through another initializer", () => {
  const check = (exported: string) =>
    analyzeBrowserCapabilities(
      [
        {
          filename: "app.tsx",
          source:
            'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
        },
        {
          filename: "api.ts",
          source: `let callback; const ignored = callback = () => process.env.SECRET; const safe = "ok"; export { ${exported} as value };`,
        },
      ],
      ".",
    );

  expect(check("callback").map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);

  expect(check("safe")).toStrictEqual([]);
});

test.each([
  "const output = {}; const ignored = output.read = () => process.env.SECRET; export const value = output;",
  "export const value = (() => process.env.SECRET)();",
])("module evaluation includes escaping assignments and invoked closures: %s", (source) => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { value } from "./api.ts"; export default function App() { return <html><head/><body>{value}</body></html>; }',
      },
      { filename: "api.ts", source },
    ],
    ".",
  );

  expect(diagnostics.map((item) => item.code)).toStrictEqual(["HES-CAPABILITY"]);
});

test("browser capability checking follows a referenced imported binding", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { api } from "./api.ts"; export default function App() { return <html><head/><body><main>{api()}</main></body></html>; }',
      },
      {
        filename: "api.ts",
        source: 'import fs from "node:fs"; export const api = () => fs.existsSync(".");',
      },
    ],
    ".",
  );

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({
    code: "HES-CAPABILITY",
    filename: "api.ts",
  });

  expect(diagnostics[0]!.message).toContain("app.tsx -> ./api.ts");

  expect(diagnostics[0]!.message).toContain("node:fs");
});

test("type-only host imports and unreferenced server bindings do not taint a browser entry", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import type { Stats } from "node:fs"; import { safe } from "./api.ts"; export default function App() { return <html><head/><body><main>{safe}</main></body></html>; }',
      },
      {
        filename: "api.ts",
        source: 'export const serverOnly = () => process.env.SECRET; export const safe = "ok";',
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);
});

test("the env entry remains host-only through import and reexport aliases", () => {
  const modules = [
    {
      filename: "app.tsx",
      source:
        'import { publicReader } from "./barrel.ts"; export default function App() { return <html><head/><body><main>{publicReader("TOKEN")}</main></body></html>; }',
    },
    { filename: "barrel.ts", source: 'export { env as publicReader } from "hesperia/env";' },
  ];
  const diagnostics = analyzeBrowserCapabilities(modules, ".");

  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "barrel.ts",
      message: expect.stringContaining("hesperia/env"),
    }),
  );
});

test("an unused browser value import of env remains forbidden", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { env as unusedReader } from "hesperia/env"; export default function App() { return <html><head/><body>Ready</body></html>; }',
      },
    ],
    ".",
  );

  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "app.tsx",
      message: expect.stringContaining("hesperia/env"),
    }),
  );
});

test("an unused browser import through a barrel still reaches the env entry", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { reader } from "./barrel.ts"; export default function App() { return <html><head/><body>Ready</body></html>; }',
      },
      { filename: "barrel.ts", source: 'export { env as reader } from "hesperia/env";' },
    ],
    ".",
  );

  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "barrel.ts",
      message: expect.stringContaining("hesperia/env"),
    }),
  );
});

test("an env value import has one diagnostic at its authored specifier", () => {
  const source =
    'import { env as reader } from "hesperia/env"; export default function App() { return <html><head/><body>{reader("TOKEN")}</body></html>; }';
  const diagnostics = analyzeBrowserCapabilities([{ filename: "app.tsx", source }], ".");

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({
    code: "HES-CAPABILITY",
    filename: "app.tsx",
    span: {
      start: source.indexOf('"hesperia/env"'),
      end: source.indexOf('"hesperia/env"') + '"hesperia/env"'.length,
    },
  });
});

test("an escaped env module name cannot bypass the browser host boundary", () => {
  const source = String.raw`import { env as reader } from "hesperia/\u0065nv"; export default function App() { return <html><head/><body>Ready</body></html>; }`;

  expect(analyzeBrowserCapabilities([{ filename: "app.tsx", source }], ".")).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "app.tsx",
      message: expect.stringContaining("hesperia/env"),
    }),
  );
});

test("a type-only env import contributes no host value to a browser entry", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import type { env } from "hesperia/env"; type Reader = typeof env; export default function App() { return <html><head/><body><main>Ready</main></body></html>; }',
      },
    ],
    ".",
  );

  expect(diagnostics).toStrictEqual([]);

  expect(
    analyzeBrowserCapabilities(
      [
        {
          filename: "app.tsx",
          source:
            'import { type env } from "hesperia/env"; export default function App() { return <html><head/><body>Ready</body></html>; }',
        },
      ],
      ".",
    ),
  ).toStrictEqual([]);

  expect(
    analyzeBrowserCapabilities(
      [
        {
          filename: "app.tsx",
          source:
            'export type { env as ServerReader } from "hesperia/env"; export default function App() { return <html><head/><body>Ready</body></html>; }',
        },
      ],
      ".",
    ),
  ).toStrictEqual([]);
});

test("a referenced server binding reports its captured host global", () => {
  const diagnostics = analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source:
          'import { serverOnly } from "./api.ts"; export default function App() { return <html><head/><body><main>{serverOnly()}</main></body></html>; }',
      },
      {
        filename: "api.ts",
        source: "export const serverOnly = () => process.env.SECRET;",
      },
    ],
    ".",
  );

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]!.message).toContain("process");

  expect(diagnostics[0]!.message).toContain("app.tsx -> default -> serverOnly");
});

test("package conditions select source for proof without granting browser safety", () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  mkdirSync(parent, { recursive: true });

  const root = mkdtempSync(join(parent, "capability-package-"));

  try {
    const dependency = join(root, "node_modules/example");

    mkdirSync(dependency, { recursive: true });

    const modules = [
      {
        filename: join(root, "app.tsx"),
        source:
          'import { value } from "example"; export default function App() { return <html><head/><body><main>{value}</main></body></html>; }',
      },
    ];

    const manifest = (exports: unknown) =>
      writeFileSync(
        join(dependency, "package.json"),
        JSON.stringify({ name: "example", exports, main: "./safe.js" }),
      );

    writeFileSync(join(dependency, "safe.js"), 'export const value = "safe";');

    writeFileSync(join(dependency, "host.js"), "export const value = process.env.SECRET;");

    manifest({ browser: "./safe.js", default: "./host.js" });

    expect(analyzeBrowserCapabilities(modules, root)).toStrictEqual([]);

    manifest({ default: "./host.js", browser: "./safe.js" });

    expect(
      analyzeBrowserCapabilities(modules, root).some(
        (item) => item.code === "HES-CAPABILITY" && item.message.includes("process"),
      ),
    ).toBe(true);

    manifest({ browser: "./host.js", default: "./safe.js" });

    expect(
      analyzeBrowserCapabilities(modules, root).some((item) => item.code === "HES-CAPABILITY"),
    ).toBe(true);

    manifest({ node: "./safe.js" });

    expect(
      analyzeBrowserCapabilities(modules, root).some(
        (item) => item.code === "HES-CAPABILITY-RESOLVE",
      ),
    ).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function throughExports(modules: Record<string, string>, imported = "value") {
  return analyzeBrowserCapabilities(
    [
      {
        filename: "app.tsx",
        source: `import { ${imported} as value } from "./barrel.ts";
export default function App() { return <html><head/><body><main>{value}</main></body></html>; }`,
      },
      ...Object.entries(modules).map(([filename, source]) => ({ filename, source })),
    ],
    ".",
  );
}

test("local export aliases and named reexports retain the host provenance path", () => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { operation as value } from "./operations.ts";',
    "operations.ts": "const hidden = () => process.env.SECRET; export { hidden as operation };",
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "operations.ts" });

  expect(diagnostics[0]!.message).toContain("./barrel.ts.value -> ./operations.ts.operation");

  expect(diagnostics[0]!.message).toContain("process");
});

test("a safe reexport does not retain an unrelated server-only function", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { safe as value, hidden } from "./operations.ts";',
      "operations.ts":
        'const safe = "browser"; const hidden = () => process.env.SECRET; export { safe, hidden };',
    }),
  ).toStrictEqual([]);
});

test("an unused broken reexport still prevents native module linking", () => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { missing } from "./operations.ts"; export const value = "browser";',
    "operations.ts": 'export const available = "browser";',
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY-RESOLVE", filename: "barrel.ts" });

  expect(diagnostics[0]!.message).toContain("missing export missing");
});

test("star reexports traverse cycles and retain only the requested binding", () => {
  const modules = {
    "barrel.ts": 'export * from "./cycle.ts";',
    "cycle.ts": 'export * from "./barrel.ts"; export * from "./operations.ts";',
    "operations.ts":
      'export const value = "browser"; export const hidden = () => process.env.SECRET;',
  };

  expect(throughExports(modules)).toStrictEqual([]);

  const diagnostics = throughExports(modules, "hidden");

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]!.code).toBe("HES-CAPABILITY");

  expect(diagnostics[0]!.message).toContain("./cycle.ts.hidden -> ./operations.ts.hidden");
});

test("star export ambiguity differs from two paths to the same binding", () => {
  const modules = {
    "barrel.ts": 'export * from "./left.ts"; export * from "./right.ts";',
    "left.ts": 'export { value } from "./operations.ts";',
    "right.ts": 'export { value } from "./operations.ts";',
    "operations.ts": 'export const value = "browser";',
  };

  expect(throughExports(modules)).toStrictEqual([]);

  const diagnostics = throughExports({ ...modules, "right.ts": 'export const value = "other";' });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY-RESOLVE", filename: "app.tsx" });

  expect(diagnostics[0]!.message).toContain("ambiguous export value");

  expect(
    throughExports({
      ...modules,
      "left.ts": 'import { value as local } from "./operations.ts"; export { local as value };',
      "right.ts": 'import { value } from "./operations.ts"; export { value };',
    }),
  ).toStrictEqual([]);
});

test("an explicit export overrides competing stars and stars never forward default", () => {
  expect(
    throughExports({
      "barrel.ts": 'export * from "./host.ts"; export { value } from "./safe.ts";',
      "host.ts": "export const value = () => process.env.SECRET;",
      "safe.ts": 'export const value = "browser";',
    }),
  ).toStrictEqual([]);

  const diagnostics = throughExports(
    {
      "barrel.ts": 'export * from "./safe.ts";',
      "safe.ts": 'const value = "browser"; export default value;',
    },
    "default",
  );

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]!.message).toContain("missing export default");
});

test("reexport source evaluation remains part of the browser closure", () => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": 'process.env.SECRET; export const value = "browser";',
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "operations.ts" });

  const empty = throughExports({
    "barrel.ts": 'export {} from "./operations.ts"; export const value = "browser";',
    "operations.ts": "process.env.SECRET;",
  });

  expect(empty).toHaveLength(1);

  expect(empty[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "operations.ts" });
});

test.each(['export const value = (0, eval)("1");'])(
  "indirect native calls through a sequence remain lint-owned: %s",
  (source) => {
    expect(
      throughExports({
        "barrel.ts": 'export { value } from "./operations.ts";',
        "operations.ts": source,
      }),
    ).toStrictEqual([]);
  },
);

test.each([
  'const helper = () => 0; export const value = helper.constructor("return 1")();',
  'export const value = (0, Function)("return 1")();',
  'function helper() {} export const value = helper.constructor("return 1")();',
  "const scope = globalThis; export const value = scope.eval();",
  'const name = "eval"; export const value = globalThis[name]("1");',
  'const scope = globalThis; const name = "Function"; export const value = scope[name]("return 1")();',
  'const name = "constructor"; const helper = () => 0; export const value = helper[name]("return 1")();',
  'const name = "constructor"; export function value() { const helper = () => 0; return helper[name]("return 1")(); }',
  'let name = "name"; const helper = () => 0; export const value = helper[name];',
  'const name = "prototype"; export const value = Function[name].constructor("return 1")();',
  'const name = "constructor"; export const value = Function.prototype[name]("return 1")();',
  'export const value = Object.constructor("return 1")();',
  'export const value = Math.max.constructor("return 1")();',
  'const ObjectAlias = Object; export const value = ObjectAlias.constructor("return 1")();',
  'const MathAlias = Math; export const value = MathAlias.max.constructor("return 1")();',
  'const scope = globalThis; export const value = scope.Object.constructor("return 1")();',
  'const scope = globalThis; export const value = scope.Math.max.constructor("return 1")();',
  'export const value = Object.prototype.constructor.constructor("return 1")();',
  'export const value = Math.max.bind(null).constructor("return 1")();',
  'const bound = Math.max.bind(null); export const value = bound.constructor("return 1")();',
  'const scope = globalThis; export const value = scope.Object.prototype.constructor.constructor("return 1")();',
])("reachable indirect native execution aliases remain prohibited: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test.each([
  'const name = "eval"; export const value = Reflect.get(globalThis, name)();',
  'let name = "location"; export const value = globalThis[name];',
  'const name = true ? "eval" : "location"; export const value = globalThis[name]("1");',
])("reflected or unresolved global access remains refused: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test("generic dynamic execution does not hide a reachable host capability", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'export const value = (Function("return 1")(), globalThis).process.env.SECRET;',
    }),
  ).toContainEqual(expect.objectContaining({ code: "HES-CAPABILITY", filename: "operations.ts" }));
});

test("an aliased native Reflect.get cannot hide a host global", () => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts":
      'const get = Reflect.get; export const value = () => get(globalThis, "process").env.SECRET;',
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "operations.ts",
      message: expect.stringContaining("process"),
    }),
  );
});

test("Object and Reflect descriptors cannot hide host globals", () => {
  for (const source of [
    'export const value = () => Object.getOwnPropertyDescriptor(globalThis, "process")?.value.env.SECRET;',
    'export const value = () => Reflect.getOwnPropertyDescriptor(globalThis, "process")?.value.env.SECRET;',
  ]) {
    const diagnostics = throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    });

    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-CAPABILITY",
        filename: "operations.ts",
        message: expect.stringContaining("process"),
      }),
    );
  }
});

test("safe reflection on ordinary objects and shadowed methods remains allowed", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": `export const value = () => [
        Reflect.get({ process: "safe" }, "process"),
        Object.getOwnPropertyDescriptor({ process: "safe" }, "process")?.value,
      ];`,
    }),
  ).toStrictEqual([]);

  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": `const Reflect = { get: (target, key) => target[key] };
const Object = { getOwnPropertyDescriptor: (target, key) => ({ value: target[key] }) };
export const value = () => [
  Reflect.get({ process: "safe" }, "process"),
  Object.getOwnPropertyDescriptor({ process: "safe" }, "process")?.value,
];`,
    }),
  ).toStrictEqual([]);
});

test.each([
  "export const value = (process.env.SECRET, Function).name;",
  'export const value = (process.env.SECRET, eval)("1");',
])("sequence prefixes remain visible around native function operations: %s", (source) => {
  const unsafe = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(unsafe).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "operations.ts",
      message: expect.stringContaining("process"),
    }),
  );

  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": "export const value = (0, Function).name;",
    }),
  ).toStrictEqual([]);
});

test.each([
  'const name = "location"; export const value = globalThis[name];',
  'const name = `loc${"ation"}`; export const value = globalThis[name];',
  'const globalThis = { eval: () => "safe" }; export const value = globalThis["eval"]();',
  'export function value(globalThis) { return globalThis["eval"]?.(); }',
  'const name = "name"; const helper = () => 0; export const value = helper[name];',
  'const name = "prototype"; export const value = Function[name];',
  'const name = "name"; export const value = Function[name];',
  'const name = "prototype"; export const value = globalThis.Function[name];',
  "export const value = Math.max(1, 2);",
  "export const value = Object.keys({ value: 1 }).length;",
  "export const value = Math.max.name;",
  "export const value = Object.prototype.constructor(1);",
])("finite safe global properties and shadowing remain ordinary: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toStrictEqual([]);
});

test.each([
  'export const value = Function[process.env.KEY ? "name" : "length"];',
  'export const value = globalThis["Function"][process.env.KEY ? "name" : "length"];',
  'export const value = globalThis[process.env.KEY ? "Function" : "Function"].name;',
])("computed metadata keys retain their executable operands: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics.some((diagnostic) => diagnostic.code.startsWith("HES-CAPABILITY"))).toBe(true);
});

test.each([
  'export function value(enabled) { return globalThis[enabled ? "Function" : "process"].name; }',
  'export function value(enabled) { return globalThis[enabled ? "process" : "Function"].name; }',
])("mixed native alternatives preserve process host diagnostics: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY", filename: "operations.ts" }),
  );
});

test.each([
  'export function value(enabled) { return globalThis[enabled ? "Function" : "eval"].name; }',
  'export function value(enabled) { return globalThis[enabled ? "eval" : "Function"].name; }',
])("mixed indirect native execution remains prohibited: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test.each([
  "export function value() { const helper = () => 0; return helper.constructor(); }",
  "export function value() { const alias = (() => 0); const helper = alias; return helper.constructor(); }",
  "export function value() { const scope = globalThis; return scope.eval(); }",
  "export function value() { { const helper = () => 0; return helper.constructor(); } }",
])("reachable helper-local native aliases remain prohibited: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test.each([
  'export function value() { const scope = { constructor: () => "safe" }; return scope.constructor(); }',
  "export function value(process) { return process; }",
  "export function value(Function) { return Function; }",
])("helper-local custom and shadowed values remain ordinary: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toStrictEqual([]);
});

test.each([
  'export function value(scope) { return scope.constructor("return 1")(); }',
  "export function value(scope) { return scope.constructor; }",
  "export function value(scope) { return scope.constructor?.(); }",
  "export function value(scope) { return typeof scope.constructor(); }",
  "export function value(scope) { return typeof new scope.constructor(); }",
  "export function value(scope) { const constructor = scope.constructor; return typeof constructor; }",
])("unknown constructor values fail closed: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test.each([
  'export function value(scope, enabled) { return scope[enabled ? "constructor" : "other"]("return 1")(); }',
  'export function value(scope, enabled) { return typeof scope[enabled ? "constructor" : "other"]; }',
  'export function value(replacement) { const scope = { constructor: () => 0 }; scope.constructor = replacement; return scope.constructor("return 1")(); }',
  'export function value(extra) { const scope = { constructor: () => 0, ...extra }; return scope.constructor("return 1")(); }',
])(
  "uncertain constructor alternatives and overwritten own properties fail closed: %s",
  (source) => {
    expect(
      throughExports({
        "barrel.ts": 'export { value } from "./operations.ts";',
        "operations.ts": source,
      }),
    ).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
    );
  },
);

test.each([
  "export function value(scope) { return scope.constructor.name; }",
  "export function value(scope) { return scope.constructor.length; }",
  "export function value(scope) { return (0, scope.constructor).name; }",
  "export function value(scope) { return (0, scope.constructor).length; }",
  "export function value(scope) { return scope.constructor?.name; }",
  'export function value(scope) { return typeof scope.constructor === "function" ? scope.constructor.name : ""; }',
  'const scope = JSON.parse("{}"); typeof (0, scope["constructor"]); export const value = 1;',
])("unknown constructor metadata remains readable: %s", (source) => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": source,
    }),
  ).toStrictEqual([]);
});

test.each([
  "export function value() { return typeof process.cwd().constructor; }",
  'export function value(scope) { return typeof scope[(process.cwd(), "constructor")]; }',
  'const scope = JSON.parse("{}"); typeof (process.cwd(), scope.constructor); export const value = 1;',
])("constructor type observations retain host capability checks: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toEqual([
    expect.objectContaining({
      code: "HES-CAPABILITY",
      filename: "operations.ts",
      message: expect.stringContaining("host capability process"),
    }),
  ]);
});

test("a known own constructor after an uncertain spread remains ordinary", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'export function value(extra) { const scope = { ...extra, constructor: () => "safe" }; return scope.constructor(); }',
    }),
  ).toStrictEqual([]);
});

test("a helper-local custom constructor remains ordinary after the native alias repair", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'export function value() { const helper = () => 0; helper.constructor = () => "safe"; return helper.constructor(); }',
    }),
  ).toStrictEqual([]);
});

test("unreachable helper-local native aliases do not become browser roots", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'function hidden() { const helper = () => 0; return helper.constructor(); } export const value = "safe";',
    }),
  ).toStrictEqual([]);
});

test.each([
  "const helper = () => process.env.SECRET; export const value = helper.constructor.name;",
  "export const value = (() => process.env.SECRET).constructor.name;",
  "export const value = (() => process.env.SECRET).name;",
])("metadata retains the source of its ordinary function receiver: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY", filename: "operations.ts" }),
  );
});

test("local function metadata and an assigned custom constructor remain ordinary", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'const helper = () => 0; helper.constructor = () => "safe"; export const value = helper.constructor();',
    }),
  ).toStrictEqual([]);

  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts":
        'const helper = () => 0; const key = "constructor"; helper[key] = () => "safe"; export const value = helper.constructor();',
    }),
  ).toStrictEqual([]);

  expect(
    throughExports({
      "barrel.ts": 'export { value } from "./operations.ts";',
      "operations.ts": "const helper = () => 0; export const value = helper.name + helper.length;",
    }),
  ).toStrictEqual([]);
});

test.each([
  'const helper = () => 0; const alias = helper; export const value = alias.constructor("return 1")();',
  'const helper = () => 0; export const value = helper.constructor("return 1")(); helper.constructor = () => "safe";',
  'const helper = () => 0; function never() { helper.constructor = () => "safe"; } export const value = helper.constructor("return 1")();',
  'const helper = () => 0; helper.constructor = helper.constructor("return 1"); export const value = 1;',
  'const helper = () => 0; helper.constructor = () => "safe"; delete helper.constructor; export const value = helper.constructor("return 1")();',
  'export function value(enabled) { const helper = () => 0; helper.constructor = () => "safe"; if (enabled) delete helper.constructor; return helper.constructor("return 1")(); }',
  'const helper = () => 0; helper.constructor = () => "safe"; const key = "constructor"; delete helper[key]; export const value = helper.constructor("return 1")();',
  'const helper = () => 0; helper.constructor = () => "safe"; const key = process.env.KEY ? "constructor" : "name"; delete helper[key]; export const value = helper.constructor("return 1")();',
  'const helper = () => 0; helper.constructor = () => "safe"; const key = process.env.KEY; delete helper[key]; export const value = helper.constructor("return 1")();',
  'const helper = () => 0; helper.constructor = () => "safe"; const key = process.env.KEY ? "constructor" : "name"; helper[key] = () => "safe"; export const value = helper.constructor("return 1")();',
  'const helper = () => 0; helper.constructor = () => "safe"; const key = process.env.KEY; helper[key] = () => "safe"; export const value = helper.constructor("return 1")();',
  'export function value() { const helper = () => 0; helper.constructor = () => "safe"; const key = "constructor"; delete helper[key]; return helper.constructor("return 1")(); }',
  'const helper = () => 0; false && (helper.constructor = () => "safe"); export const value = helper.constructor("return 1")();',
])("function constructor provenance remains unsafe across mutations: %s", (source) => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./operations.ts";',
    "operations.ts": source,
  });

  expect(diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "operations.ts" }),
  );
});

test.each([
  {
    specifier: "./missing-capability-source.ts",
    guidance: "missing module ./missing-capability-source.ts",
  },
  {
    specifier: "hesperia:plugin/missing/value",
    guidance: "Configure the plugin that provides it",
  },
])("a missing reexport dependency reports its source: $specifier", ({ specifier, guidance }) => {
  const source = `export { value } from "${specifier}";`;
  const diagnostics = throughExports({
    "barrel.ts": source,
  });

  expect(diagnostics).toHaveLength(1);

  const diagnostic = diagnostics[0]!;

  expect(diagnostic).toMatchObject({ code: "HES-CAPABILITY-RESOLVE", filename: "barrel.ts" });

  expect(diagnostic.message).toContain(specifier);

  expect(diagnostic.message).toContain("app.tsx");

  expect(diagnostic.message).toContain("./barrel.ts");

  expect(diagnostic.span).toBeDefined();

  expect(diagnostic.span!.start).toBeGreaterThanOrEqual(0);

  expect(diagnostic.span!.end).toBeGreaterThan(diagnostic.span!.start);

  expect(diagnostic.span!.end).toBeLessThanOrEqual(source.length);

  expect(source.slice(diagnostic.span!.start, diagnostic.span!.end)).toContain("value");

  expect(diagnostic.message).toContain(guidance);
});

const namespaceNormalization = [
  'import * as graphql from "./graphql.js";',
  'export var normalize = typeof graphql.stripIgnoredCharacters === "function"',
  "    ? graphql.stripIgnoredCharacters",
  "    : collapseWhitespace;",
  "export function collapseWhitespace(source) { return source.replace(/[\\s,]+/g, ' ').trim(); }",
].join("\n");

function throughNormalization(
  normalize: string,
  graphql = "export function stripIgnoredCharacters(source) { return source.trim(); }",
  schema = "export function findSchemaChanges(a, b) { return a.constructor !== b.constructor; }",
) {
  return throughExports({
    "barrel.ts":
      'import { normalize } from "./normalize.js"; export const value = normalize("query { hello }");',
    "normalize.js": normalize,
    "left.js": "export const stripIgnoredCharacters = () => 1;",
    "right.js": "export const stripIgnoredCharacters = () => 2;",
    "graphql.js": graphql + '\nexport { findSchemaChanges } from "./schema.js";',
    "schema.js": schema,
  });
}

test("namespace normalization retains the selected callable and reexport evaluation", () => {
  expect(throughNormalization(namespaceNormalization)).toStrictEqual([]);

  expect(
    throughNormalization(
      namespaceNormalization,
      "export function stripIgnoredCharacters() { return process.env.SECRET; }",
    ),
  ).toContainEqual(expect.objectContaining({ code: "HES-CAPABILITY", filename: "graphql.js" }));

  expect(
    throughNormalization(
      namespaceNormalization,
      undefined,
      "export function findSchemaChanges() {} process.env.SECRET;",
    ),
  ).toContainEqual(expect.objectContaining({ code: "HES-CAPABILITY", filename: "schema.js" }));
});

test.each(["", 'export * from "./left.js"; export * from "./right.js";'])(
  "missing or ambiguous namespace members keep conservative traversal: %s",
  (exportsSource) => {
    const diagnostics = throughNormalization(namespaceNormalization, exportsSource);

    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "schema.js" }),
    );
    expect(diagnostics.some((item) => item.code === "HES-CAPABILITY-RESOLVE")).toBe(false);
  },
);

test.each([
  "graphql",
  "graphql.stripIgnoredCharacters()",
  "graphql.stripIgnoredCharacters?.()",
  "new graphql.stripIgnoredCharacters()",
  "graphql?.stripIgnoredCharacters",
  'graphql["stripIgnoredCharacters"]',
  "graphql[globalThis.name]",
  "Object.keys(graphql)",
  "{ ...graphql }",
  "true ? graphql.findSchemaChanges : undefined",
  "typeof graphql.findSchemaChanges",
  "`nested: ${`inner: ${graphql}`}`",
])("namespace use remains checked alongside precise reads: %s", (use) => {
  const escape = `export const retained = ${use};`;

  for (const source of [
    escape + "\n" + namespaceNormalization,
    namespaceNormalization + "\n" + escape,
  ]) {
    const diagnostics = throughNormalization(source);

    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "schema.js" }),
    );
  }
});

test("namespace receiver calls and local getters retain their effects", () => {
  expect(
    throughNormalization(
      namespaceNormalization + "\ngraphql.stripIgnoredCharacters();",
      "export function stripIgnoredCharacters() { return this.findSchemaChanges; }",
    ),
  ).toContainEqual(
    expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC", filename: "schema.js" }),
  );

  expect(
    throughNormalization(
      namespaceNormalization +
        "\n{ const graphql = { get stripIgnoredCharacters() { return process.env.SECRET; } }; typeof graphql.stripIgnoredCharacters; }",
    ),
  ).toContainEqual(expect.objectContaining({ code: "HES-CAPABILITY", filename: "normalize.js" }));
});

test("a reexported namespace cannot hide a host-backed member", () => {
  const modules = {
    "barrel.ts": 'export * as value from "./operations.ts";',
    "operations.ts": 'export const safe = "browser";',
  };

  expect(throughExports(modules)).toStrictEqual([]);

  const diagnostics = throughExports({
    ...modules,
    "operations.ts": "export const hidden = () => process.env.SECRET;",
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]!.message).toContain("process");
});

test("default expression exports retain their callable closure", () => {
  expect(
    throughExports({
      "barrel.ts": 'export { default as value } from "./operation.ts";',
      "operation.ts": 'export default () => "browser";',
    }),
  ).toStrictEqual([]);

  const diagnostics = throughExports({
    "barrel.ts": 'export { default as value } from "./operation.ts";',
    "operation.ts": "export default () => process.env.SECRET;",
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "operation.ts" });
});

test.each([
  "export function value(input = process.env.SECRET) { return input; }",
  "export const value = (input = process.env.SECRET) => input;",
  "export const value = function(input = process.env.SECRET) { return input; };",
  "export const { value = process.env.SECRET } = {};",
  "export const [value = () => process.env.SECRET] = [];",
  "export function value({ input = process.env.SECRET } = {}) { return input; }",
])("default values retain host provenance: %s", (source) => {
  const diagnostics = throughExports({ "barrel.ts": source });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "barrel.ts" });

  expect(diagnostics[0]!.message).toContain("process");
});

test("a body-local declaration cannot conceal a parameter default's outer dependency", () => {
  const diagnostics = throughExports({
    "barrel.ts": `const read = () => process.env.SECRET;
export function value(input = read()) { const read = () => "local"; return input; }`,
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]!.code).toBe("HES-CAPABILITY");

  expect(diagnostics[0]!.message).toContain("process");
});

test("unused parameter defaults remain outside module evaluation", () => {
  expect(
    throughExports({
      "barrel.ts": `export function hidden(input = process.env.SECRET) { return input; }
export function value(process = "browser") { return process; }`,
    }),
  ).toStrictEqual([]);
});

test("a default closure captures a later parameter rather than the same-named outer binding", () => {
  expect(
    throughExports({
      "barrel.ts": `const later = () => process.env.SECRET;
export function value(first = () => later(), later = () => "browser") { return first; }`,
    }),
  ).toStrictEqual([]);
});

test("a rendered list's destructuring default retains its host dependency", () => {
  const diagnostics = throughExports({
    "barrel.ts": 'export { value } from "./list.tsx";',
    "list.tsx": `export function value() {
      const rows = [{}];
      return <div>{rows.map(({label = process.env.SECRET}) => <span key={label}>{label}</span>)}</div>;
    }`,
  });

  expect(diagnostics).toHaveLength(1);

  expect(diagnostics[0]).toMatchObject({ code: "HES-CAPABILITY", filename: "list.tsx" });
});

test("compatible emission preserves distinct checked state types after JSX", async () => {
  const filename = resolve("managed-exported-state.tsx");
  const source = `import { state } from "hesperia/client";
export default function Page() {
  const marker = <i />;
  const count = state(123);
  const label = state("ready");
  return <div tabIndex={count()} title={label()} />;
}`;
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const analysis = session.analyses.get(filename);

    if (!analysis) throw new Error("The state fixture has no original checked analysis");

    const result = emitAnalysis(analysis, {
      filename,
      browserTarget: true,
      assetAttemptId: "11111111-1111-4111-8111-111111111111",
      compatible: { identity: "exported-state-test", revision: "candidate-1" },
    });

    expect(result.diagnostics).toStrictEqual([]);
    const factory = readEmittedAnalysisReferenceSource(analysis, result)?.useShape;

    expect(factory?.actualFactory).toBeDefined();
    expect(factory?.factoryBoundary?.actualFactory).toBe(factory?.actualFactory);

    const capture = compatibleStateSiteCapture(result);

    expect(capture?.links).toHaveLength(2);
    expect(analysis.mapOffset).toBeDefined();

    const typesByStart = new Map(
      capture!.links.map((link) => [analysis.mapOffset!(link.callAnchor!.start), link.valueType]),
    );

    expect(typesByStart.size).toBe(2);
    expect(typesByStart.get(source.indexOf("state(123)"))).toMatchObject({
      kind: "structural",
      shape: { kind: "primitive", name: "number" },
    });
    expect(typesByStart.get(source.indexOf('state("ready")'))).toMatchObject({
      kind: "structural",
      shape: { kind: "primitive", name: "string" },
    });
    expect(result.compatible?.facts.evaluationSafe).toBe(true);
    expect(result.compatible?.factoryCode).toBeDefined();

    const page = result.ir.body.find((node) => node.kind === "export")?.declaration;

    if (page?.kind !== "function") throw new Error("The state fixture did not emit its Page");

    const bindings = page.body.body
      .flatMap((node) => (node.kind === "variable" ? node.declarations : []))
      .filter((binding) => capture!.links.some((link) => link.call === binding.initializer));
    const [first, second] = bindings;

    if (bindings.length !== 2 || !first?.initializer || !second?.initializer)
      throw new Error("The state fixture did not emit both bound calls");

    const firstCall = first.initializer;
    const secondCall = second.initializer;

    try {
      Object.defineProperty(first, "initializer", { value: secondCall });
      Object.defineProperty(second, "initializer", { value: firstCall });

      expect(compatibleStateSiteCapture(result)).toBeUndefined();
    } finally {
      Object.defineProperty(first, "initializer", { value: firstCall });
      Object.defineProperty(second, "initializer", { value: secondCall });
    }

    expect(compatibleStateSiteCapture(result)).toBe(capture);
  } finally {
    await session.dispose();
  }
}, 180_000);

test("managed app factories retain the exact ordered callable sites in their emitted manifest", async () => {
  const root = resolve(import.meta.dir, "../tooling/fixtures/applications/development-browser");
  const filename = join(root, "app.tsx");
  const source = await Bun.file(filename).text();
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root, browserTarget: true, documentShell: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const analysis = session.analyses.get(filename);

    if (!analysis) throw new Error("The managed app has no original checked analysis");

    const assetAttemptId = "11111111-1111-4111-8111-111111111111";
    const result = emitAnalysis(analysis, {
      filename,
      documentShell: true,
      browserTarget: true,
      assetAttemptId,
      compatible: { identity: "managed-app", revision: "candidate-1" },
    });

    expect(result.diagnostics).toStrictEqual([]);

    const evidence = readEmittedManagedFunctionCreationReferences(analysis, result, assetAttemptId);

    expect(evidence?.kind).toBe("complete");

    if (evidence?.kind !== "complete") throw new Error("Missing managed app creation evidence");

    const { factoryCode, functionCreations, functionCreationManifests } = evidence;

    if (!result.compatible) throw new Error("Missing compatible factory output");

    expect(factoryCode).toBe(result.compatible.factoryCode);
    expect(functionCreationManifests).toHaveLength(1);
    expect(functionCreations).toHaveLength(2);

    const manifest = functionCreationManifests[0]!;
    const ids = functionCreations.map((site) => site.siteId);
    const bytes = Buffer.from(factoryCode);
    const read = (span: { start: number; end: number }) =>
      JSON.parse(bytes.subarray(span.start, span.end).toString("utf8"));
    const parse = (text: string) =>
      readFinalManagedFunctionCreations(
        filename,
        text,
        evidence.factoryName,
        evidence.factoryPortName,
        functionCreations,
        functionCreationManifests,
      );

    expect(new Set(ids).size).toBe(2);
    expect(manifest.siteIds).toStrictEqual(ids);
    expect(manifest.emittedSiteIdTokenSpans.map(read)).toStrictEqual(ids);
    expect(functionCreations.map((site) => read(site.emittedSiteIdTokenSpan))).toStrictEqual(ids);
    expect(parse(factoryCode)?.creations.map((site) => site.siteId)).toStrictEqual(ids);

    const { start, end } = manifest.siteIdsSpan;
    const replaceManifest = (replacement: string) =>
      bytes.subarray(0, start).toString("utf8") +
      replacement +
      bytes.subarray(end).toString("utf8");

    for (const invalid of [
      JSON.stringify(ids.slice(1)),
      JSON.stringify([...ids].reverse()),
      JSON.stringify([ids[0], ids[0]]),
      JSON.stringify([0, ids[1]]),
      "[..." + JSON.stringify(ids) + "]",
      "[" + JSON.stringify(ids[0]) + ' + "",' + JSON.stringify(ids[1]) + "]",
    ]) {
      const altered = replaceManifest(invalid);

      expect(altered).not.toBe(factoryCode);
      expect(parse(altered)).toBeUndefined();
    }

    const property = functionCreations[0]!.functionName;
    const member = "[" + JSON.stringify(property) + "]";
    const changedMember = factoryCode.replace(member, '["another"]');

    expect(changedMember).not.toBe(factoryCode);
    expect(parse(changedMember)).toBeUndefined();
  } finally {
    await session.dispose();
  }
}, 180_000);

test("managed emission with unproved state facts exposes no factory use shape", async () => {
  const filename = resolve("managed-unproved-state.tsx");
  const source = `import { state } from "hesperia/client";
declare class Opaque {
  private readonly member: number;
}
export default function Page() {
  const value = state<Opaque | undefined>(undefined);
  return <div title={value() === undefined ? "empty" : "set"} />;
}`;
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const analysis = session.analyses.get(filename);

    if (!analysis) throw new Error("The unproved state fixture has no original checked analysis");

    const assetAttemptId = "11111111-1111-4111-8111-111111111111";
    const result = emitAnalysis(analysis, {
      filename,
      browserTarget: true,
      assetAttemptId,
      compatible: { identity: "unproved-state-test", revision: "candidate-1" },
    });

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.compatible?.factoryCode).toBeDefined();
    expect(result.compatible?.facts.evaluationSafe).toBe(false);
    const reference = readEmittedAnalysisReferenceSource(analysis, result);

    expect(reference?.actualCompileResult).toBe(result);
    expect(reference?.useShape).toBeUndefined();
    expect(
      readEmittedManagedFunctionCreationReferences(analysis, result, assetAttemptId),
    ).toMatchObject({
      kind: "unproved",
    });
  } finally {
    await session.dispose();
  }
}, 180_000);

test("compatible state evidence uses actual client import receivers", async () => {
  const filename = resolve("managed-state-receivers.tsx");
  const source = `import * as framework from "hesperia/client";
import { client as authoredClient } from "hesperia";

export default function Page(receiver: typeof framework) {
  const alias = framework;
  const count = alias.state(123);
  const label = authoredClient.state("ready");
  receiver.state(false);
  return <div tabIndex={count()} title={label()} />;
}`;
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const analysis = session.analyses.get(filename);

    if (!analysis?.mapOffset) throw new Error("The state fixture has no original checked analysis");

    const mapOffset = analysis.mapOffset;
    const result = emitAnalysis(analysis, {
      filename,
      browserTarget: true,
      assetAttemptId: "11111111-1111-4111-8111-111111111111",
      compatible: { identity: "state-receiver-test", revision: "candidate-1" },
    });

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.compatible?.factoryCode).toBeDefined();

    const capture = compatibleStateSiteCapture(result);

    expect(capture?.stateValuesComplete).toBe(true);
    expect(capture?.links).toHaveLength(2);

    const typesByStart = new Map(
      capture!.links.map((link) => [mapOffset(link.callAnchor!.start), link.valueType]),
    );

    expect(typesByStart.get(source.indexOf("alias.state(123)"))).toMatchObject({
      kind: "structural",
      shape: { kind: "primitive", name: "number" },
    });
    expect(typesByStart.get(source.indexOf('authoredClient.state("ready")'))).toMatchObject({
      kind: "structural",
      shape: { kind: "primitive", name: "string" },
    });
  } finally {
    await session.dispose();
  }
}, 180_000);

test("ordinary callbacks retain creation evidence while native import callers require an identity", async () => {
  const root = resolve(import.meta.dir, "../tooling/fixtures/applications/development-browser");
  const part = "export const part = 1;";
  const load = 'async function loadPart() { return await import("./part.ts"); }';
  const pages = {
    counter: `import * as client from "hesperia/client";
export default function Page() {
  const count = client.state(0);
  return <button on:click={() => count.update(value => value + 1)}>{count()}</button>;
}`,
    effect: `import * as client from "hesperia/client";
export default function Page() {
  const log = client.state("");
  client.effect(() => {
    log.update(value => value + "setup");
    return () => log.update(value => value + "cleanup");
  });
  return <output>{log()}</output>;
}`,
    namedEffect: `import * as client from "hesperia/client";
export default function Page() {
  client.effect(function listen() {});
  return <main />;
}`,
    retained: `import * as client from "hesperia/client";
export default function Page() {
  const count = client.state(0);
  function retainedIncrement() {
    [0].join();
    function localSentinel() {}
    count.update(value => value + 5);
  }
  const retainedHandler = retainedIncrement;
  return <button on:click={retainedHandler}>{count()}</button>;
}`,
    sibling: `${load}
export default function Page() { return <button on:click={() => 1}>Click</button>; }`,
    direct:
      'export default function Page() { return <button on:click={() => import("./part.ts")}>Click</button>; }',
    indirect: `${load}
export default function Page() { return <button on:click={() => loadPart()}>Click</button>; }`,
  };
  const modules = Object.entries(pages).map(([name, source]) => ({
    name,
    filename: join(root, `callback-${name}.tsx`),
    source,
  }));
  const session = await openCheckingProject(
    [
      ...modules.map(({ filename, source }) => ({ filename, source })),
      { filename: join(root, "part.ts"), source: part },
    ],
    requestTypingEvidenceCapture({ root, browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const dependencies = { "./part.ts": new Bun.CryptoHasher("sha256").update(part).digest("hex") };

    for (const { filename, name } of modules) {
      const analysis = session.analyses.get(filename);

      if (!analysis) throw new Error(`Missing checked callback fixture ${name}`);

      const assetAttemptId = crypto.randomUUID();
      const result = emitAnalysis(analysis, {
        filename,
        browserTarget: true,
        assetAttemptId,
        compatible: { identity: name, revision: "callback", dependencies },
      });
      const reference = readEmittedAnalysisReferenceSource(analysis, result);
      const shape = reference?.useShape;
      const evidence = readEmittedManagedFunctionCreationReferences(
        analysis,
        result,
        assetAttemptId,
      );

      expect(result.diagnostics).toStrictEqual([]);
      expect(result.compatible?.facts.evaluationSafe).toBe(true);

      if (name === "direct" || name === "indirect") {
        expect(shape?.complete).toBe(false);
        expect(shape?.unprovedReasons).toContain(
          "A native-use callable has no immutable generated function identity.",
        );
        expect(evidence?.kind).toBe("unproved");
        continue;
      }

      expect(shape?.complete).toBe(true);
      expect(shape?.nativeSites).toHaveLength(name === "sibling" ? 1 : 0);
      expect(evidence?.kind).toBe("complete");

      if (evidence?.kind !== "complete")
        throw new Error(`Missing emitted callback evidence for ${name}`);

      const final = readFinalManagedFunctionCreations(
        filename,
        evidence.factoryCode,
        evidence.factoryName,
        evidence.factoryPortName,
        evidence.functionCreations,
        evidence.functionCreationManifests,
      );
      const ids = evidence.functionCreations.map((site) => site.siteId);

      if (name === "counter") {
        const callbacks = evidence.functionCreations.filter(
          (site) => site.role === "component-inline",
        );
        const sources = callbacks.map(({ sourceSpan }) =>
          reference?.normalizedSource.slice(sourceSpan.start, sourceSpan.end),
        );

        expect(sources).toContain("() => count.update((value) => value + 1)");
        expect(sources).toContain("(value) => value + 1");
        expect(new Set(callbacks.map((site) => site.siteId)).size).toBe(callbacks.length);
        expect(new Set(callbacks.map((site) => site.componentPreservation)).size).toBe(1);
      }

      if (name === "effect" || name === "namedEffect") {
        const callback = name === "effect" ? "() => {" : "function listen()";
        const roles = evidence.functionCreations
          .filter(({ sourceSpan }) =>
            reference?.normalizedSource
              .slice(sourceSpan.start, sourceSpan.end)
              .startsWith(callback),
          )
          .map((site) => site.role);

        expect(roles.toSorted()).toStrictEqual(["component-inline", "rebind-result"]);
        expect(new Set(ids).size).toBe(ids.length);

        if (name === "effect") {
          for (const prefix of [
            "() => log.update",
            '(value) => value + "setup"',
            '(value) => value + "cleanup"',
          ]) {
            const nested = evidence.functionCreations.filter(({ sourceSpan }) =>
              reference?.normalizedSource
                .slice(sourceSpan.start, sourceSpan.end)
                .startsWith(prefix),
            );

            expect(nested.map((site) => site.role).toSorted()).toStrictEqual([
              "component-inline",
              "rebind-result",
            ]);
          }
        }
      }

      if (name === "retained") {
        const helper = evidence.functionCreations.find((site) => site.role === "compatible-helper");
        const nested = evidence.functionCreations.find(
          (site) => site.placement === "post-declaration" && site.ownerKind === "owner-local",
        );

        if (!helper || !nested) throw new Error("Missing regenerated helper or local declaration");

        const bytes = Buffer.from(evidence.factoryCode);
        const start = helper.emittedFunctionSpan.start;
        const end = nested.emittedOperationSpan.start;
        const prefix = bytes.subarray(start, end).toString();
        const owner = prefix
          .slice(prefix.indexOf("{") + 1)
          .trim()
          .replace(/;$/u, "");
        const parse = (text: string) =>
          readFinalManagedFunctionCreations(
            filename,
            text,
            evidence.factoryName,
            evidence.factoryPortName,
            evidence.functionCreations,
            evidence.functionCreationManifests,
          );

        expect(owner).toContain("const " + nested.ownerName);
        expect(owner).toContain("/owner");
        expect(parse(evidence.factoryCode)?.creations.map((site) => site.siteId)).toStrictEqual(
          ids,
        );

        const capture = bytes.subarray(end, nested.emittedOperationSpan.end).toString();

        for (const replacement of [
          owner.replace("/owner", "/other"),
          owner.replace("read()", "read(1)"),
          owner.replace("const ", "let "),
          owner + ", extra = 0",
          owner + "; sideEffect()",
        ]) {
          const changed = evidence.factoryCode.replace(owner, replacement);

          expect(changed).not.toBe(evidence.factoryCode);
          expect(parse(changed)).toBeUndefined();
        }

        const moved =
          bytes.subarray(0, start).toString() +
          prefix.slice(0, prefix.indexOf("{") + 1) +
          capture +
          ";" +
          owner +
          ";" +
          bytes.subarray(nested.emittedOperationSpan.end).toString();

        expect(parse(moved)).toBeUndefined();
      }

      expect(ids.length).toBeGreaterThan(0);
      expect(final?.creations.map((site) => site.siteId)).toStrictEqual(ids);
      expect(final?.manifests.flatMap((manifest) => manifest.siteIds)).toStrictEqual(ids);
    }
  } finally {
    await session.dispose();
  }
}, 180_000);

test("compatible emission binds an async native import child edge to the production use readers", async () => {
  const filename = resolve("managed-native-use-page.tsx");
  const source = `async function loadPart() {
    return await import("./part.ts");
  }
  async function usePart(Reflect: unknown) {
    return await loadPart();
  }
  export default function Page() { return <div />; }`;
  const options = {
    filename,
    browserTarget: true,
    assetAttemptId: "11111111-1111-4111-8111-111111111111",
    compatible: { identity: "native-use-test", revision: "candidate-1" },
  } as const;
  const session = await openCheckingProject(
    [
      { filename, source },
      { filename: resolve("part.ts"), source: "export const part = 1;" },
    ],
    requestTypingEvidenceCapture({ browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);
    const analysis = session.analyses.get(filename);

    if (!analysis) throw new Error("The native-use fixture has no original checked analysis");

    const result = emitAnalysis(analysis, options);
    const captured = readEmittedAnalysisReferenceSource(analysis, result);
    const factoryCode = result.compatible?.factoryCode;
    const shape = captured?.useShape;

    expect(result.diagnostics).toStrictEqual([]);
    expect(factoryCode).toBeDefined();
    expect(captured).toBeDefined();
    expect(shape?.complete).toBe(true);
    expect(shape?.factoryBoundary).toBeDefined();
    expect(shape?.nativeSites).toHaveLength(1);
    expect(shape?.qualifiedCalls).toHaveLength(1);

    const boundary = shape!.factoryBoundary!;
    const scope = readFinalManagedNativeUseFactoryScope(
      filename,
      factoryCode!,
      boundary.factoryName,
      boundary.portName,
      boundary.spanName,
    );
    const reservations = readFinalManagedNativeUseReservations(filename, factoryCode!);
    const imports = readFinalManagedImportExpressionSites(filename, factoryCode!);
    const qualifiedCallInputs = shape!.qualifiedCalls.map((edge) => ({
      edgeId: edge.edgeId,
      portName: edge.portName,
      parentSpanName: edge.parentSpanName,
      callerName: shape!.callableEntries.find(
        (callable) => callable.actualSource === edge.actualCaller,
      )!.name,
      calleeName: shape!.callableEntries.find(
        (callable) => callable.actualSource === edge.actualCallee,
      )!.name,
    }));
    const qualifiedCalls = readFinalManagedQualifiedNativeUseCalls(
      filename,
      factoryCode!,
      qualifiedCallInputs,
    );

    expect(scope).toBeDefined();
    expect(reservations).toHaveLength(1);
    expect(reservations![0]!.siteId).toBe(shape!.nativeSites[0]!.siteId);
    expect(
      imports?.filter(
        (site) =>
          site.byteSpan.start === reservations![0]!.importSpan.start &&
          site.byteSpan.end === reservations![0]!.importSpan.end,
      ),
    ).toHaveLength(1);
    expect(qualifiedCalls).toHaveLength(1);

    const tampered = factoryCode!.replace(
      `${boundary.portName}.observe`,
      `${boundary.portName}.observed`,
    );

    expect(tampered).not.toBe(factoryCode);
    expect(readFinalManagedNativeUseReservations(filename, tampered)).toBeUndefined();
    const invocation = qualifiedCalls![0]!.invocationSpan;
    const factoryBytes = new TextEncoder().encode(factoryCode!);
    const invocationStart = new TextDecoder().decode(
      factoryBytes.subarray(0, invocation.start),
    ).length;
    const invocationEnd = new TextDecoder().decode(factoryBytes.subarray(0, invocation.end)).length;
    const tamperedReflectInvocation = `${factoryCode!.slice(0, invocationStart)}Reflect.apply(() => undefined, void 0, [])${factoryCode!.slice(invocationEnd)}`;

    expect(tamperedReflectInvocation).not.toBe(factoryCode);
    expect(
      readFinalManagedQualifiedNativeUseCalls(
        filename,
        tamperedReflectInvocation,
        qualifiedCallInputs,
      ),
    ).toBeUndefined();

    const qualifiedCall = qualifiedCalls![0]!;
    const byteOffsetToCharacter = (offset: number): number =>
      new TextDecoder("utf-8", { fatal: true }).decode(factoryBytes.subarray(0, offset)).length;
    const wrapperStart = byteOffsetToCharacter(qualifiedCall.wrapperSpan.start);
    const wrapperEnd = byteOffsetToCharacter(qualifiedCall.wrapperSpan.end);
    const markerEnd = byteOffsetToCharacter(qualifiedCall.markerSpan.end);
    const markerWithExtraDeclarator = `${factoryCode!.slice(0, markerEnd)}, __markerSideEffect = sideEffect()${factoryCode!.slice(markerEnd)}`;

    expect(markerWithExtraDeclarator).not.toBe(factoryCode);
    expect(
      readFinalManagedQualifiedNativeUseCalls(
        filename,
        markerWithExtraDeclarator,
        qualifiedCallInputs,
      ),
    ).toBeUndefined();

    const wrapperText = factoryCode!.slice(wrapperStart, wrapperEnd);
    const markerTerminator = wrapperText.indexOf(";", markerEnd - wrapperStart);
    const declarations = [...wrapperText.matchAll(/\bconst\b/gu)].map((match) => match.index!);
    const pendingStart = declarations[1] ?? -1;
    const pendingTerminator = wrapperText.indexOf(";", pendingStart);

    expect(markerTerminator).toBeGreaterThanOrEqual(0);
    expect(pendingStart).toBeGreaterThan(markerTerminator);
    expect(pendingTerminator).toBeGreaterThan(pendingStart);
    const pendingInsert = wrapperStart + pendingTerminator;
    const pendingWithExtraDeclarator = `${factoryCode!.slice(0, pendingInsert)}, __pendingSideEffect = sideEffect()${factoryCode!.slice(pendingInsert)}`;

    expect(pendingWithExtraDeclarator).not.toBe(factoryCode);
    expect(
      readFinalManagedQualifiedNativeUseCalls(
        filename,
        pendingWithExtraDeclarator,
        qualifiedCallInputs,
      ),
    ).toBeUndefined();
  } finally {
    await session.dispose();
  }
}, 180_000);

test("qualified child use is incomplete when callee parameters can run authored code before body entry", async () => {
  const filename = resolve("managed-native-use-effectful-parameter.tsx");
  const source = `async function loadPart({ x }: { x: unknown }) {
    return await import("./part.ts");
  }
  async function usePart(value: { x: unknown }) {
    return await loadPart(value);
  }
  export default function Page() { return <div />; }`;
  const options = {
    filename,
    browserTarget: true,
    assetAttemptId: "11111111-1111-4111-8111-111111111111",
    compatible: { identity: "native-use-test", revision: "effectful-parameter" },
  } as const;
  const session = await openCheckingProject(
    [
      { filename, source },
      { filename: resolve("part.ts"), source: "export const part = 1;" },
    ],
    requestTypingEvidenceCapture({ browserTarget: true }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);
    const analysis = session.analyses.get(filename);

    if (!analysis) throw new Error("The native-use fixture has no original checked analysis");

    const result = emitAnalysis(analysis, options);
    const captured = readEmittedAnalysisReferenceSource(analysis, result);

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.compatible?.factoryCode).toBeDefined();
    expect(captured).toBeDefined();
    expect(captured?.useShape?.complete).toBe(false);
    expect(captured?.useShape?.unprovedReasons).toContain(
      "A native-use callable has parameter initialization that may run authored code before body entry.",
    );
  } finally {
    await session.dispose();
  }
}, 180_000);
