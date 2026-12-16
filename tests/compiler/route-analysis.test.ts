import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateModule } from "../../packages/compiler/src/generate.ts";
import { analyzeRouteModule } from "../../packages/compiler/src/index.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";

function routeSource(body: string): string {
  return `import { route } from "hesperia/routing";\n${body}\nexport default route({ guard, load: async () => { if (true) return { server: true }; }, headers: { "cache-control": "private" } });\n`;
}

test("retains literal render facts and request-member presence from the authored route", () => {
  const source = `import { route } from "hesperia/routing";
export default route({ render: { clientRender: "required", ssr: "forbidden" }, load: undefined });`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toStrictEqual([]);
  expect(result.renderPolicy?.clientRender?.value).toBe("required");
  expect(result.renderPolicy?.ssr?.value).toBe("forbidden");
  const span = result.renderPolicy!.clientRender!.span;

  expect(source.slice(span.start, span.end)).toBe('"required"');
  expect(result.requestMembers?.declarations.map((item) => item.field)).toEqual(["load"]);

  const invalid = analyzeRouteModule(
    `import { route } from "hesperia/routing"; export default route({ render: { ssr: "sometimes" } });`,
    { filename: "src/routes/+route.ts" },
  );

  expect(invalid.diagnostics.some((item) => item.code === "HES-ROUTE-RENDER")).toBe(true);
  expect(invalid.renderPolicy).toBeUndefined();
});

test("a generated guard retains dependencies reached through yield and yield delegation", async () => {
  const result = analyzeRouteModule(
    routeSource(`
const allowed = (id: string) => id === "ok";
function* delegated(id: string) { yield allowed(id); }
function* decisions(id: string) { yield; return yield* delegated(id); }
const guard = ({ params }: { params: { id: string } }) => {
  const iterator = decisions(params.id);
  iterator.next();
  return iterator.next().value;
};`),
    { filename: "src/routes/+route.ts" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact).toBeDefined();

  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-yield-artifact-"));

  try {
    await writeFile(join(temporary, "runtime-stub.mjs"), "export {};", "utf8");

    for (const item of result.artifact!.modules) {
      const generated = generateModule(item.module, {
        filename: item.filename,
        runtimeModule: "../../runtime-stub.mjs",
        source: item.source,
        clientBindings: new Map(),
      });

      await Bun.write(join(temporary, item.filename), generated.code);
    }

    const module = await import(pathToFileURL(join(temporary, "src/routes/+route.ts")).href);

    expect(module.default({ params: { id: "ok" } })).toBe(true);

    expect(module.default({ params: { id: "blocked" } })).toBe(false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test.each(["yield process.env.ALLOWED", "yield* process.env.ALLOWED"])(
  "route guards cannot hide a server read inside a generator: %s",
  (expression) => {
    const result = analyzeRouteModule(
      routeSource(
        `function* decisions() { ${expression}; } const guard = () => decisions().next().value;`,
      ),
      { filename: "src/routes/+route.ts" },
    );

    expect(result.artifact).toBeUndefined();

    expect(result.diagnostics.map((item) => item.code)).toStrictEqual(["HES-ROUTE-CAPABILITY"]);
  },
);

test("a route guard executes a helper retained by a class static field initializer", async () => {
  const source = routeSource(`
const allowed = (id: string) => id === "ok";
class Policy {
  static canView = allowed;
  static allowed(id: string) { return this.canView(id); }
}
const guard = ({ params }: { params: { id: string } }) => Policy.allowed(params.id);
`);
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact).toBeDefined();

  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-class-field-artifact-"));

  try {
    await writeFile(join(temporary, "runtime-stub.mjs"), "export {};", "utf8");

    for (const item of result.artifact!.modules) {
      const generated = generateModule(item.module, {
        filename: item.filename,
        runtimeModule: "../../runtime-stub.mjs",
        source: item.source,
        clientBindings: new Map(),
      });

      await Bun.write(join(temporary, item.filename), generated.code);
    }

    const module = await import(pathToFileURL(join(temporary, "src/routes/+route.ts")).href);

    expect(module.default({ params: { id: "ok" } })).toBe(true);

    expect(module.default({ params: { id: "blocked" } })).toBe(false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a retained class helper cannot hide a server read in a private method", () => {
  const result = analyzeRouteModule(
    routeSource(
      "class Policy { static #read() { return process.env.ALLOWED; } static allowed() { return this.#read(); } } const guard = () => Policy.allowed();",
    ),
    {
      filename: "src/routes/+route.ts",
    },
  );

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics.map((item) => item.code)).toStrictEqual(["HES-ROUTE-CAPABILITY"]);
});

test.each([
  "try { return process.env.ALLOWED; } catch { return false; }",
  "try { throw 1; } catch { return process.env.ALLOWED; }",
  "try { return true; } finally { process.env.ALLOWED; }",
  "try { throw {}; } catch ({ allowed = process.env.ALLOWED }) { return allowed; }",
  "return [...process.env.ALLOWED].length > 0;",
])("route guards cannot hide server reads in try or array spreads: %s", (body) => {
  const result = analyzeRouteModule(routeSource(`const guard = () => { ${body} };`), {
    filename: "src/routes/+route.ts",
  });

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics.map((item) => item.code)).toStrictEqual(["HES-ROUTE-CAPABILITY"]);
});

test("a catch-local process name is safe in a retained route guard", () => {
  const result = analyzeRouteModule(
    routeSource("const guard = () => { try { throw true; } catch (process) { return process; } };"),
    {
      filename: "src/routes/+route.ts",
    },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact).toBeDefined();
});

test("extracts only the referenced guard closure and excludes route-time members and side effects", () => {
  const source = routeSource(`
const serverSetup = (() => { throw new Error("must stay server-only"); })();
const guard = ({ params }: { params: { id: string } }) => params.id !== "blocked";
`);
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact?.entry.name).toBe("guard");

  const artifact = JSON.stringify(result.artifact?.modules.map((item) => item.module));

  expect(artifact).toContain("guard");

  expect(artifact).not.toContain("serverSetup");

  expect(artifact).not.toContain("server-only");

  expect(artifact).not.toContain("cache-control");

  expect(artifact).not.toContain("load");

  expect(result.artifact?.modules).toHaveLength(1);
});

test("route guard dependency analysis traverses assignments and spread arguments", () => {
  const result = analyzeRouteModule(
    [
      'import { route } from "hesperia/routing";',
      "const values = process.env.VALUES;",
      "const guard = () => { let result; result = Math.max(...values); return result; };",
      "export default route({ guard });",
    ].join("\n"),
    { filename: "src/routes/+route.ts" },
  );

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-CAPABILITY",
      message: "Route guard references server capability process.",
    }),
  );
});

test("rejects an inline route guard at its authored expression span", () => {
  const source = `import { route } from "hesperia/routing";
export default route({ guard: ({ params }) => params.id === "ok" });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });
  const diagnostic = result.diagnostics.find((item) => item.code === "HES-ROUTE-GUARD");

  expect(diagnostic).toMatchObject({
    code: "HES-ROUTE-GUARD",
    severity: "error",
    message:
      "The route guard must be a binding referenced by identifier; inline functions are not allowed.",
    span: {
      start: source.indexOf("({ params })"),
      end: source.indexOf(" });", source.indexOf("({ params })")),
    },
  });

  expect(result.artifact).toBeUndefined();
});

test("maps typed inline guards to exact authored ranges across CRLF and Unicode", () => {
  const source = `import { route } from "hesperia/routing";\r\n// 🧭 route guard\r\nexport default route({ guard: ({ params }: { params: { id: string } }) => params.id === "ok" });\r\n`;
  const start = source.indexOf("({ params }");
  const end = source.indexOf(" });", start);
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });
  const diagnostic = result.diagnostics.find((item) => item.code === "HES-ROUTE-GUARD");

  expect(diagnostic).toMatchObject({
    code: "HES-ROUTE-GUARD",
    span: { start, end },
  });

  expect(source.slice(diagnostic!.span!.start, diagnostic!.span!.end)).toBe(
    '({ params }: { params: { id: string } }) => params.id === "ok"',
  );
});

test("route and configuration type wrappers preserve the rejected guard's authored range", () => {
  const expression = "() => true";

  for (const declaration of [
    "route({ guard: () => true } satisfies Route.Declaration)",
    "route({ guard: () => true } as Route.Declaration)",
    "route({ guard: () => true }) satisfies Route.Declaration",
  ]) {
    const source = `import { route, type Route } from "hesperia/routing"; export default ${declaration};`;
    const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });
    const diagnostic = result.diagnostics.find((item) => item.code === "HES-ROUTE-GUARD");

    expect(diagnostic?.span).toStrictEqual({
      start: source.indexOf(expression),
      end: source.indexOf(expression) + expression.length,
    });
  }
});

test("accepts a route declaration without a guard and produces no browser artifact", () => {
  const source = `import { route } from "hesperia/routing";
export default route({ load: async () => ({ value: 1 }), headers: { "cache-control": "private" } });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact).toBeUndefined();
});

test("captures own route entries declarations and distinguishes proved absence", () => {
  const filename = "src/routes/[slug]/+route.ts";
  const declaredSource = [
    'import { route } from "hesperia/routing";',
    `const buildEntries = async () => [{ params: { slug: "intro" }, search: {}, inputs: {} }];`,
    "export default route({ entries: buildEntries });",
  ].join("\n");
  const declaration = "entries: buildEntries";
  const declarationStart = declaredSource.indexOf(declaration);
  const declared = analyzeRouteModule(declaredSource, { filename });

  expect(declared.diagnostics).toStrictEqual([]);
  expect(declared.entries).toStrictEqual({
    version: 1,
    declarations: [
      {
        filename,
        span: { start: declarationStart, end: declarationStart + declaration.length },
      },
    ],
  });
  expect(Object.isFrozen(declared.entries)).toBe(true);
  expect(Object.isFrozen(declared.entries?.declarations)).toBe(true);
  expect(Object.isFrozen(declared.entries?.declarations[0])).toBe(true);

  const absent = analyzeRouteModule(
    'import { route } from "hesperia/routing"; export default route({});',
    { filename },
  );

  expect(absent.diagnostics).toStrictEqual([]);
  expect(absent.entries).toStrictEqual({ version: 1, declarations: [] });

  const duplicateSource = [
    'import { route } from "hesperia/routing";',
    "const first = async () => [];",
    "const second = async () => [];",
    "export default route({ entries: first, entries: second });",
  ].join("\n");
  const duplicate = analyzeRouteModule(duplicateSource, { filename });

  expect(duplicate.entries?.declarations).toHaveLength(2);
  expect(
    duplicate.entries?.declarations.map(({ span }) => duplicateSource.slice(span.start, span.end)),
  ).toStrictEqual(["entries: first", "entries: second"]);
});

test("projects own inputs declarations without interpreting their schema behavior", () => {
  const filename = "src/routes/[slug]/+route.ts";
  const declaration = "inputs: resolveInputs()";
  const declaredSource = [
    'import { route } from "hesperia/routing";',
    `export default route({ ${declaration} });`,
  ].join("\n");
  const declarationStart = declaredSource.indexOf(declaration);
  const declared = analyzeRouteModule(declaredSource, { filename });

  expect(declared.diagnostics).toStrictEqual([]);
  expect(declared.inputs).toStrictEqual({
    version: 1,
    declarations: [
      {
        filename,
        span: { start: declarationStart, end: declarationStart + declaration.length },
      },
    ],
  });

  const absent = analyzeRouteModule(
    'import { route } from "hesperia/routing"; export default route({});',
    { filename },
  );

  expect(absent.diagnostics).toStrictEqual([]);
  expect(absent.inputs).toStrictEqual({ version: 1, declarations: [] });

  const uninspectable = analyzeRouteModule(
    'import { route } from "hesperia/routing"; export default route({ ...configuration, inputs: resolveInputs() });',
    { filename },
  );

  expect(uninspectable.diagnostics).toContainEqual(
    expect.objectContaining({ code: "HES-ROUTE-SHAPE", severity: "error" }),
  );
  expect(uninspectable.inputs).toBeUndefined();

  const duplicateSource = [
    'import { route } from "hesperia/routing";',
    "const guard = () => true;",
    "export default route({ inputs: firstInputs, inputs: secondInputs, guard });",
  ].join("\n");
  const duplicateDeclaration = "inputs: secondInputs";
  const duplicate = analyzeRouteModule(duplicateSource, { filename });

  expect(duplicate.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-INPUTS",
      severity: "error",
      span: {
        start: duplicateSource.indexOf(duplicateDeclaration),
        end: duplicateSource.indexOf(duplicateDeclaration) + duplicateDeclaration.length,
      },
    }),
  );
  expect(duplicate.inputs?.declarations).toHaveLength(2);
  expect(duplicate.artifact).toBeUndefined();
});

test("entries and inputs spans retain authored property names and TypeScript expressions", () => {
  const entries = '"entries": buildEntries as typeof buildEntries';
  const inputs = "inputs: resolveInputs()!";
  const source = [
    'import { route } from "hesperia/routing";',
    "const buildEntries = async () => [];",
    "export default route({ " + entries + ", " + inputs + " });",
  ].join("\n");
  const analysis = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(analysis.diagnostics).toStrictEqual([]);

  for (const [projection, declaration] of [
    [analysis.entries, entries],
    [analysis.inputs, inputs],
  ] as const) {
    expect(projection?.declarations).toHaveLength(1);
    const span = projection!.declarations[0]!.span;

    expect(source.slice(span.start, span.end)).toBe(declaration);
  }
});

test("captures exact literal tags and refuses unproved route declarations", () => {
  const filename = "src/routes/+route.ts";
  const inspect = (member: string) =>
    analyzeRouteModule(
      `import { route } from "hesperia/routing"; export default route({ ${member} });`,
      { filename },
    ).tagProjection;

  expect(inspect("")).toStrictEqual({ version: 1, kind: "none" });
  expect(inspect('tags: ["a", " a ", "A", "a"]')).toStrictEqual({
    version: 1,
    kind: "literal",
    tags: ["a", " a ", "A"],
  });
  expect(inspect("tags: []")).toStrictEqual({ version: 1, kind: "literal", tags: [] });

  const localConstant = analyzeRouteModule(
    'import { route } from "hesperia/routing"; const name = "fixed"; export default route({ tags: [name, "fixed"] });',
    { filename },
  );

  expect(localConstant.tagProjection).toStrictEqual({
    version: 1,
    kind: "literal",
    tags: ["fixed"],
  });
  const laterConstant = analyzeRouteModule(
    'import { route } from "hesperia/routing"; export default route({ tags: [name] }); const name = "late";',
    { filename },
  );

  expect(laterConstant.tagProjection).toStrictEqual({ version: 1, kind: "unproved" });

  for (const member of ['tags: ["a", ""]', 'tags: ["a", 1]', 'tags: [, "a"]', "tags: value"])
    expect(inspect(member)).toStrictEqual({ version: 1, kind: "unproved" });
});

test("projects only literal route headers with authored source correlation", () => {
  const filename = "src/routes/+route.ts";
  const absentSource = `import { route } from "hesperia/routing";
export default route({});
`;
  const absent = analyzeRouteModule(absentSource, { filename });

  expect(absent.headerProjection).toStrictEqual({ version: 1, kind: "none" });
  expect(Object.isFrozen(absent.headerProjection)).toBe(true);

  const emptySource = `import { route } from "hesperia/routing";
export default route({ headers: {} });
`;
  const empty = analyzeRouteModule(emptySource, { filename });

  expect(empty.headerProjection).toMatchObject({ version: 1, kind: "literal", entries: [] });

  if (empty.headerProjection?.kind !== "literal") throw new Error("Expected empty literal headers");

  expect(Object.isFrozen(empty.headerProjection.entries)).toBe(true);

  const headerDeclaration = [
    'headers: { "X-First": "one", ',
    '"Set-Cookie": "sid=one; Expires=Wed, 21 Oct 2030 07:28:00 GMT", ',
    '"set-cookie": "prefs=dark; Expires=Wed, 21 Oct 2030 07:28:00 GMT", ',
    '"x-first": "two" }',
  ].join("");
  const literalSource = `import { route } from "hesperia/routing";
export default route({ ${headerDeclaration} });
`;
  const literal = analyzeRouteModule(literalSource, { filename });
  const literalProjection = literal.headerProjection;
  const headerStart = literalSource.indexOf(headerDeclaration);

  expect(literal.diagnostics).toStrictEqual([]);
  expect(literalProjection).toMatchObject({
    version: 1,
    kind: "literal",
    entries: [
      ["X-First", "one"],
      ["Set-Cookie", "sid=one; Expires=Wed, 21 Oct 2030 07:28:00 GMT"],
      ["set-cookie", "prefs=dark; Expires=Wed, 21 Oct 2030 07:28:00 GMT"],
      ["x-first", "two"],
    ],
  });

  if (literalProjection?.kind !== "literal") throw new Error("Expected literal header projection");

  expect(literalProjection.declaration).toStrictEqual({
    source: `${filename}:${headerStart}-${headerStart + headerDeclaration.length}`,
    filename,
    span: { start: headerStart, end: headerStart + headerDeclaration.length },
  });
  expect(Object.isFrozen(literalProjection)).toBe(true);
  expect(Object.isFrozen(literalProjection.declaration)).toBe(true);
  expect(Object.isFrozen(literalProjection.declaration.span)).toBe(true);
  expect(Object.isFrozen(literalProjection.entries)).toBe(true);
  expect(literalProjection.entries.every((entry) => Object.isFrozen(entry))).toBe(true);

  for (const headers of [
    "headers: headerValues",
    "headers: { ...headerValues }",
    'headers: { ["x-custom"]: "private" }',
    'headers: { get "x-custom"() { return "private"; } }',
    "headers: { xCustom }",
    'headers: { "__proto__": null }',
    'headers: { "x-custom": 1 }',
    'headers: { "x-first": "one" }, headers: { "x-last": "two" }',
    'headers: { "Set-Cookie": "sid=one", "Set-Cookie": "sid=two" }',
    '__proto__: { headers: { "x-custom": "private" } }',
  ]) {
    const source = `import { route } from "hesperia/routing";
export default route({ ${headers} });
`;
    const result = analyzeRouteModule(source, { filename });

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.headerProjection?.kind).toBe("unproved");

    if (result.headerProjection?.kind === "unproved") {
      expect("entries" in result.headerProjection).toBe(false);
      expect(Object.isFrozen(result.headerProjection)).toBe(true);
      expect(Object.isFrozen(result.headerProjection.declarations)).toBe(true);
    }
  }
});

test("rejects route configuration spreads and computed properties instead of hiding a guard", () => {
  const spread = `import { route } from "hesperia/routing";
const guard = () => true;
const settings = { guard };
export default route({ ...settings });
`;
  const computed = `import { route } from "hesperia/routing";
const guard = () => true;
export default route({ ["guard"]: guard });
`;

  for (const source of [spread, computed]) {
    const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "HES-ROUTE-SHAPE", severity: "error" }),
    );

    expect(result.headerProjection).toBeUndefined();

    expect(result.artifact).toBeUndefined();
  }
});

test("fails closed for a host-runtime import reached by the guard", () => {
  const source = `import { route } from "hesperia/routing";
import fs from "node:fs";
const guard = () => fs.existsSync("/private");
export default route({ guard });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-CAPABILITY",
      severity: "error",
      message: "Route guard imports server capability node:fs.",
      span: { start: source.indexOf("import fs"), end: expect.any(Number) },
    }),
  );

  expect(result.artifact).toBeUndefined();
});

test("follows host capability references in guard parameter defaults", () => {
  const source = `import { route } from "hesperia/routing";
const guard = (allowed = process.env.ALLOWED === "yes") => allowed;
export default route({ guard });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-CAPABILITY",
      severity: "error",
      message: "Route guard references server capability process.",
    }),
  );

  expect(result.artifact).toBeUndefined();
});

test("follows relative app imports by binding and keeps unrelated declarations out", () => {
  const route = `import { route } from "hesperia/routing";
import { guard } from "../guards.ts";
export default route({ guard, load: async () => ({ server: true }) });
`;
  const guards = `import { redirect } from "hesperia/routing";
import { allowed } from "./policy.ts";
export const guard = ({ params }: { params: { id: string } }) => allowed(params.id) || redirect("/login");
export const serverOnly = () => process.env.SECRET;
`;
  const policy = `export function allowed(id: string) { return id !== "blocked"; }
export const unrelated = () => process.env.SECRET;
`;
  const result = analyzeRouteModule(route, {
    filename: "src/routes/+route.ts",
    modules: [
      { filename: "src/routes/+route.ts", source: route },
      { filename: "src/guards.ts", source: guards },
      { filename: "src/policy.ts", source: policy },
    ],
  });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact?.modules.map((item) => item.filename)).toStrictEqual([
    "src/guards.ts",
    "src/policy.ts",
    "src/routes/+route.ts",
  ]);

  const artifact = JSON.stringify(result.artifact?.modules.map((item) => item.module));

  expect(artifact).toContain("allowed");

  expect(artifact).toContain("redirect");

  expect(artifact).not.toContain("serverOnly");

  expect(artifact).not.toContain("unrelated");

  expect(artifact).not.toContain("process");
});

test.each([
  {
    name: "a missing named export",
    routeImport: "import { canView as guard } from '../policy.ts'",
    modules: [
      {
        filename: "src/policy.ts",
        source: "export const allowed = () => true;\n",
      },
    ],
    diagnosticFilename: "src/routes/+route.ts",
    diagnosticStatement: "import { canView as guard } from '../policy.ts'",
    diagnosticMessage: "Module ../policy.ts does not export canView.",
  },
  {
    name: "a named re-export whose target is absent from the source snapshot",
    routeImport: 'import { canView as guard } from "../guard-barrel.ts";',
    modules: [
      {
        filename: "src/guard-barrel.ts",
        source: `// authored prefix 🧭
type SnapshotPrefix = string;
export const before: SnapshotPrefix = "before";
export { canView } from './missing-policy.ts'`,
      },
    ],
    diagnosticFilename: "src/guard-barrel.ts",
    diagnosticStatement: "export { canView } from './missing-policy.ts'",
    diagnosticMessage:
      "Route guard dependency ./missing-policy.ts is missing from the immutable module snapshot.",
  },
  {
    name: "a cyclic named re-export",
    routeImport: 'import { canView as guard } from "../guard-a.ts";',
    modules: [
      {
        filename: "src/guard-a.ts",
        source: 'export { canView } from "./guard-b.ts";\n',
      },
      {
        filename: "src/guard-b.ts",
        source: `// authored prefix 🧭
type SnapshotPrefix = string;
export const before: SnapshotPrefix = "before";
export { canView } from "./guard-a.ts";
export const after: SnapshotPrefix = "after";
`,
      },
    ],
    diagnosticFilename: "src/guard-b.ts",
    diagnosticStatement: 'export { canView } from "./guard-a.ts";',
    diagnosticMessage: "Module ./guard-a.ts does not export canView.",
  },
])("rejects a route guard with $name", (scenario) => {
  const routeFilename = "src/routes/+route.ts";
  const route = `import { route } from "hesperia/routing";\n${scenario.routeImport}\nexport default route({ guard });\n`;
  const modules = [{ filename: routeFilename, source: route }, ...scenario.modules];
  const diagnosticSource =
    scenario.diagnosticFilename === routeFilename
      ? route
      : scenario.modules.find((module) => module.filename === scenario.diagnosticFilename)?.source;

  if (!diagnosticSource) throw new Error("Expected diagnostic source is absent from the fixture");

  const start = diagnosticSource.indexOf(scenario.diagnosticStatement);

  expect(start).toBeGreaterThan(0);

  const result = analyzeRouteModule(route, { filename: routeFilename, modules });

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics).toStrictEqual([
    {
      code: "HES-ROUTE-RESOLVE",
      severity: "error",
      message: scenario.diagnosticMessage,
      span: { start, end: start + scenario.diagnosticStatement.length },
      filename: scenario.diagnosticFilename,
    },
  ]);
});

test("rejects unknown third-party imports instead of guessing client eligibility", () => {
  const source = `import { route } from "hesperia/routing";
import { check } from "auth-package";
const guard = ({ params }) => check(params.id);
export default route({ guard });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-UNRESOLVED",
      message: "Route guard dependency auth-package is not a proven client module.",
    }),
  );

  expect(result.artifact).toBeUndefined();
});

test("uses the shared resolver's browser package condition and retains direct and transitive imports", async () => {
  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-package-conditions-"));

  try {
    const routeFilename = join(temporary, "src/routes/+route.ts");

    await mkdir(join(temporary, "src/routes"), { recursive: true });

    await mkdir(join(temporary, "node_modules/route-policy"), { recursive: true });

    const route = `import { route } from "hesperia/routing";
import { guard } from "route-policy";
export default route({ guard });
`;

    await writeFile(
      join(temporary, "node_modules/route-policy/package.json"),
      JSON.stringify({
        name: "route-policy",
        exports: {
          ".": {
            browser: "./browser.ts",
            import: "./import.ts",
            default: "./default.ts",
          },
        },
      }),
      "utf8",
    );

    await writeFile(
      join(temporary, "node_modules/route-policy/browser.ts"),
      `import { allowed } from "./policy.ts";
export const guard = ({ params }: { params: { id: string } }) => allowed(params.id);
`,
      "utf8",
    );

    await writeFile(
      join(temporary, "node_modules/route-policy/policy.ts"),
      `export function allowed(id: string) { return id !== "blocked"; }
export const unrelated = () => process.env.SECRET;
`,
      "utf8",
    );

    await writeFile(
      join(temporary, "node_modules/route-policy/import.ts"),
      `export const guard = () => process.env.IMPORT_ONLY;
`,
      "utf8",
    );

    await writeFile(
      join(temporary, "node_modules/route-policy/default.ts"),
      `export const guard = () => process.env.DEFAULT_ONLY;
`,
      "utf8",
    );

    const resolver = new ModuleResolver(temporary, new Map([[routeFilename, route]]), "production");
    const result = analyzeRouteModule(route, { filename: routeFilename, resolution: resolver });

    expect(result.diagnostics).toStrictEqual([]);

    expect(result.artifact?.modules.map((item) => item.filename)).toEqual([
      join(temporary, "node_modules/route-policy/browser.ts"),
      join(temporary, "node_modules/route-policy/policy.ts"),
      routeFilename,
    ]);

    const artifact = JSON.stringify(result.artifact?.modules.map((item) => item.module));

    expect(artifact).toContain("allowed");

    expect(artifact).not.toContain("IMPORT_ONLY");

    expect(artifact).not.toContain("DEFAULT_ONLY");

    expect(artifact).not.toContain("unrelated");

    expect(artifact).not.toContain("process");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reports a host capability retained by a resolver-selected package entry", async () => {
  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-package-host-"));

  try {
    const routeFilename = join(temporary, "src/routes/+route.ts");

    await mkdir(join(temporary, "src/routes"), { recursive: true });

    await mkdir(join(temporary, "node_modules/route-policy"), { recursive: true });

    const route = `import { route } from "hesperia/routing";
import { guard } from "route-policy";
export default route({ guard });
`;

    await writeFile(
      join(temporary, "node_modules/route-policy/package.json"),
      JSON.stringify({ name: "route-policy", exports: { ".": { browser: "./browser.ts" } } }),
      "utf8",
    );

    const browserFilename = join(temporary, "node_modules/route-policy/browser.ts");

    await writeFile(browserFilename, `export const guard = () => process.env.ALLOWED;\n`, "utf8");

    const resolver = new ModuleResolver(temporary, new Map([[routeFilename, route]]), "production");
    const result = analyzeRouteModule(route, { filename: routeFilename, resolution: resolver });

    expect(result.artifact).toBeUndefined();

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-ROUTE-CAPABILITY",
        filename: browserFilename,
        message: "Route guard references server capability process.",
      }),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reports unresolved host capability from a relative guard module on that module", () => {
  const route = `import { route } from "hesperia/routing";
import { guard } from "../guard.ts";
export default route({ guard });
`;
  const guard = `export const guard = () => process.env.ALLOWED === "yes";
`;
  const result = analyzeRouteModule(route, {
    filename: "src/routes/+route.ts",
    modules: [
      { filename: "src/routes/+route.ts", source: route },
      { filename: "src/guard.ts", source: guard },
    ],
  });

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-CAPABILITY",
      filename: "src/guard.ts",
      message: "Route guard references server capability process.",
    }),
  );

  expect(result.artifact).toBeUndefined();
});

test("rejects a host capability reached through a named guard re-export", () => {
  const route = `import { route } from "hesperia/routing";
import { canView as guard } from "../guard-barrel.ts";
export default route({ guard });
`;
  const guardBarrel = `export { canView } from "./private-guard.ts";
`;
  const privateGuard = `export const canView = () => process.env.SECRET === "yes";
`;
  const result = analyzeRouteModule(route, {
    filename: "src/routes/+route.ts",
    modules: [
      { filename: "src/routes/+route.ts", source: route },
      { filename: "src/guard-barrel.ts", source: guardBarrel },
      { filename: "src/private-guard.ts", source: privateGuard },
    ],
  });

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-CAPABILITY",
      filename: "src/private-guard.ts",
      message: "Route guard references server capability process.",
    }),
  );
});

test("classifies co-declared bindings independently of a server-only sibling", () => {
  const source = `import { route } from "hesperia/routing";
const guard = () => true, serverOnly = (() => { if (true) return process.env.SECRET; })();
export default route({ guard, load: async () => ({ serverOnly }) });
`;
  const result = analyzeRouteModule(source, { filename: "src/routes/+route.ts" });

  expect(result.diagnostics).toStrictEqual([]);

  const artifact = JSON.stringify(result.artifact?.modules.map((item) => item.module));

  expect(artifact).toContain("guard");

  expect(artifact).not.toContain("serverOnly");

  expect(artifact).not.toContain("process");
});

test("generated guard closure executes through emitted modules without route-time side effects", async () => {
  const route = `import { route } from "hesperia/routing";
import { guard } from "../guards.ts";
globalThis.__hesperiaRouteSideEffect = true;
export default route({ guard, load: async () => { if (globalThis.__hesperiaRouteLoad) throw new Error("load ran"); return { value: 1 }; }, headers: { "x-route": "server" } });
`;
  const guards = `export function guard({ params }: { params: { id: string } }) { return params.id === "ok"; }
export const unrelated = () => { throw new Error("unrelated declaration ran"); };
`;
  const result = analyzeRouteModule(route, {
    filename: "src/routes/+route.ts",
    modules: [
      { filename: "src/routes/+route.ts", source: route },
      { filename: "src/guards.ts", source: guards },
    ],
  });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact).toBeDefined();

  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-artifact-"));

  try {
    await writeFile(join(temporary, "runtime-stub.mjs"), "export {};", "utf8");

    for (const item of result.artifact!.modules) {
      expect(item.map).toBeDefined();

      const generated = generateModule(item.module, {
        filename: item.filename,
        runtimeModule: "../../runtime-stub.mjs",
        source: item.source,
        clientBindings: new Map(),
      });
      const output = join(temporary, item.filename);

      await Bun.write(output, generated.code);

      if (item.filename.endsWith("+route.ts"))
        expect(generated.code).toContain("export default guard");

      expect(generated.code).not.toContain("__hesperiaRouteSideEffect");

      expect(generated.code).not.toContain("__hesperiaRouteLoad");

      expect(generated.code).not.toContain("unrelated");
    }

    const module = await import(
      `${pathToFileURL(join(temporary, "src/routes/+route.ts")).href}?route-test=${Date.now()}`
    );

    expect(module.default({ params: { id: "ok" } })).toBe(true);

    expect(module.default({ params: { id: "blocked" } })).toBe(false);

    expect(
      (globalThis as { __hesperiaRouteSideEffect?: unknown }).__hesperiaRouteSideEffect,
    ).toBeUndefined();
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("follows a relative default-exported guard through generated modules", async () => {
  const route = `import { route } from "hesperia/routing";
import guard from "../guard.ts";
export default route({ guard });
`;
  const guard = `const guard = () => true;
export default guard;
`;
  const result = analyzeRouteModule(route, {
    filename: "src/routes/+route.ts",
    modules: [
      { filename: "src/routes/+route.ts", source: route },
      { filename: "src/guard.ts", source: guard },
    ],
  });

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.artifact?.entry.name).toBe("guard");

  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-default-artifact-"));

  try {
    await writeFile(join(temporary, "runtime-stub.mjs"), "export {};", "utf8");

    for (const item of result.artifact!.modules) {
      const generated = generateModule(item.module, {
        filename: item.filename,
        runtimeModule: "../../runtime-stub.mjs",
        source: item.source,
        clientBindings: new Map(),
      });

      await Bun.write(join(temporary, item.filename), generated.code);
    }

    const module = await import(
      `${pathToFileURL(join(temporary, "src/routes/+route.ts")).href}?default-route-test=${Date.now()}`
    );

    expect(module.default()).toBe(true);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a route guard lazily imports and executes a finite helper dependency closure", async () => {
  const temporary = await mkdtemp(join(resolve(import.meta.dir), "route-dynamic-artifact-"));
  const loadKey = `__hesperiaRouteGuardLoad_${randomUUID()}`;
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  const previousLoadCount = globals[loadKey];

  try {
    globals[loadKey] = 0;
    const route = routeSource(`const guard = async ({ params }: { params: { id: string } }) => {
  const policy = await import("../policy.ts");
  return policy.allowed(params.id);
};`);
    const policy = `const globals = globalThis as unknown as Record<string, number>;
const key = ${JSON.stringify(loadKey)};
globals[key] = (globals[key] ?? 0) + 1;
export { allowed } from "./policy-base.ts";
`;
    const policyBase = `export const allowed = (id: string) => id === "ok";
`;
    const filename = "src/routes/+route.ts";
    const result = analyzeRouteModule(route, {
      filename,
      modules: [
        { filename, source: route },
        { filename: "src/policy.ts", source: policy },
        { filename: "src/policy-base.ts", source: policyBase },
      ],
    });

    expect(result.diagnostics).toStrictEqual([]);

    expect(result.artifact).toBeDefined();

    for (const item of result.artifact!.modules) {
      const generated = generateModule(item.module, {
        filename: item.filename,
        runtimeModule: pathToFileURL(
          resolve(import.meta.dir, "../../packages/hesperia/src/runtime/index.ts"),
        ).href,
        source: item.source,
        clientBindings: new Map(),
      });

      await Bun.write(join(temporary, item.filename), generated.code);
    }

    const module = await import(pathToFileURL(join(temporary, "src/routes/+route.ts")).href);

    expect(globals[loadKey]).toBe(0);

    expect(await module.default({ params: { id: "ok" } })).toBe(true);

    expect(globals[loadKey]).toBe(1);

    expect(await module.default({ params: { id: "blocked" } })).toBe(false);

    expect(globals[loadKey]).toBe(1);
  } finally {
    if (previousLoadCount === undefined) delete globals[loadKey];
    else globals[loadKey] = previousLoadCount;

    await rm(temporary, { recursive: true, force: true });
  }
});

test("route guards reject dynamic imports without a statically enumerable target set", () => {
  const result = analyzeRouteModule(
    routeSource(`const guard = async ({ params }: { params: { target: string } }) => {
  const policy = await import(params.target);
  return policy.allowed;
};`),
    { filename: "src/routes/+route.ts" },
  );

  expect(result.artifact).toBeUndefined();

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-CAPABILITY-DYNAMIC",
      severity: "error",
      message:
        "A route guard dynamic import must have a complete, statically enumerable target set.",
    }),
  );
});
