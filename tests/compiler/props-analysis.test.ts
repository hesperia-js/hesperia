import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { openCheckingProject } from "../../packages/compiler/src/checking.ts";
import { analyzeComponentProps } from "../../packages/compiler/src/props-analysis.ts";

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

test("does not claim untyped functions as component prop contracts", async () => {
  const result = await analyze("function helper(value: string) { return value; }");

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.byParameterStart).toStrictEqual({});
});

test("keeps component contracts tied to each project when file names repeat", async () => {
  const modules = (field: string) => [
    {
      filename: "brand-first.tsx",
      source:
        'import type { Component } from "hesperia"; export const First = (props: Component.Props<{ done: () => void }>) => <span />;',
    },
    {
      filename: "brand-next.tsx",
      source: `import type { Component } from "hesperia";
declare const local: unique symbol;
function Foreign(other: { readonly [local]?: { fake: boolean } }) { return null; }
export function Next(props: Component.Props<{ ${field}: number }>) { return <span />; }`,
    },
  ];

  for (const field of ["count", "total"]) {
    const sources = modules(field);
    const session = await openCheckingProject(sources);

    try {
      const results = sources.map(({ filename, source }) => {
        const analysis = session.analyses.get(filename)!.componentProps!;

        expect(analysis.diagnostics).toStrictEqual([]);
        expect(Object.keys(analysis.byParameterStart)).toStrictEqual([
          String(source.indexOf("props:")),
        ]);

        return Object.values(analysis.byParameterStart)[0]!.props;
      });

      expect(results).toStrictEqual([
        { done: { kind: "callback", optional: false } },
        { [field]: { kind: "value", optional: false } },
      ]);
    } finally {
      await session.dispose();
    }
  }
});
