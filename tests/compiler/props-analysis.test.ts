import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { API } from "typescript/unstable/async";
import { openCheckingProject } from "../../packages/compiler/src/checking.ts";
import {
  analyzeComponentProps,
  createTrustedPropsBrandReader,
} from "../../packages/compiler/src/props-analysis.ts";

async function analyze(source: string) {
  const filename = "props-analysis.tsx";
  const session = await openCheckingProject([{ filename, source }]);
  const absolute = resolve(filename);
  const view = session.views.get(absolute.replaceAll("\\", "/").toLowerCase());
  const result = await analyzeComponentProps(session.project!, absolute, view?.mapOffset);

  await session.dispose();

  return result;
}

async function analyzeModules(modules: readonly { filename: string; source: string }[]) {
  const filename = modules[0]!.filename;
  const session = await openCheckingProject(modules);
  const absolute = resolve(filename);
  const view = session.views.get(absolute.replaceAll("\\", "/").toLowerCase());
  const result = await analyzeComponentProps(session.project!, absolute, view?.mapOffset);

  await session.dispose();

  return result;
}

test("recovers aliases and preserves optional callback/value semantics", async () => {
  const source = `
    import { type Component } from "hesperia";
    type Props<T> = {
      optionalCallback?: T;
      requiredValue: string;
      requiredCallback: () => void;
      requiredUndefined: (() => void) | undefined;
      bind?: { read(): string };
    };
    function Child(props: Component.Props<Props<() => string>>) {
      return <span>{props.requiredValue()}</span>;
    }
  `;
  const result = await analyze(source);
  const key = String(source.indexOf("props: Component"));

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.byParameterStart[key]?.props).toStrictEqual({
    optionalCallback: { kind: "value", optional: true },
    requiredValue: { kind: "value", optional: false },
    requiredCallback: { kind: "callback", optional: false },
    requiredUndefined: { kind: "value", optional: false },
    bind: { kind: "binding", optional: true },
  });
});

test("handles destructured and contextually typed component parameters", async () => {
  const source = `
    import { type Component } from "hesperia";
    type ChildProps = { value?: number; done: () => void };
    function Destructured({ value }: Component.Props<ChildProps>) {
      return <span>{value()}</span>;
    }
    const Contextual: Component<ChildProps> = (props) => <span>{props.value()}</span>;
  `;
  const result = await analyze(source);

  expect(result.diagnostics).toStrictEqual([]);

  expect(Object.values(result.byParameterStart)).toHaveLength(2);

  const entries = Object.values(result.byParameterStart).map((item) => item.props);

  expect(entries).toContainEqual({
    value: { kind: "value", optional: true },
    done: { kind: "callback", optional: false },
  });

  expect(
    Object.keys(result.byParameterStart).some((key) => Number(key) === source.indexOf("props)")),
  ).toBe(true);
});

test("resolves imported prop aliases through the native project", async () => {
  const result = await analyzeModules([
    {
      filename: "props-import.tsx",
      source: `
        import { type Component } from "hesperia";
        import type { ImportedProps } from "./props-imported.ts";
        function Child(props: Component.Props<ImportedProps>) {
          return <span>{props.value()}</span>;
        }
      `,
    },
    {
      filename: "props-imported.ts",
      source: "export type ImportedProps = { value: string; done?: () => void };",
    },
  ]);

  expect(result.diagnostics).toStrictEqual([]);

  expect(Object.values(result.byParameterStart)[0]?.props).toStrictEqual({
    value: { kind: "value", optional: false },
    done: { kind: "value", optional: true },
  });
});

test("follows renamed Component imports and ignores foreign ComponentProps brands", async () => {
  const result = await analyzeModules([
    {
      filename: "props-renamed.tsx",
      source: `
        import { type Component as C } from "hesperia";
        import type { ForeignProps } from "./props-foreign.ts";
        function Child(props: C.Props<{ done?: () => string }>) {
          return <span>{props.done()?.()}</span>;
        }
        function Foreign(props: ForeignProps) {
          return <span />;
        }
      `,
    },
    {
      filename: "props-foreign.ts",
      source: `
        declare const componentPropsType: unique symbol;
        type ForeignComponentProps<P> = { readonly [componentPropsType]?: P };
        export type ForeignProps = ForeignComponentProps<{ forged: string }>;
      `,
    },
  ]);
  const entries = Object.values(result.byParameterStart);

  expect(entries).toHaveLength(1);

  expect(entries[0]?.props).toStrictEqual({
    done: { kind: "value", optional: true },
  });
});

test("keeps constrained generic properties and rejects open index contracts", async () => {
  const source = `
    import { type Component } from "hesperia";
    function Constrained<P extends { value: string }>(props: Component.Props<P>) {
      return <span>{props.value()}</span>;
    }
    function Open<P extends Record<string, unknown>>(props: Component.Props<P>) {
      return <span />;
    }
  `;
  const result = await analyze(source);
  const constrainedKey = String(source.indexOf("props: Component"));

  expect(result.byParameterStart[constrainedKey]?.props).toStrictEqual({
    value: { kind: "value", optional: false },
  });

  expect(result.diagnostics).toHaveLength(1);

  expect(result.diagnostics[0]?.code).toBe("HES-PROPS");

  expect(result.diagnostics[0]?.message).toContain("named properties");
});

test("runtime prop contracts skip an erased TypeScript receiver", async () => {
  const source = `
    import type { Component } from "hesperia";
    type Named = Component.Props<{ label: string }>;
    type Indexed = Component.Props<Record<string, string>>;
    function ReceiverOnly(this: Indexed) { return null; }
    function Card(this: void, props: Named) { return <span>{props.label()}</span>; }
    const Render = function (this: void, input: Named) { return input.label(); };
    function Ordinary(thisValue: Named) { return thisValue.label(); }
    function Invalid(this: void, values: Indexed) { return null; }
  `;
  const result = await analyze(source);

  expect(Object.keys(result.byParameterStart)).toHaveLength(3);

  for (const name of ["props", "input", "thisValue"]) {
    const start = source.indexOf(`${name}: Named`);

    expect(result.byParameterStart[String(start)]?.props).toStrictEqual({
      label: { kind: "value", optional: false },
    });
  }

  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.code).toBe("HES-PROPS");
  expect(result.diagnostics[0]?.span?.start).toBe(source.indexOf("values: Indexed"));
});

test("does not claim untyped functions as component prop contracts", async () => {
  const result = await analyze("function helper(value: string) { return value; }");

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.byParameterStart).toStrictEqual({});
});

test("same-path checking Projects use only their own JSX prop brand issuer", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-prop-brand-owner-"));
  const source = `
    import type { FirstProps, SecondProps } from "hesperia/runtime";
    export function First(props: FirstProps<{ first: string }>) { return props; }
    export function Second(props: SecondProps<{ second: number }>) { return props; }
  `;
  const modules = ["first.ts", "second.ts"].map((name) => ({ filename: join(root, name), source }));
  const open = (issuer: "first" | "second") =>
    openCheckingProject(modules, {
      root,
      additionalFiles: [
        {
          filename: join(root, `runtime-${issuer}.d.ts`),
          source: `
            declare module "prop-brand-issuer" {
              const first: unique symbol;
              const second: unique symbol;
              export type FirstProps<P> = { readonly [first]?: P };
              export type SecondProps<P> = { readonly [second]?: P };
              export type ComponentProps<P> = { readonly [${issuer}]?: P };
              export type PagePropsBrand<P> = P;
              export type StaticPagePropsBrand<P> = P;
            }
            declare module "hesperia/runtime" {
              export type {
                FirstProps, SecondProps, ComponentProps, PagePropsBrand, StaticPagePropsBrand,
              } from "prop-brand-issuer";
            }
          `,
        },
      ],
    });

  let first: Awaited<ReturnType<typeof open>> | undefined;
  let second: Awaited<ReturnType<typeof open>> | undefined;

  try {
    first = await open("first");
    second = await open("second");

    for (const [session, issuer, name] of [
      [first, "first", "FirstProps"],
      [second, "second", "SecondProps"],
    ] as const) {
      const parameterStart = source.indexOf(`props: ${name}`);

      for (const module of modules) {
        const result = session.analyses.get(module.filename)?.componentProps;

        expect(result?.diagnostics).toStrictEqual([]);
        expect(Object.keys(result?.byParameterStart ?? {})).toStrictEqual([String(parameterStart)]);
        expect(result?.byParameterStart[parameterStart]?.props).toStrictEqual({
          [issuer]: { kind: "value", optional: false },
        });
      }
    }

    const firstProject = first.project!;
    const secondProject = second.project!;
    const firstRead = createTrustedPropsBrandReader(firstProject);
    const secondRead = createTrustedPropsBrandReader(secondProject);
    const firstBrands = await firstRead();
    const secondBrands = await secondRead();
    const jsxPath = join(root, ".hesperia", "jsx.d.ts");

    expect(firstBrands.component.size).toBe(1);
    expect(secondBrands.component.size).toBe(1);
    expect(firstBrands.helperSource).toBe(await firstProject.program.getSourceFile(jsxPath));
    expect(secondBrands.helperSource).toBe(await secondProject.program.getSourceFile(jsxPath));
    expect(secondBrands.helperSource).not.toBe(firstBrands.helperSource);
    expect(await firstRead()).toBe(firstBrands);
    expect(await secondRead()).toBe(secondBrands);
  } finally {
    try {
      await Promise.all([first?.dispose(), second?.dispose()]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("a native Project without the JSX helper captures no JSX prop brands", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-no-jsx-brand-"));
  const config = join(root, "tsconfig.json");
  const filename = join(root, "component.ts");
  const source = `
    declare const marker: unique symbol;
    export type ComponentProps<P> = { readonly [marker]?: P };
    export function Candidate(props: ComponentProps<{ value: string }>) { return props; }
  `;
  const api = new API({ cwd: root });
  let snapshot: Awaited<ReturnType<API["updateSnapshot"]>> | undefined;

  try {
    await writeFile(config, JSON.stringify({ files: ["component.ts"] }));
    await writeFile(filename, source);

    snapshot = await api.updateSnapshot({ openProjects: [config] });

    const project = snapshot.getProject(config)!;

    expect((await project.program.getSourceFile(filename))?.text).toBe(source);
    const helper = await project.program.getSourceFile(join(root, ".hesperia", "jsx.d.ts"));

    expect(helper ?? null).toBeNull();

    const readTrustedBrands = createTrustedPropsBrandReader(project);
    const brands = await readTrustedBrands();

    expect(brands.helperSource).toBeUndefined();
    expect(brands.component.size).toBe(0);
    expect(brands.pageProps.size).toBe(0);
    expect(brands.staticPageProps.size).toBe(0);
    expect(brands.pageRouteDataSources.size).toBe(0);
    expect(await readTrustedBrands()).toBe(brands);
    expect(await analyzeComponentProps(project, filename)).toStrictEqual({
      byParameterStart: {},
      diagnostics: [],
    });
  } finally {
    try {
      await snapshot?.dispose();
    } finally {
      try {
        await api.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});
