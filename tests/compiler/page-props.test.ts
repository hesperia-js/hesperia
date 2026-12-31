import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { generatePageDeclarations } from "../../packages/compiler/src/page-types.ts";
import {
  authoredDefaultPagePropsCapture,
  checkingView,
  checkingViewRouteLoadCapture,
} from "../../packages/compiler/src/checking-view.ts";
import { normalizeFilename } from "../../packages/compiler/src/utils.ts";
import { resolveRoutePlan } from "../../packages/tooling/src/route-plan.ts";
import {
  checkProjectModules,
  checkedRouteModeSession,
  openCheckingProject,
} from "../../packages/compiler/src/checking.ts";
import { openTerminalCliProject } from "../../packages/compiler/src/terminal-cli.ts";
import { analyzeCheckedRouteLoad } from "../../packages/compiler/src/tooling.ts";
import { compileProjectModules } from "../../packages/compiler/src/project-compilation.ts";

const root = resolve(import.meta.dir, "../..");

test("explicit route loader checking retains the authored configuration and pattern", () => {
  const source =
    "import { route } from 'hesperia/routing'; export default route<'/users/[id]'>({ load: async ({ request }) => ({ item: 'own' as const, path: new URL(request.url).pathname }) });";
  const view = checkingView(source, "src/routes/users/[id]/+route.ts", false);
  const capture = checkingViewRouteLoadCapture(view);
  const projection = capture?.projections[0];

  expect(capture?.complete).toBe(true);
  expect(capture?.projections).toHaveLength(1);
  expect(projection?.authoredPatternText).toBe("'/users/[id]'");
  expect(
    view.source.slice(
      projection!.generatedConfigurationSpan.start,
      projection!.generatedConfigurationSpan.end,
    ),
  ).toContain("load:");
  expect(
    view.source.slice(
      projection!.generatedTypeArgumentsSpan.start,
      projection!.generatedTypeArgumentsSpan.end,
    ),
  ).toContain(`typeof ${projection!.identifier}`);

  const position = source.indexOf("request.url");
  const generated = view.generatedOffset(position);

  expect(view.source.slice(generated, generated + "request.url".length)).toBe("request.url");
  expect(view.mapOffset(generated)).toBe(position);
});

test("adjacent route statements capture one configuration", () => {
  const source =
    "import { route } from 'hesperia/routing';export default route<'/x'>({ load: () => 1 });";
  const view = checkingView(source, "src/routes/x/+route.ts", false);
  const capture = checkingViewRouteLoadCapture(view);

  expect(capture?.complete).toBe(true);
  expect(capture?.projections).toHaveLength(1);
});

test("explicit tag type arguments are not rewritten as route patterns", () => {
  const source =
    "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; export default route<Tags>({ tags: ['news'] });";
  const view = checkingView(source, "src/routes/+route.ts", false);

  expect(view.source).toBe(source);
  expect(checkingViewRouteLoadCapture(view)?.projections).toHaveLength(0);
});

test("standalone tag declarations preserve potential loaders and scanner context", () => {
  const filename = "src/routes/news/+route.ts";
  const header =
    "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; const load=()=>7;";
  const authored = header + "export default route<Tags>({ tags:['news'] });";
  const scanned = checkingView(authored, filename, false, {
    routeId: "/news",
    routePattern: "/news",
    routeMode: "request",
  });

  expect(checkingViewRouteLoadCapture(scanned)?.projections).toHaveLength(1);

  for (const declaration of [
    "route<'/news'>({tags:['news']})",
    "route<Tags>({tags:['news'],load})",
    "route<Tags, typeof load>({tags:['news'],load})",
    "route<Tags>({tags:['news'],['load']: load})",
    "route<Tags>({tags:['news'],...{load}})",
    "route<Tags>({tags:['news'],entries:()=>[]})",
  ]) {
    const input = header + "export default " + declaration + ";";
    const view = checkingView(input, filename, false);

    expect(checkingViewRouteLoadCapture(view)?.projections).toHaveLength(1);
    const offset = input.indexOf("tags:");

    expect(view.mapOffset(view.generatedOffset(offset))).toBe(offset);
  }
});

test("page checking supports imported aliases and named query interfaces", async () => {
  const result = await checkProjectModules(
    [
      {
        filename: "src/page-inputs.ts",
        source: `import type { Page } from "hesperia";
interface Filters { tab?: string }
export type Inputs = Page.Props<{ queryParams: Filters }>;`,
      },
      {
        filename: "src/routes/users/[id]/+page.tsx",
        source: `import type { Inputs } from "../../../page-inputs";
export default function User(props: Inputs) { return <span>{props.params.id}:{props.queryParams().get("tab")}</span>; }`,
      },
    ],
    { root },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("only the default Page parameter receives route loaders in the request checker", async () => {
  const page = (useLocalAlias: boolean) => `import type { Page } from "hesperia";

type Inputs = Page.Props<{ queryParams: { tab?: string }; routeData?: { label: "authored" } }>;

${useLocalAlias ? "function Screen(props: Inputs): unknown;\nfunction" : "export default function"} Screen(props: Inputs) {
  const id: string = props.params.id;
  const value: "loader" = props.routeData["/"]().value;
  return <main>{id}{value}</main>;
}

function Related(props: Inputs) {
  function increment(Screen: number) {
    return ++Screen;
  }

  function incrementLocal() {
    let Screen = 0;
    return ++Screen;
  }

  function incrementCaught() {
    try {
      throw 0;
    } catch (Screen) {
      if (typeof Screen === "number") return ++Screen;
      throw Screen;
    }
  }

  const id: string = props.params.id;
  const tab: string | null = props.queryParams().get("tab");
  const label: "authored" | undefined = props.routeData()?.label;
  return <aside>{id}{tab}{label}{increment(id.length)}{incrementLocal()}{incrementCaught()}</aside>;
}

${useLocalAlias ? "const Local = Screen; let Selected = Local; export { Selected as default };" : ""}`;
  const result = await checkProjectModules(
    [
      {
        filename: "src/routes/+route.ts",
        source:
          'import { route } from "hesperia/routing"; export default route({ load: () => ({ value: "loader" as const }) });',
      },
      { filename: "src/routes/direct/[id]/+page.tsx", source: page(false) },
      { filename: "src/routes/alias/[id]/+page.tsx", source: page(true) },
    ],
    {
      root,
      routeSelections: [
        {
          filename: resolve(root, "src/routes/+route.ts"),
          routeId: "/",
          pattern: "/",
          modes: ["request"],
        },
      ],
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("direct eval preserves route loaders for stable Page defaults", async () => {
  const result = await checkProjectModules(
    [
      {
        filename: "src/routes/+route.ts",
        source:
          'import { route } from "hesperia/routing"; export default route({ load: () => ({ value: "loader" as const }) });',
      },
      {
        filename: "src/routes/arrow/+page.tsx",
        source: `import type { Page } from "hesperia";
export default (props: Page.Props) => {
  const value: "loader" = props.routeData["/"]().value;
  return <main>{value}{Number(eval("1"))}</main>;
};`,
      },
      {
        filename: "src/routes/constant/+page.tsx",
        source: `import type { Page } from "hesperia";
const Screen = (props: Page.Props) => {
  const value: "loader" = props.routeData["/"]().value;
  return <main>{value}{Number(eval("1"))}</main>;
};
const Selected = Screen;
export { Selected as default };`,
      },
      {
        filename: "src/routes/named/+page.tsx",
        source: `import type { Page } from "hesperia";
export default function Screen(props: Page.Props) {
  const value: "loader" = props.routeData["/"]().value;
  return <main>{value}{Number(eval("1"))}</main>;
}`,
      },
      {
        filename: "src/routes/mutable/+page.tsx",
        source: `import type { Page } from "hesperia";
let Screen = (props: Page.Props<{ queryParams: {}; routeData?: { label: string } }>) => <main>{props.routeData()?.label}</main>;
const Replacement = () => <main>Replacement</main>;
eval("Screen = Replacement");
export { Screen as default };`,
      },
    ],
    {
      root,
      routeSelections: [
        {
          filename: resolve(root, "src/routes/+route.ts"),
          routeId: "/",
          pattern: "/",
          modes: ["request"],
        },
      ],
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("Page.Props retains an authored routeData prop when no route loader supplies one", async () => {
  const source = `import type { Page } from "hesperia";
type PageRouteDataProps = true extends true ? { readonly routeData?: { label: string } } : {};
export default function Example(props: Page.Props<{ queryParams: {} } & PageRouteDataProps>) {
  const label: string | undefined = props.routeData()?.label;
  return <span>{label}</span>;
}`;
  const result = await compileProjectModules(
    [{ filename: "src/routes/example/+page.tsx", source }],
    { root },
  );

  expect(result.checking.diagnostics).toStrictEqual([]);
  expect(result.modules.get("src/routes/example/+page.tsx")?.code).toMatch(
    /routeData:\s*\{\s*kind: "value",\s*optional: true/,
  );
});

test("an explicitly required page binding remains required in compiled metadata", async () => {
  const filename = "src/routes/[id]/+page.tsx";
  const result = await compileProjectModules(
    [
      {
        filename,
        source: `import type { Page } from "hesperia";
export default function User(props: Page.Props<{ queryParams: {}; bind: { focus(): void } }>) { return <span>{props.params.id}</span>; }`,
      },
    ],
    { root },
  );

  expect(result.checking.diagnostics).toStrictEqual([]);

  expect(result.modules.get(filename)?.code).toMatch(
    /bind:\s*\{\s*kind: "binding",\s*optional: false/,
  );
});

test("StaticPage.Props checks route strings and selected entry inputs as plain values", async () => {
  const routeFilename = "src/routes/posts/[slug]/+route.ts";
  const pageFilename = "src/routes/posts/[slug]/+page.tsx";
  const mismatchRouteFilename = "src/routes/articles/[slug]/+route.ts";
  const mismatchPageFilename = "src/routes/articles/[slug]/+page.tsx";
  const rootRouteFilename = "src/routes/+route.ts";
  const implicitPageFilename = "src/routes/implicit/+page.tsx";
  const emptyEntriesRouteFilename = "src/routes/empty-entries/+route.ts";
  const emptyEntriesPageFilename = "src/routes/empty-entries/+page.tsx";
  const resolution = resolveRoutePlan(
    [
      {
        clientRender: { value: "forbidden", source: "static page test" },
        ssr: { value: "forbidden", source: "static page test" },
        stream: { value: "forbidden", source: "static page test" },
        ssg: { value: "required", source: "static page test" },
        hydration: { value: "forbidden", source: "static page test" },
      },
    ],
    {
      version: 1,
      identity: "page-props-static-fixture",
      provenance: "tests/compiler/page-props.test.ts",
      clientRender: false,
      supportedPlans: [
        {
          producer: "ssg",
          activation: "none",
          delivery: "complete",
          hydrationMismatch: "fatal",
        },
      ],
    },
  );

  if (resolution.kind !== "admissible-plan" || resolution.plan.producer !== "ssg")
    throw new Error("The route plan did not select the fixture's static producer");

  const mode = resolution.plan.producer === "ssg" ? "static" : "request";
  const session = await openCheckingProject(
    [
      {
        filename: routeFilename,
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route<'/posts/[slug]'>({",
          "  entries: async () => [{",
          "    params: { slug: 'welcome' },",
          "    search: { tab: 'intro' },",
          "    inputs: { locale: 'en' as const },",
          "  }] as const,",
          "  load: async ({ request, inputs, tags }) => {",
          "    const noRequest: undefined = request;",
          "    const locale: 'en' | 'pt' = inputs.locale;",
          "    if (locale === 'pt') return tags.result(new Response('moved'), []);",
          '    const payload = { value: "item", tags: ["payload"] };',
          "    return tags.result({ title: locale, kind: 'post' as const, payload }, ['latest']);",
          "  },",
          "});",
        ].join("\n"),
      },
      {
        filename: mismatchRouteFilename,
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route<'/articles/[slug]'>({",
          "  entries: async () => [{",
          "    params: { slug: 'release' },",
          "    search: { tab: 'preview' },",
          "    inputs: { locale: 'en' as const },",
          "  }] as const,",
          "});",
        ].join("\n"),
      },
      {
        filename: emptyEntriesRouteFilename,
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route<'/empty-entries'>({ entries: async () => [] as const });",
        ].join("\n"),
      },
      {
        filename: rootRouteFilename,
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route<'/'>({});",
        ].join("\n"),
      },
      {
        filename: pageFilename,
        source: [
          "import type { StaticPage } from 'hesperia';",
          "export default function PostsPage(props: StaticPage.Props<'/posts/[slug]', { locale: 'en' | 'pt' }>) {",
          "  const slug: string = props.params.slug;",
          "  const locale: 'en' | 'pt' = props.inputs.locale;",
          "  const title: string = props.routeData['/posts/[slug]']().title;",
          "  const kind: 'post' = props.routeData['/posts/[slug]']().kind;",
          "  const values: string[] = props.routeData['/posts/[slug]']().payload.tags;",
          "  const value: string = props.routeData['/posts/[slug]']().payload.value;",
          "  // @ts-expect-error The loader's payload array has string elements.",
          "  const invalid: number[] = props.routeData['/posts/[slug]']().payload.tags;",
          "  void [kind, value, values, invalid];",
          "  // @ts-expect-error Page data contains the payload alone.",
          "  props.routeData['/posts/[slug]']().tags;",
          "  // @ts-expect-error Static page inputs do not expose the live query accessor.",
          "  props.queryParams();",
          "  return <span>{slug}:{locale}:{title}</span>;",
          "}",
        ].join("\n"),
      },
      {
        filename: mismatchPageFilename,
        source: [
          "import type { StaticPage } from 'hesperia';",
          "export default function ArticlePage(props: StaticPage.Props<'/posts/[slug]', { locale: 'en' | 'pt' }>) {",
          "  const slug: string = props.params.slug;",
          "  return <span>{slug}</span>;",
          "}",
        ].join("\n"),
      },
      {
        filename: implicitPageFilename,
        source: [
          "import type { StaticPage } from 'hesperia';",
          "export default function ImplicitPage(props: StaticPage.Props<'/implicit', { locale?: string }>) {",
          "  const locale: string | undefined = props.inputs.locale;",
          "  return <span>{locale}</span>;",
          "}",
        ].join("\n"),
      },
      {
        filename: emptyEntriesPageFilename,
        source: [
          "import type { StaticPage } from 'hesperia';",
          "export default function EmptyEntriesPage(props: StaticPage.Props<'/empty-entries', { locale: 'en' | 'pt' }>) {",
          "  const locale: 'en' | 'pt' = props.inputs.locale;",
          "  return <span>{locale}</span>;",
          "}",
        ].join("\n"),
      },
    ],
    {
      root,
      routeSelections: [
        {
          filename: resolve(root, routeFilename),
          routeId: "/posts/[slug]",
          pattern: "/posts/[slug]",
          modes: [mode],
          matchedPageRouteIds: ["/posts/[slug]"],
        },
        {
          filename: resolve(root, mismatchRouteFilename),
          routeId: "/articles/[slug]",
          pattern: "/articles/[slug]",
          modes: [mode],
          matchedPageRouteIds: ["/articles/[slug]"],
        },
        {
          filename: resolve(root, rootRouteFilename),
          routeId: "/",
          pattern: "/",
          modes: [mode],
          matchedPageRouteIds: ["/implicit"],
        },
        {
          filename: resolve(root, emptyEntriesRouteFilename),
          routeId: "/empty-entries",
          pattern: "/empty-entries",
          modes: [mode],
          matchedPageRouteIds: ["/empty-entries"],
        },
      ],
    },
  );

  try {
    const staticSession = checkedRouteModeSession(session, "static");

    if (!staticSession) throw new Error("The selected static checking session is unavailable");

    const wrongPatternModule = staticSession.result.modules.find((module) =>
      module.filename.endsWith(mismatchPageFilename),
    );

    expect(
      wrongPatternModule?.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.code === "TS2339" &&
          diagnostic.message.includes("'params'"),
      ),
    ).toBe(true);

    const optionalInputModule = staticSession.result.modules.find((module) =>
      module.filename.endsWith(implicitPageFilename),
    );

    expect(
      optionalInputModule?.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.code === "TS2339" &&
          diagnostic.message.includes("'inputs'"),
      ),
    ).toBe(true);

    const otherErrors = staticSession.result.modules
      .filter(
        (module) =>
          !module.filename.endsWith(mismatchPageFilename) &&
          !module.filename.endsWith(implicitPageFilename),
      )
      .flatMap((module) => module.diagnostics)
      .filter((diagnostic) => diagnostic.severity === "error");

    expect(otherErrors).toStrictEqual([]);

    const pageProps = staticSession.analyses.get(pageFilename)?.componentProps?.byParameterStart;
    const metadata = Object.values(pageProps ?? {})[0];

    expect(metadata?.props).toMatchObject({
      params: { kind: "plain", optional: false },
      inputs: { kind: "plain", optional: false },
      routeData: { kind: "plain", optional: false },
    });
  } finally {
    await session.dispose();
  }
});

test.each([
  [
    "default declaration",
    [
      "export default function PostPage(props: StaticPage.Props<'/posts/[slug]', { locale: 'en' | 'pt' }>) {",
      "  return <span />;",
      "}",
    ].join("\n"),
  ],
  [
    "local function alias",
    [
      "function PostPage(props: StaticPage.Props<'/posts/[slug]', { locale: 'en' | 'pt' }>) {",
      "  return <span />;",
      "}",
      "export { PostPage as default };",
    ].join("\n"),
  ],
  [
    "local const alias",
    [
      "export const PostPage = (props: StaticPage.Props<'/posts/[slug]', { locale: 'en' | 'pt' }>) => <span />;",
      "export { PostPage as default };",
    ].join("\n"),
  ],
])(
  "page declarations keep source imports separate from checking-only aliases: %s",
  (_form, component) => {
    const routeFilename = "src/routes/posts/[slug]/+route.ts";
    const pageFilename = "src/routes/posts/[slug]/+page.tsx";
    const pageSpecifier = "./src/routes/posts/[slug]/+page";
    const pageSource = ["import type { StaticPage } from 'hesperia';", component].join("\n");
    const modules = [
      {
        filename: routeFilename,
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route<'/posts/[slug]'>({ entries: async () => [{ params: { slug: 'welcome' }, search: {}, inputs: { locale: 'en' as const } }] as const });",
        ].join("\n"),
      },
      { filename: pageFilename, source: pageSource },
    ];
    const normalizedPageFilename = normalizeFilename(resolve(root, pageFilename));
    const capture = authoredDefaultPagePropsCapture(normalizedPageFilename, pageSource);

    expect(capture.complete).toBe(true);

    const sourceDeclarations = generatePageDeclarations(modules, { root });

    expect(sourceDeclarations.routeError).toBeUndefined();
    expect(sourceDeclarations.declaration.source).toContain(
      'typeof import("' + pageSpecifier + '").default',
    );
    expect(sourceDeclarations.declaration.source).not.toContain(capture.alias);

    const checkingDeclarations = generatePageDeclarations(modules, {
      root,
      authoredPagePropsAliases: new Map([[normalizedPageFilename, capture.alias]]),
    });

    expect(checkingDeclarations.routeError).toBeUndefined();
    expect(checkingDeclarations.declaration.source).toContain(
      'import("' + pageSpecifier + '").' + capture.alias,
    );
    expect(checkingDeclarations.declaration.source).not.toContain(
      'typeof import("' + pageSpecifier + '").default',
    );
    expect(checkingDeclarations.staticPageInputs.get("/posts/[slug]")).toBe(
      "__hesperia_static_page_inputs_0",
    );
  },
);

test("Page.Props supplies immutable route params and declared native query names", async () => {
  const source =
    'import type { Page as P } from "hesperia"; export default function UserPage(props: P.Props<{ queryParams: { page?: string; filter?: string }; ordinaryProp?: string }>) { const id: string = props.params.id; const page: string | null = props.queryParams().get("page"); const all: string[] = props.queryParams().getAll("filter"); const present: boolean = props.queryParams().has("page"); const ordinary: string | undefined = props.ordinaryProp(); return <span>{id}{page}{all}{present}{ordinary}</span>; }';

  expect(
    (await checkProjectModules([{ filename: "src/routes/[id]/+page.tsx", source }], { root }))
      .diagnostics,
  ).toStrictEqual([]);
});

test("a page declaration named Page still receives the inferred route params", async () => {
  const source =
    'import type { Page } from "hesperia"; export default function Page(props: Page.Props) { const id: string = props.params.id; props.params.missing; return <span>{id}</span>; }';
  const result = await checkProjectModules(
    [{ filename: "src/routes/users/[id]/+page.tsx", source }],
    {
      root,
    },
  );

  expect(result.diagnostics.filter((item) => item.code === "TS2339")).toHaveLength(1);

  expect(result.diagnostics.find((item) => item.code === "TS2339")?.message).toContain("missing");
});

test("Page.Props rejects unknown route and query names", async () => {
  const source =
    'import type { Page } from "hesperia"; export default function UserPage(props: Page.Props<{ queryParams: { page?: string } }>) { props.params.missing; props.queryParams().get("filter"); return <span />; }';
  const result = await checkProjectModules([{ filename: "src/routes/[id]/+page.tsx", source }], {
    root,
  });

  expect(result.diagnostics.filter((item) => item.code === "TS2339")).toHaveLength(1);

  expect(result.diagnostics.filter((item) => item.code === "TS2345")).toHaveLength(1);
});

test("Page.Props rejects non-string query declarations", async () => {
  const modules = ["number", "boolean", "{ value: string }", "string[]"].map((type, index) => ({
    filename: `src/routes/invalid${index}/+page.tsx`,
    source: `import type { Page } from "hesperia"; export default function Invalid(props: Page.Props<{ queryParams: { page?: ${type} } }>) { return <span>{props.queryParams().get("page")}</span>; }`,
  }));
  const declarations = ["number", "boolean", "{ value: string }", "string[]"].map(
    (type, index) => ({
      filename: `src/invalid${index}.ts`,
      source: `import type { Page } from "hesperia"; export type Invalid = Page.Props<{queryParams: {page?: ${type}}}>;`,
    }),
  );
  const result = await checkProjectModules([...modules, ...declarations], { root });

  for (const module of result.modules) {
    if (module.filename.endsWith(".ts")) {
      expect(module.diagnostics.some((item) => item.code === "TS2344")).toBe(true);

      continue;
    }

    expect(module.diagnostics.some((item) => item.code === "TS2344")).toBe(true);
    expect(module.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "HES-PROPS",
        message: expect.stringContaining("page must be string"),
      }),
    );
  }
});

test("a foreign Page.Props resolving to never cannot issue Page query diagnostics", async () => {
  const filename = "src/routes/foreign/+page.tsx";
  const source = [
    'import type { Page } from "./foreign";',
    "export default function Foreign(props: Page.Props<{ queryParams: { page?: number } }>) {",
    "  return <span>{props.queryParams}</span>;",
    "}",
  ].join("\n");
  const result = await checkProjectModules([{ filename, source }], {
    root,
    additionalFiles: [
      {
        filename: "src/routes/foreign/foreign.d.ts",
        source: "export declare namespace Page { type Props<T> = never; }",
      },
    ],
  });

  expect(result.diagnostics.some((item) => item.code === "TS2339")).toBe(true);
  expect(result.diagnostics.some((item) => item.code === "HES-PROPS")).toBe(false);
});

test("generated optional parameters and catch-all arrays are checked through current root declarations", async () => {
  const required = "src/routes/files/[...path]/+page.tsx";
  const optional = "src/routes/docs/[[lang]]/[[...tail]]/+page.tsx";
  const result = await checkProjectModules(
    [
      {
        filename: required,
        source: `import type { Page } from "hesperia";
export default function Files(props: Page.Props) { const path: readonly string[] = props.params.path; return <span>{path.join("/")}</span>; }`,
      },
      {
        filename: optional,
        source: `import type { Page } from "hesperia";
export default function Docs({ params }: Page.Props) { const language: string | undefined = params.lang; const tail: readonly string[] | undefined = params.tail; return <span>{language}:{tail?.join("/")}</span>; }`,
      },
    ],
    {
      root,
      additionalFiles: [
        {
          filename: "hesperia.d.ts",
          source:
            "// HESPERIA GENERATED PAGE ROUTES\nexport {};\ndeclare global { type __hesperia_page_route_0 = {wrong: number}; }",
        },
      ],
    },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const invalid = await checkProjectModules(
    [
      {
        filename: required,
        source: `import type { Page } from "hesperia";
export default function Files(props: Page.Props) { props.params.path.push("x"); props.params.path = []; return <span />; }`,
      },
    ],
    { root },
  );

  expect(invalid.diagnostics.filter((item) => item.code === "TS2339")).toHaveLength(1);

  expect(invalid.diagnostics.filter((item) => item.code === "TS2540")).toHaveLength(1);
});

test("page prop metadata keeps params and query views plain while ordinary props retain Component.Props", async () => {
  const source =
    'import type { Page } from "hesperia"; export default function UserPage(props: Page.Props<{ queryParams: { page?: string }; ordinaryProp?: string }>) { return <span>{props.params.id}{props.queryParams().get("page")}{props.ordinaryProp()}</span>; }';
  const result = await compileProjectModules([{ filename: "src/routes/[id]/+page.tsx", source }], {
    root,
  });

  expect(result.checking.diagnostics).toStrictEqual([]);

  const code = result.modules.get("src/routes/[id]/+page.tsx")?.code ?? "";

  expect(code).toContain('params: {\n\t\tkind: "plain"');

  expect(code).toContain('queryParams: {\n\t\tkind: "plain"');

  expect(code).toContain('ordinaryProp: {\n\t\tkind: "value"');

  expect(code).toContain("optional: true");

  const ordinary = await compileProjectModules(
    [
      {
        filename: "src/components/route-data.tsx",
        source: [
          'import type { Component } from "hesperia";',
          "export function Ordinary(props: Component.Props<{ routeData: { value: string }; routeDataCallback: () => string }>) {",
          "const value: string = props.routeData().value;",
          "const callback: string = props.routeDataCallback();",
          "return <span>{value}{callback}</span>;",
          "}",
        ].join("\n"),
      },
    ],
    { root },
  );

  expect(ordinary.checking.diagnostics).toStrictEqual([]);

  const ordinaryCode = ordinary.modules.get("src/components/route-data.tsx")?.code ?? "";

  expect(ordinaryCode).toContain('routeData: {\n\t\tkind: "value"');

  expect(ordinaryCode).toContain('routeDataCallback: {\n\t\tkind: "callback"');
});

test("a render-policy-only route supplies no routeData prop to the installed async Page", async () => {
  const page = "src/routes/users/[id]/+page.tsx";
  const starterRoute = new URL(
    "../../packages/create-hesperia/templates/frontend/src/routes/+route.ts",
    import.meta.url,
  );
  const installedApp = new URL("../package/fixtures/installed-app/", import.meta.url);
  const result = await compileProjectModules(
    [
      { filename: "src/routes/+route.ts", source: await Bun.file(starterRoute).text() },
      { filename: "api.ts", source: await Bun.file(new URL("api.ts", installedApp)).text() },
      { filename: page, source: await Bun.file(new URL(page, installedApp)).text() },
    ],
    { root },
  );

  expect(result.checking.diagnostics).toStrictEqual([]);

  const code = result.modules.get(page)?.code ?? "";

  expect(code).toMatch(/params:\s*\{\s*kind: "plain"/u);
  expect(code).toMatch(/queryParams:\s*\{\s*kind: "plain"/u);
  expect(code).not.toMatch(/routeData:\s*\{\s*kind:/u);
});

test("Page route context applies to runtime props and leaves the receiver annotation intact", () => {
  const view = checkingView(
    "export default function Screen(this: Page.Props, props: Page.Props) { return null; }",
    "src/routes/+page.tsx",
    false,
    { pageRouteContext: "SelectedPageRoute" },
  );

  expect(view.diagnostics).toStrictEqual([]);
  expect(view.source).toContain("this: Page.Props, props:");
  expect(view.source).toContain(
    'props: import("hesperia/runtime").AtPageRoute<Page.Props, SelectedPageRoute>',
  );

  const source =
    "function Screen(props: Page.Props = missingProps()) { return props.routeData; } export { Screen as default };";
  const browser = checkingView(source, "src/routes/+page.tsx", false, {
    pageRouteContext: "SelectedPageRoute",
  });

  expect(browser.diagnostics).toStrictEqual([]);
  expect(browser.source).toContain(
    'props: import("hesperia/runtime").AtPageRoute<Page.Props, SelectedPageRoute> = missingProps()',
  );
  expect(browser.mapOffset(browser.source.indexOf("missingProps"))).toBe(
    source.indexOf("missingProps"),
  );
  expect(checkingViewRouteLoadCapture(browser)?.pageLoaderParameterStart).toBeUndefined();
});

test("ordinary Page loader data is scoped to the default parameter", async () => {
  const filename = "src/routes/users/[id]/+page.tsx";
  const routeFilename = "src/routes/users/[id]/+route.ts";
  const pattern = "/users/[id]";
  const source = `import type { Page } from "hesperia";
type Filters = { tab?: string };
type HelperProps = Page.Props<{ queryParams: Filters; routeData?: { label: "authored" } }>;

function Screen(props: Page.Props<{ queryParams: Filters }>) {
  const id: string = props.params.id;
  const tab: string | null = props.queryParams().get("tab");
  const label: "loaded" = props.routeData["/users/[id]"]().label;
  return <main>{id}{tab}{label}</main>;
}

const Selected = Screen;
export { Selected as default };

function Related(props: HelperProps) {
  function increment(Screen: number) {
    return ++Screen;
  }

  const id: string = props.params.id;
  const tab: string | null = props.queryParams().get("tab");
  const label: "authored" | undefined = props.routeData()?.label;
  return <aside>{id}{tab}{label}{increment(id.length)}</aside>;
}`;
  const session = await openCheckingProject(
    [
      {
        filename: routeFilename,
        source: `import { route } from "hesperia/routing";
export default route({ load: () => ({ label: "loaded" as const }) });`,
      },
      { filename, source },
    ],
    {
      root,
      routeSelections: [
        { filename: resolve(root, routeFilename), routeId: pattern, pattern, modes: ["request"] },
      ],
    },
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const rows = session.analyses.get(filename)?.componentProps?.byParameterStart;
    const page = rows?.[String(source.indexOf("props: Page.Props"))];
    const helper = rows?.[String(source.indexOf("props: HelperProps"))];

    expect(page?.props).toMatchObject({
      params: { kind: "plain", optional: false },
      queryParams: { kind: "plain", optional: false },
      routeData: { kind: "plain", optional: false },
    });
    expect(helper?.props).toMatchObject({
      params: { kind: "plain", optional: false },
      queryParams: { kind: "plain", optional: false },
      routeData: { kind: "value", optional: true },
    });
  } finally {
    await session.dispose();
  }
});

test("only an eligible Page implementation receives the selected request loader", async () => {
  const route = "src/routes/+route.ts";
  const declaration = `import type { Page } from "hesperia";
type Inputs = Page.Props<{ queryParams: {}; routeData?: { value: "authored" } }>;`;
  const overloaded = `${declaration}
function Screen(props: Inputs): unknown;
function Screen(props: Inputs) {
  const value: "loaded" = props.routeData["/"]().value;
  return <main>{value}</main>;
}
export { Screen as default };`;
  const receiver = `${declaration}
function Screen(this: void, props: Inputs): unknown;
function Screen(this: void, props: Inputs) {
  const value: "loaded" = props.routeData["/"]().value;
  return <main>{value}</main>;
}
export { Screen as default };`;
  const mixed = `import type { Page } from "hesperia";
function Screen(props: Page.Props): unknown;
function Screen<T>(props: Page.Props, extra: { readonly tag: T }): unknown;
function Screen(props: Page.Props) {
  type Loader = Parameters<typeof Screen>[0]["routeData"]["/"];
  const result: ReturnType<Loader> = props.routeData["/"]();
  const value: "loaded" = result.value;
  return <main>{value}</main>;
}
export { Screen as default };`;
  const defaulted = `import type { Page } from "hesperia";
function missingProps(): never { throw new Error("Page props were missing"); }
function Screen(props: Page.Props = missingProps()) {
  const value: "loaded" = props.routeData["/"]().value;
  return <main>{value}</main>;
}
export { Screen as default };`;
  const generic = `${declaration}
export default function Generic<T>(props: Inputs) {
  const value: "authored" | undefined = props.routeData()?.value;
  return <main>{value}</main>;
}`;
  const multiple = `${declaration}
export default function Multiple(props: Inputs, extra?: string) {
  const value: "authored" | undefined = props.routeData()?.value;
  return <main>{value}{extra}</main>;
}`;
  const pages = [
    { filename: "src/routes/overloaded/+page.tsx", source: overloaded },
    { filename: "src/routes/receiver/+page.tsx", source: receiver },
    { filename: "src/routes/mixed/+page.tsx", source: mixed },
    { filename: "src/routes/defaulted/+page.tsx", source: defaulted },
    { filename: "src/routes/generic/+page.tsx", source: generic },
    { filename: "src/routes/multiple/+page.tsx", source: multiple },
  ];
  const session = await openCheckingProject(
    [
      {
        filename: route,
        source:
          'import { route } from "hesperia/routing"; export default route({ load: () => ({ value: "loaded" as const }) });',
      },
      ...pages,
    ],
    {
      root,
      routeSelections: [
        { filename: resolve(root, route), routeId: "/", pattern: "/", modes: ["request"] },
      ],
    },
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    for (const { filename, source } of pages) {
      const rows = session.analyses.get(filename)?.componentProps?.byParameterStart;
      const start = source.lastIndexOf("props:");

      expect(Object.keys(rows ?? {})).toStrictEqual([String(start)]);
      expect(rows?.[String(start)]?.props.routeData).toMatchObject(
        source === overloaded || source === receiver || source === mixed || source === defaulted
          ? { kind: "plain", optional: false }
          : { kind: "value", optional: true },
      );
    }
  } finally {
    await session.dispose();
  }
});

test("Page.Props infers exact own and ancestor loader results, including async values and undefined", async () => {
  const modules = [
    {
      filename: "src/routes/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({ root: 'root' as const }) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/users/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: async ({ request }) => ({",
        "count: 7 as const,",
        "missing: undefined,",
        "date: new Date(0),",
        "mapping: new Map([['key', 5] as const]),",
        "members: new Set(['item' as const]),",
        "path: new URL(request.url).pathname,",
        "}) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/users/[id]/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<'/users/[id]'>({ load: async ({ request }) => ({",
        "item: 'own' as const,",
        "path: new URL(request.url).pathname,",
        "}) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/empty/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; export default route({ load: () => undefined });",
    },
    {
      filename: "src/routes/empty/+page.tsx",
      source: [
        "import type { Page } from 'hesperia';",
        "export default function EmptyPage(props: Page.Props) {",
        "const value: undefined = props.routeData['/empty']();",
        "return <span>{String(value)}</span>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/users/+layout.tsx",
      source: [
        "import type { Page } from 'hesperia';",
        "export default function UsersLayout(props: Page.Props) {",
        "const root: 'root' = props.routeData['/']().root;",
        "const count: 7 = props.routeData['/users']().count;",
        "return <section>{root}{count}</section>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/users/[id]/+page.tsx",
      source: [
        "import type { Page } from 'hesperia';",
        "export default function UserPage(props: Page.Props) {",
        "const root: 'root' = props.routeData['/']().root;",
        "const count: 7 = props.routeData['/users']().count;",
        "const missing: undefined = props.routeData['/users']().missing;",
        "const date: Date = props.routeData['/users']().date;",
        "const mapping: Map<'key', 5> = props.routeData['/users']().mapping;",
        "const members: Set<'item'> = props.routeData['/users']().members;",
        "const item: 'own' = props.routeData['/users/[id]']().item;",
        "const path: string = props.routeData['/users/[id]']().path;",
        "return <article>{root}{count}{String(missing)}{date.toISOString()}{mapping.get('key')}{members.has('item')}{item}{path}</article>;",
        "}",
      ].join("\n"),
    },
  ];
  const result = await checkProjectModules(modules, { root });

  expect(result.diagnostics).toStrictEqual([]);
});

test("explicit route patterns retain loader results across aliases without narrowing tags or loader arguments", async () => {
  const modules = [
    { filename: "src/pattern.ts", source: "export type Pattern = '/users/[id]';" },
    {
      filename: "src/routes/+route.ts",
      source:
        "import { route } from 'hesperia/routing';export default route<'/'>({ load: () => 'root' as const });",
    },
    {
      filename: "src/routes/users/+route.ts",
      source:
        "type Pattern = '/users';export default route<Pattern>({ load: () => 7 as const }); import { route } from 'hesperia/routing';",
    },
    {
      filename: "src/routes/users/[id]/+route.ts",
      source: `import { route } from "hesperia/routing";
import type { Pattern } from "../../../pattern.ts";
export default route<Pattern>({ load: ({ request }) => ({ item: "own" as const, path: request.url }) });`,
    },
    {
      filename: "src/routes/users/[id]/+page.tsx",
      source: `import type { Page } from "hesperia";
export default function Screen(props: Page.Props) {
  const root: "root" = props.routeData["/"]();
  const count: 7 = props.routeData["/users"]();
  const item: "own" = props.routeData["/users/[id]"]().item;
  return <span>{root}{count}{item}</span>;
}`,
    },
    {
      filename: "src/routes/news/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; export default route<Tags>({ tags: ['news'], load: () => 1 });",
    },
    {
      filename: "src/routes/status/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; const loader = () => 1; export default route<typeof loader>({ load: loader });",
    },
  ];
  const result = await checkProjectModules(modules, { root });

  expect(result.diagnostics).toStrictEqual([]);
});

test("native route loader evidence retains the original configuration for explicit argument roles", async () => {
  const cases = [
    {
      filename: "src/routes/alias-claim/+route.ts",
      source:
        "type Pattern = '/alias-claim';export default route<Pattern>({ load: () => 'safe' as const }); import { route } from 'hesperia/routing';",
    },
    {
      filename: "src/routes/tag-claim/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; export default route<Tags>({ tags: ['news'], load: () => 7 });",
    },
    {
      filename: "src/routes/loader-claim/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; const loader = () => 1; export default route<typeof loader>({ load: loader });",
    },
    {
      filename: "src/routes/tag-pair-claim/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; const loader = () => 7 as const; export default route<Tags, typeof loader>({ tags: ['news'], load: loader });",
    },
    {
      filename: "src/routes/pattern-pair-claim/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Pattern = '/pattern-pair-claim'; const loader = () => 7 as const; type Config = { readonly load: typeof loader }; export default route<Pattern, Config>({ load: loader });",
    },
  ];
  const session = await openCheckingProject(cases, { root });

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    for (const { filename } of cases) {
      const { kind, diagnostics } = await analyzeCheckedRouteLoad(session, filename);

      expect({ kind, diagnostics }).toStrictEqual({ kind: "callable", diagnostics: [] });
    }
  } finally {
    await session.dispose();
  }
});

test("explicit route pairs still check their authored tags, loader and scanner pattern", async () => {
  const cases = [
    {
      filename: "src/routes/bad-tags/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; const load = () => 7 as const; export default route<Tags, typeof load>({ tags: ['other'], load });",
    },
    {
      filename: "src/routes/bad-loader/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Tags = readonly ['news']; type Load = () => 7; export default route<Tags, Load>({ tags: ['news'], load: () => 8 });",
    },
    {
      filename: "src/routes/missing-rendered-tag/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "const load = () => ({ view: keyedElement(owner, 'required-tag', 'div') });",
        "type Config = { load: typeof load; tags: readonly ['required'] };",
        "export default route<'/missing-rendered-tag', Config>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/extra-rendered-key/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "const load = () => ({ view: keyedElement(owner, 'extra-key', 'div') });",
        "type Pattern = '/extra-rendered-key';",
        "type Config = { load: typeof load; tagz?: readonly string[] };",
        "export default route<Pattern, Config>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/bad-pattern/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; type Pattern = '/other'; type Config = { load: () => 7 }; export default route<Pattern, Config>({ load: () => 7 });",
    },
  ];
  const result = await checkProjectModules(cases, { root });

  for (const { filename } of cases)
    expect(
      result.modules
        .find((module) => module.filename.endsWith(filename))
        ?.diagnostics.some(
          (diagnostic) => diagnostic.severity === "error" && diagnostic.code.startsWith("TS"),
        ),
    ).toBe(true);
});

test("explicit Page.Props checks its scanner pattern and live query keys", async () => {
  const source = [
    'import type { Page } from "hesperia";',
    'export default function UserPage(props: Page.Props<"/users/[id]", { tab?: string }>) {',
    "const id: string = props.params.id;",
    "const tab: string | null = props.queryParams().get('tab');",
    "const tabs: string[] = props.queryParams().getAll('tab');",
    "const hasTab: boolean = props.queryParams().has('tab');",
    "// @ts-expect-error The explicit query schema has no filter key.",
    "props.queryParams().get('filter');",
    "return <span>{id}{tab}{tabs.length}{String(hasTab)}</span>;",
    "}",
  ].join("\n");
  const result = await checkProjectModules(
    [{ filename: "src/routes/users/[id]/+page.tsx", source }],
    { root },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("filesystem composition preserves the request and STATIC Page caller contracts", async () => {
  const source = [
    'import type { Page, StaticPage } from "hesperia";',
    'import type { renderFilesystemComposition } from "hesperia/runtime";',
    "type Caller<Props> = ReturnType<Parameters<typeof renderFilesystemComposition<",
    "  () => void, [], (props: Props) => void",
    '>>[1]["page"]["props"]>;',
    'const explicit: Caller<Page.Props<"/early/child", { tab?: string }>> = {};',
    "type Custom = Caller<Page.Props<{ title: string; queryParams: { tab?: string } }>>;",
    'const custom: Custom = { title: "item" };',
    "// @ts-expect-error A composition must supply the authored title.",
    "const missingTitle: Custom = {};",
    'type Static = Caller<StaticPage.Props<"/catalog", { locale: string }>>;',
    'const selected: Static = { inputs: { locale: "en" } };',
    "// @ts-expect-error A STATIC composition still requires its resolved inputs.",
    "const missingInputs: Static = {};",
    "// @ts-expect-error The locale must match the authored input type.",
    "const wrongInputs: Static = { inputs: { locale: 1 } };",
    "void [explicit, custom, missingTitle, selected, missingInputs, wrongInputs];",
  ].join("\n");
  const result = await checkProjectModules([{ filename: "src/composition-props.ts", source }], {
    root,
  });

  expect(result.diagnostics).toStrictEqual([]);
});

test("explicit Page.Props reports a scanner-pattern mismatch when props are unused", async () => {
  const source = [
    'import type { Page } from "hesperia";',
    'export default function UserPage(_props: Page.Props<"/admin", { tab?: string }>) {',
    "return <span />;",
    "}",
  ].join("\n");
  const result = await checkProjectModules(
    [{ filename: "src/routes/users/[id]/+page.tsx", source }],
    { root },
  );
  const page = result.modules.find((module) =>
    module.filename.endsWith("src/routes/users/[id]/+page.tsx"),
  );
  const annotation = 'Page.Props<"/admin", { tab?: string }>';
  const start = source.indexOf(annotation);

  expect(start).toBeGreaterThanOrEqual(0);
  expect(
    page?.diagnostics.some(
      (diagnostic) =>
        diagnostic.severity === "error" &&
        diagnostic.span !== undefined &&
        diagnostic.span.start <= start + annotation.length &&
        diagnostic.span.end >= start,
    ),
  ).toBe(true);
});

test("error route accessors are optional while successful not-found slots retain exact results", async () => {
  const modules = [
    {
      filename: "src/routes/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; export default route({ load: () => ({ root: 'root' as const }) });",
    },
    {
      filename: "src/routes/empty/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; export default route({ load: () => undefined });",
    },
    {
      filename: "src/routes/empty/+page.tsx",
      source: [
        'import type { Page } from "hesperia";',
        "export default function EmptyPage(props: Page.Props) {",
        "type EmptySlotMayBeAbsent = undefined extends typeof props.routeData['/empty'] ? true : false;",
        "const slotMayBeAbsent: false = null as unknown as EmptySlotMayBeAbsent;",
        "const value: undefined = props.routeData['/empty']();",
        "return <span>{String(slotMayBeAbsent)}{String(value)}</span>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/empty/+not-found.tsx",
      source: [
        'import type { Page } from "hesperia";',
        "export default function EmptyNotFound(props: Page.Props) {",
        "type EmptySlotMayBeAbsent = undefined extends typeof props.routeData['/empty'] ? true : false;",
        "const slotMayBeAbsent: false = null as unknown as EmptySlotMayBeAbsent;",
        "const root: 'root' = props.routeData['/']().root;",
        "const value: undefined = props.routeData['/empty']();",
        "return <span>{String(slotMayBeAbsent)}{root}{String(value)}</span>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/empty/+error.tsx",
      source: [
        'import type { Page } from "hesperia";',
        "export default function EmptyError(props: Page.Props) {",
        "type EmptySlotMayBeAbsent = undefined extends typeof props.routeData['/empty'] ? true : false;",
        "type RootSlotMayBeAbsent = undefined extends typeof props.routeData['/'] ? true : false;",
        "const ownIsOptional: true = null as unknown as EmptySlotMayBeAbsent;",
        "const rootIsOptional: true = null as unknown as RootSlotMayBeAbsent;",
        "const ownAccessor: (() => undefined) | undefined = props.routeData['/empty'];",
        "const successfulUndefined: undefined = props.routeData['/empty']?.();",
        "const root: 'root' | undefined = props.routeData['/']?.().root;",
        "return <span>{String(ownIsOptional)}{String(rootIsOptional)}{String(ownAccessor)}{String(successfulUndefined)}{String(root)}</span>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/orphan/[id]/+route.ts",
      source:
        "import { route } from 'hesperia/routing'; export default route({ load: () => ({ id: 1 as const }) });",
    },
    {
      filename: "src/routes/orphan/[id]/+not-found.tsx",
      source: [
        'import type { Page } from "hesperia";',
        "export default function OrphanNotFound(props: Page.Props) {",
        "type OwnSlotMayBeAbsent = undefined extends typeof props.routeData['/orphan/[id]'] ? true : false;",
        "const ownSlotIsRequired: false = null as unknown as OwnSlotMayBeAbsent;",
        "const id: string = props.params.id;",
        "const value: 1 = props.routeData['/orphan/[id]']().id;",
        "return <span>{String(ownSlotIsRequired)}{id}{value}</span>;",
        "}",
      ].join("\n"),
    },
    {
      filename: "src/routes/orphan/[id]/+error.tsx",
      source: [
        'import type { Page } from "hesperia";',
        "export default function OrphanError(props: Page.Props) {",
        "type OwnSlotMayBeAbsent = undefined extends typeof props.routeData['/orphan/[id]'] ? true : false;",
        "const ownSlotIsOptional: true = null as unknown as OwnSlotMayBeAbsent;",
        "const ownValue: 1 | undefined = props.routeData['/orphan/[id]']?.().id;",
        "return <span>{String(ownSlotIsOptional)}{String(ownValue)}</span>;",
        "}",
      ].join("\n"),
    },
  ];
  const result = await checkProjectModules(modules, { root });

  expect(result.diagnostics).toStrictEqual([]);
});

test("Page.Props keeps a successful unknown route result addressable", async () => {
  const routeSource = [
    "import { route } from 'hesperia/routing';",
    "const dynamic: unknown = new URL('https://example.test').pathname;",
    "export default route({ load: () => dynamic });",
  ].join("\n");
  const pageSource = [
    "import type { Page } from 'hesperia';",
    "export default function DynamicPage(props: Page.Props) {",
    "const value: unknown = props.routeData['/dynamic']();",
    "return <span>{String(value)}</span>;",
    "}",
  ].join("\n");
  const result = await checkProjectModules(
    [
      { filename: "src/routes/dynamic/+route.ts", source: routeSource },
      { filename: "src/routes/dynamic/+page.tsx", source: pageSource },
    ],
    { root },
  );
  const page = result.modules.find((module) =>
    module.filename.endsWith("src/routes/dynamic/+page.tsx"),
  );
  const access = "props.routeData['/dynamic']()";
  const start = pageSource.indexOf(access);

  expect(start).toBeGreaterThanOrEqual(0);
  expect(
    page?.diagnostics.some(
      (diagnostic) =>
        diagnostic.severity === "error" &&
        diagnostic.span !== undefined &&
        diagnostic.span.start < start + access.length &&
        diagnostic.span.end > start,
    ),
  ).toBe(false);
});

test("Page.Props rejects sibling, descendant, and terminal Response route-data keys", async () => {
  const rootRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ root: true as const }) });",
  ].join("\n");
  const usersRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ parent: true as const }) });",
  ].join("\n");
  const idRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ own: true as const }) });",
  ].join("\n");
  const childRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ child: true as const }) });",
  ].join("\n");
  const adminRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ admin: true as const }) });",
  ].join("\n");
  const terminalRoute = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => new Response() });",
  ].join("\n");
  const pageSource = [
    "import type { Page } from 'hesperia';",
    "export default function UserPage(props: Page.Props) {",
    "const own: true = props.routeData['/users/[id]']().own;",
    "props.routeData['/admin']();",
    "props.routeData['/users/[id]/child']();",
    "return <span>{own}</span>;",
    "}",
  ].join("\n");
  const layoutSource = [
    "import type { Page } from 'hesperia';",
    "export default function UsersLayout(props: Page.Props) {",
    "const parent: true = props.routeData['/users']().parent;",
    "props.routeData['/users/[id]']();",
    "return <section>{parent}</section>;",
    "}",
  ].join("\n");
  const terminalPageSource = [
    "import type { Page } from 'hesperia';",
    "export default function TerminalPage(props: Page.Props) {",
    "props.routeData['/terminal']();",
    "return <span />;",
    "}",
  ].join("\n");
  const modules = [
    { filename: "src/routes/+route.ts", source: rootRoute },
    { filename: "src/routes/users/+route.ts", source: usersRoute },
    { filename: "src/routes/users/[id]/+route.ts", source: idRoute },
    { filename: "src/routes/users/[id]/child/+route.ts", source: childRoute },
    { filename: "src/routes/admin/+route.ts", source: adminRoute },
    { filename: "src/routes/terminal/+route.ts", source: terminalRoute },
    { filename: "src/routes/users/[id]/+page.tsx", source: pageSource },
    { filename: "src/routes/users/+layout.tsx", source: layoutSource },
    { filename: "src/routes/terminal/+page.tsx", source: terminalPageSource },
  ];
  const result = await checkProjectModules(modules, { root });
  const invalid = [
    {
      filename: "src/routes/users/[id]/+page.tsx",
      source: pageSource,
      expression: "props.routeData['/admin']",
    },
    {
      filename: "src/routes/users/[id]/+page.tsx",
      source: pageSource,
      expression: "props.routeData['/users/[id]/child']",
    },
    {
      filename: "src/routes/users/+layout.tsx",
      source: layoutSource,
      expression: "props.routeData['/users/[id]']",
    },
    {
      filename: "src/routes/terminal/+page.tsx",
      source: terminalPageSource,
      expression: "props.routeData['/terminal']",
    },
  ];

  for (const item of invalid) {
    const start = item.source.indexOf(item.expression);
    const module = result.modules.find((entry) => entry.filename.endsWith(item.filename));

    expect(start).toBeGreaterThanOrEqual(0);
    expect(
      module?.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.span !== undefined &&
          diagnostic.span.start < start + item.expression.length &&
          diagnostic.span.end > start,
      ),
    ).toBe(true);
  }
});

test("Page.Props preserves native loader outputs through local load declarations", async () => {
  const constRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "const load = () => ({ view: keyedElement(owner, 'const-view', 'div') } as const);",
    "export default route<'/rendered-const'>({ load });",
  ].join("\n");
  const functionRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "function load() {",
    "  const entries = [['view', keyedElement(owner, 'map-view', 'div')] as const];",
    "  return { views: new Map(entries) } as const;",
    "}",
    "export default route<'/rendered-map'>({ load });",
  ].join("\n");
  const defaultRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "export default route({ load: () => ({ view: keyedElement(owner, 'default-view', 'div') }) });",
  ].join("\n");
  const defaultPage = [
    "import type { Page } from 'hesperia';",
    "export default function DefaultPage(props: Page.Props) {",
    "  const view: Element = props.routeData['/rendered-default']().view;",
    "  return <span>{view.tagName}</span>;",
    "}",
  ].join("\n");
  const defaultAliasRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "const load = () => ({ view: keyedElement(owner, 'default-alias-view', 'div') });",
    "export default route({ load });",
  ].join("\n");
  const defaultAliasPage = [
    "import type { Page } from 'hesperia';",
    "export default function DefaultAliasPage(props: Page.Props) {",
    "  const view: Element = props.routeData['/rendered-default-alias']().view;",
    "  return <span>{view.tagName}</span>;",
    "}",
  ].join("\n");
  const pairRoutes = [
    {
      id: "rendered-tag-pair",
      types: "type Tags = readonly ['rendered'];",
      declaration: "route<Tags, typeof load>({ tags: ['rendered'], load })",
    },
    {
      id: "rendered-pattern-pair",
      types: "type Pattern = '/rendered-pattern-pair'; type Configuration = { load: typeof load };",
      declaration: "route<Pattern, Configuration>({ load })",
    },
  ].flatMap(({ id, types, declaration }) => [
    {
      filename: `src/routes/${id}/+route.ts`,
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        `const load = () => ({ view: keyedElement(owner, '${id}', 'div') });`,
        types,
        `export default ${declaration};`,
      ].join("\n"),
    },
    {
      filename: `src/routes/${id}/+page.tsx`,
      source: defaultAliasPage.replaceAll("rendered-default-alias", id),
    },
  ]);
  const mixedRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "declare const nativeBranch: boolean;",
    "const load = () => ({",
    "  view: nativeBranch",
    "    ? keyedElement(owner, 'mixed-view', 'div')",
    "    : document.createElement('div'),",
    "});",
    "export default route<'/rendered-mixed'>({ load });",
  ].join("\n");
  const castRoute = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "const load = () => ({",
    "  view: keyedElement(owner, 'cast-view', 'div'),",
    "  hidden: Symbol('hidden') as unknown as string,",
    "});",
    "export default route<'/rendered-cast'>({ load });",
  ].join("\n");
  const constPage = [
    "import type { Page } from 'hesperia';",
    "export default function ConstPage(props: Page.Props) {",
    "  const view: Element = props.routeData['/rendered-const']().view;",
    "  return <span>{view.tagName}</span>;",
    "}",
  ].join("\n");
  const mapPage = [
    "import type { Page } from 'hesperia';",
    "export default function MapPage(props: Page.Props) {",
    "  const view: Element = props.routeData['/rendered-map']().views.get('view')!;",
    "  return <span>{view.tagName}</span>;",
    "}",
  ].join("\n");
  const result = await checkProjectModules(
    [
      { filename: "src/routes/rendered-const/+route.ts", source: constRoute },
      { filename: "src/routes/rendered-map/+route.ts", source: functionRoute },
      { filename: "src/routes/rendered-mixed/+route.ts", source: mixedRoute },
      { filename: "src/routes/rendered-cast/+route.ts", source: castRoute },
      { filename: "src/routes/rendered-default/+route.ts", source: defaultRoute },
      { filename: "src/routes/rendered-default-alias/+route.ts", source: defaultAliasRoute },
      { filename: "src/routes/rendered-const/+page.tsx", source: constPage },
      { filename: "src/routes/rendered-default/+page.tsx", source: defaultPage },
      { filename: "src/routes/rendered-default-alias/+page.tsx", source: defaultAliasPage },
      { filename: "src/routes/rendered-map/+page.tsx", source: mapPage },
      ...pairRoutes,
    ],
    { root },
  );
  const diagnosticsFor = (filename: string) =>
    result.modules.find((module) => module.filename.endsWith(filename))?.diagnostics ?? [];

  for (const filename of [
    "src/routes/rendered-const/+route.ts",
    "src/routes/rendered-map/+route.ts",
    "src/routes/rendered-const/+page.tsx",
    "src/routes/rendered-map/+page.tsx",
    "src/routes/rendered-default/+route.ts",
    "src/routes/rendered-default/+page.tsx",
    "src/routes/rendered-default-alias/+route.ts",
    "src/routes/rendered-default-alias/+page.tsx",
    ...pairRoutes.map(({ filename }) => filename),
  ])
    expect(diagnosticsFor(filename).filter((item) => item.severity === "error")).toStrictEqual([]);

  for (const filename of [
    "src/routes/rendered-mixed/+route.ts",
    "src/routes/rendered-cast/+route.ts",
  ])
    expect(
      diagnosticsFor(filename).some(
        (item) => item.severity === "error" && item.code.startsWith("HES-ROUTE-LOAD"),
      ),
    ).toBe(true);
});

test("route output admission rejects overridden and mutated aggregate origins", async () => {
  const modules = [
    {
      filename: "src/routes/late-spread/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "declare const overrides: Record<string, Element>;",
        "const load = () => {",
        "  const good = keyedElement(owner, 'late-spread-good', 'div');",
        "  const record = { view: good, ...overrides };",
        "  return { picked: record.view, good };",
        "};",
        "export default route<'/late-spread'>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/getter-spread/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "const load = () => {",
        "  const good = keyedElement(owner, 'getter-spread-good', 'div');",
        "  const record = { view: good, ...{ get view() { return document.body; } } };",
        "  return { picked: record.view, good };",
        "};",
        "export default route<'/getter-spread'>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/computed-spread/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "declare const key: string;",
        "const load = () => {",
        "  const good = keyedElement(owner, 'computed-spread-good', 'div');",
        "  const record = { view: good, ...{ [key]: document.body } };",
        "  return { picked: record.view, good };",
        "};",
        "export default route<'/computed-spread'>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/mutated-record/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "const load = () => {",
        "  const good = keyedElement(owner, 'mutated-record-good', 'div');",
        "  const record = { view: good };",
        "  const alias = record;",
        "  alias.view = document.body;",
        "  return { picked: record.view, good };",
        "};",
        "export default route<'/mutated-record'>({ load });",
      ].join("\n"),
    },
    {
      filename: "src/routes/mutated-map/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "import { keyedElement, type Owner } from 'hesperia/runtime';",
        "declare const owner: Owner;",
        "const load = () => {",
        "  const good = keyedElement(owner, 'mutated-map-good', 'div');",
        "  const views = new Map([['view', good] as const]);",
        "  views.set('view', document.body);",
        "  return { views, good };",
        "};",
        "export default route<'/mutated-map'>({ load });",
      ].join("\n"),
    },
  ];
  const result = await checkProjectModules(modules, { root });

  for (const filename of [
    "src/routes/late-spread/+route.ts",
    "src/routes/getter-spread/+route.ts",
    "src/routes/computed-spread/+route.ts",
    "src/routes/mutated-record/+route.ts",
    "src/routes/mutated-map/+route.ts",
  ])
    expect(
      result.modules
        .find((module) => module.filename.endsWith(filename))
        ?.diagnostics.some(
          (item) => item.severity === "error" && item.code === "HES-ROUTE-LOAD-UNPROVED",
        ),
    ).toBe(true);
});

test("terminal route-output witnesses fail closed without native admission", async () => {
  const session = await openTerminalCliProject(
    [
      {
        filename: "src/routes/terminal-output/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "import { keyedElement, type Owner } from 'hesperia/runtime';",
          "declare const owner: Owner;",
          "export default route({ load: () => ({ view: keyedElement(owner, 'terminal-output', 'div') }) });",
        ].join("\n"),
      },
    ],
    { root },
  );

  try {
    expect(
      session.result.modules
        .find((module) => module.filename.endsWith("src/routes/terminal-output/+route.ts"))
        ?.diagnostics.some(
          (item) => item.severity === "error" && item.code === "HES-ROUTE-LOAD-UNPROVED",
        ),
    ).toBe(true);
  } finally {
    await session.dispose();
  }
});
test("nested function returns do not authenticate mutable route output", async () => {
  const source = [
    "import { route } from 'hesperia/routing';",
    "import { keyedElement, type Owner } from 'hesperia/runtime';",
    "declare const owner: Owner;",
    "declare function mutate(value: unknown): void;",
    "const load = () => {",
    "  const good = keyedElement(owner, 'nested-return-good', 'div');",
    "  const record = { view: good };",
    "  function expose() { return record; }",
    "  mutate(expose());",
    "  return { record, good };",
    "};",
    "export default route<'/nested-return-escape'>({ load });",
  ].join("\n");
  const result = await checkProjectModules(
    [{ filename: "src/routes/nested-return-escape/+route.ts", source }],
    { root },
  );

  expect(
    result.modules
      .find((module) => module.filename.endsWith("src/routes/nested-return-escape/+route.ts"))
      ?.diagnostics.some(
        (item) => item.severity === "error" && item.code === "HES-ROUTE-LOAD-UNPROVED",
      ),
  ).toBe(true);
});

test("compiled page metadata passes the routeData accessor map through as a plain prop", async () => {
  const filename = "src/routes/[id]/+page.tsx";
  const source =
    'import type { Page } from "hesperia"; export default function UserPage(props: Page.Props<{ queryParams: { page?: string }; ordinaryProp?: string }>) { return <span>{props.params.id}{props.queryParams().get("page")}{props.ordinaryProp()}</span>; }';
  const routeSource = [
    "import { route } from 'hesperia/routing';",
    "export default route({ load: () => ({ value: 'result' as const }) });",
  ].join("\n");
  const result = await compileProjectModules(
    [
      { filename, source },
      { filename: "src/routes/[id]/+route.ts", source: routeSource },
    ],
    { root },
  );

  expect(result.checking.diagnostics).toStrictEqual([]);

  const code = result.modules.get(filename)?.code ?? "";

  expect(code).toContain('routeData: {\n\t\tkind: "plain"');
});

test("route declarations preserve exact loader values and reject unsupported static members", async () => {
  const valid = await checkProjectModules(
    [
      {
        filename: "src/routes/static-valid/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "const declared = route({ load: async ({ request }) => ({",
          "kind: 'loaded' as const,",
          "count: 3 as const,",
          "missing: undefined,",
          "mapping: new Map<'key', 5>(),",
          "}) });",
          "export default route({ load: declared.load });",
          "type Result = Awaited<ReturnType<NonNullable<typeof declared.load>>>;",
          "declare const result: Result;",
          "const kind: 'loaded' = result.kind;",
          "const count: 3 = result.count;",
          "const missing: undefined = result.missing;",
        ].join("\n"),
      },
      {
        filename: "src/routes/static-native-lookalike/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route({ load: () => ({ type: 'text' as const, value: 'hello' }) });",
        ].join("\n"),
      },
      {
        filename: "src/routes/static-pattern-suppressed/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "// @ts-expect-error The loader result is not transferable.",
          "export default route<'/pattern'>({ load: () => Symbol('x') });",
        ].join("\n"),
      },
    ],
    { root },
  );

  expect(valid.diagnostics).toStrictEqual([]);

  const explicitPatternSource =
    "import { route } from 'hesperia/routing'; export default route<'/pattern'>({ load: () => Symbol('x') });";
  const nestedFunctionSource = [
    "import { route } from 'hesperia/routing';",
    "export default route<'/nested-function-return'>({ load: () => () => 1 });",
  ].join("\n");
  const rejected = await checkProjectModules(
    [
      {
        filename: "src/routes/static-symbol/+route.ts",
        source:
          "import { route } from 'hesperia/routing'; export default route({ load: () => Symbol('x') });",
      },
      {
        filename: "src/routes/static-nested-promise/+route.ts",
        source:
          "import { route } from 'hesperia/routing'; export default route({ load: () => ({ nested: Promise.resolve(1) }) });",
      },
      {
        filename: "src/routes/static-native-lookalike-function/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "export default route({ load: () => ({ type: 'text' as const, value: 'hello', callback: () => 1 }) });",
        ].join("\n"),
      },
      {
        filename: "src/routes/static-pattern-symbol/+route.ts",
        source: explicitPatternSource,
      },
      {
        filename: "src/routes/static-union-loader/+route.ts",
        source: [
          "import { route } from 'hesperia/routing';",
          "type Choice = (() => 1) | (() => symbol);",
          "declare const choice: Choice;",
          "export default route({ load: choice });",
        ].join("\n"),
      },
      {
        filename: "src/routes/static-nested-function-return/+route.ts",
        source: nestedFunctionSource,
      },
    ],
    { root },
  );

  for (const module of rejected.modules.filter((item) => item.filename.endsWith("+route.ts"))) {
    expect(
      module.diagnostics.some(
        (diagnostic) => diagnostic.severity === "error" && diagnostic.code.startsWith("TS"),
      ),
    ).toBe(true);
  }

  const explicitPatternModule = rejected.modules.find((module) =>
    module.filename.endsWith("src/routes/static-pattern-symbol/+route.ts"),
  );
  const explicitPatternCallStart = explicitPatternSource.indexOf("route<'/pattern'>");
  const explicitPatternCallEnd = explicitPatternSource.indexOf(");", explicitPatternCallStart) + 1;

  expect(
    explicitPatternModule?.diagnostics.some(
      (diagnostic) =>
        diagnostic.severity === "error" &&
        diagnostic.code.startsWith("TS") &&
        diagnostic.span !== undefined &&
        diagnostic.span.start < explicitPatternCallEnd &&
        diagnostic.span.end > explicitPatternCallStart,
    ),
  ).toBe(true);

  const nestedFunctionModule = rejected.modules.find((module) =>
    module.filename.endsWith("src/routes/static-nested-function-return/+route.ts"),
  );
  const nestedFunctionCallStart = nestedFunctionSource.indexOf("route<'/nested-function-return'>");
  const nestedFunctionCallEnd = nestedFunctionSource.indexOf(");", nestedFunctionCallStart) + 1;

  expect(
    nestedFunctionModule?.diagnostics.some(
      (diagnostic) =>
        diagnostic.severity === "error" &&
        diagnostic.code === "TS2769" &&
        diagnostic.span !== undefined &&
        diagnostic.span.start < nestedFunctionCallEnd &&
        diagnostic.span.end > nestedFunctionCallStart,
    ),
  ).toBe(true);
});

test("projected route loader errors preserve authored TypeScript directive semantics", async () => {
  const modules = [
    {
      filename: "src/routes/directive-initializer/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error The checked route configuration must remain covered.",
        "",
        "// Blank and comment-only lines remain inside the native directive range.",
        "export default route<'/directive-initializer'>({ load: () => Symbol('initializer') });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-block/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<'/directive-block'>({",
        "load: () => {",
        "  /* @ts-expect-error The original loader body assignment is invalid. */",
        "  const value: string = 1;",
        "  return { value };",
        "},",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-trailing-comment/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "const marker = 1; // @ts-expect-error The copied Pattern occurrence remains covered.",
        "",
        "// A trailing-code directive line is still the nearest directive.",
        "export default route<42>({ load: () => ({ value: 'ok' as const }) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-pattern/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error The route pattern must remain authored.",
        "",
        "// The copied Pattern occurrence has the same authored line.",
        "export default route<42>({ load: () => ({ value: 'ok' as const }) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-both/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error The copied Pattern and configuration must remain covered.",
        "export default route<42>({",
        "load: () => {",
        "  // @ts-expect-error The original loader body assignment is invalid.",
        "  const value: string = 1;",
        "  return { value };",
        "},",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-boolean/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<",
        "  // @ts-expect-error A boolean cannot select a route overload.",
        "  false",
        ">({",
        "  load: () => 1,",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-missing-load/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<",
        "  // @ts-expect-error The loader type is valid. The configuration is missing load.",
        "  () => string",
        ">({});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-missing-tags/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<",
        "  // @ts-expect-error The tuple type is valid. The configuration is missing tags.",
        "  readonly ['news']",
        ">({});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-outer-only/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error Only the route type argument is covered.",
        "export default route<42>({",
        "  load: () => {",
        "    const value: string = 1;",
        "    return { value: value satisfies number };",
        "  },",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-intervening/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error This valid statement must leave the directive unused.",
        "const marker = 1;",
        "export default route<42>({",
        "  load: () => ({ marker }),",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-ignore/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-ignore",
        "",
        "// The nearest directive applies across comment-only lines.",
        "export default route<42>({ load: () => ({ value: 1 as const }) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-order-nocheck/+route.ts",
      source: [
        "// @ts-nocheck",
        "export default route<42>({ load: () => Symbol('nocheck') });",
        "import { route } from 'hesperia/routing';",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-unused/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error This unrelated directive must remain unused.",
        "const value = 1;",
        "export default route({ load: () => ({ value }) });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-unused-inner/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<'/directive-unused-inner'>({",
        "  // @ts-expect-error No diagnostic belongs to this load property.",
        "  load: () => ({ value: 'ok' as const }),",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-order/+route.ts",
      source: [
        "// @ts-check",
        "export default route<'/directive-order'>({ load: () => ({ value: 'exact' as const }) });",
        "import { route } from 'hesperia/routing';",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-pattern-late-config/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route<",
        "  // @ts-expect-error The copied Pattern is covered on its own line.",
        "  42",
        ">({",
        "  load: () => ({ value: 'ok' as const }),",
        "});",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-block-final/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "/*",
        "\t* A block directive is read from the comment final line.",
        "\t* @ts-expect-error The final block-comment line is recognized. */",
        "export default route<'/directive-block-final'>({ load: () => Symbol('block-final') });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-multiple-slashes/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "//// @ts-expect-error Extra line-comment slashes are skipped.",
        "export default route<'/directive-multiple-slashes'>({ load: () => Symbol('slashes') });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-prefix/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "// @ts-expect-error-suffix Native matching accepts the prefix.",
        "export default route<'/directive-prefix'>({ load: () => Symbol('prefix') });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-nbsp/+route.ts",
      source: [
        "import { route } from 'hesperia/routing';",
        "//\u00a0@ts-expect-error NBSP is not skipped by the native scanner.",
        "export default route<'/directive-nbsp'>({ load: () => Symbol('nbsp') });",
      ].join("\n"),
    },
    {
      filename: "src/routes/directive-cr-shebang/+route.ts",
      source: [
        "#!/usr/bin/env bun",
        "// @ts-nocheck",
        "export default route<'/directive-cr-shebang'>({ load: () => Symbol('shebang') });",
        "import { route } from 'hesperia/routing';",
      ].join("\r"),
    },
  ];
  const result = await checkProjectModules(modules, { root });

  const diagnosticsFor = (filename: string) =>
    result.modules.find((module) => module.filename.endsWith(filename))?.diagnostics ?? [];

  for (const filename of [
    "src/routes/directive-initializer/+route.ts",
    "src/routes/directive-block/+route.ts",
    "src/routes/directive-pattern/+route.ts",
    "src/routes/directive-trailing-comment/+route.ts",
    "src/routes/directive-both/+route.ts",
    "src/routes/directive-boolean/+route.ts",
    "src/routes/directive-ignore/+route.ts",
    "src/routes/directive-order/+route.ts",
    "src/routes/directive-order-nocheck/+route.ts",
    "src/routes/directive-pattern-late-config/+route.ts",
    "src/routes/directive-block-final/+route.ts",
    "src/routes/directive-multiple-slashes/+route.ts",
    "src/routes/directive-prefix/+route.ts",
    "src/routes/directive-cr-shebang/+route.ts",
  ]) {
    const errors = diagnosticsFor(filename).filter((item) => item.severity === "error");

    if (errors.length > 0) {
      const errorDtos = errors.map((diagnostic) => ({
        code: diagnostic.code,
        severity: diagnostic.severity,
        message: diagnostic.message,
        ...(diagnostic.span === undefined
          ? {}
          : { span: { start: diagnostic.span.start, end: diagnostic.span.end } }),
      }));

      throw new Error(filename + ": " + JSON.stringify(errorDtos));
    }

    expect(errors).toStrictEqual([]);
  }

  const errorCodes = (filename: string) =>
    diagnosticsFor(filename)
      .filter((item) => item.severity === "error")
      .map((item) => item.code);

  const outerOnly = "src/routes/directive-outer-only/+route.ts";
  const bodyConstraint = modules
    .find((item) => item.filename === outerOnly)!
    .source.indexOf("satisfies number");

  expect(errorCodes(outerOnly).toSorted()).toStrictEqual(["TS1360", "TS2322"]);
  expect(diagnosticsFor(outerOnly).find((item) => item.code === "TS1360")?.span?.start).toBe(
    bodyConstraint,
  );

  for (const filename of [
    "src/routes/directive-missing-load/+route.ts",
    "src/routes/directive-missing-tags/+route.ts",
  ]) {
    const codes = errorCodes(filename);

    expect(codes).toContain("TS1360");
    expect(codes).toContain("TS2578");
  }

  const intervening = errorCodes("src/routes/directive-intervening/+route.ts");

  expect(intervening).toContain("TS2578");
  expect(intervening).toContain("TS1360");

  expect(
    diagnosticsFor("src/routes/directive-nbsp/+route.ts").some(
      (item) => item.severity === "error" && item.code !== "TS2578",
    ),
  ).toBe(true);

  expect(
    diagnosticsFor("src/routes/directive-unused-inner/+route.ts").some(
      (item) => item.code === "TS2578" && item.severity === "error",
    ),
  ).toBe(true);

  expect(
    diagnosticsFor("src/routes/directive-unused/+route.ts").some(
      (item) => item.code === "TS2578" && item.severity === "error",
    ),
  ).toBe(true);
});

test("native loader checks resolve inferred results and reject nested transfer hazards", async () => {
  const cases = [
    {
      id: "native-valid",
      source: [
        "import { route } from 'hesperia/routing';",
        "const readOnlyMapping: ReadonlyMap<'key', 5> = new Map();",
        "const readOnlyMembers: ReadonlySet<'item'> = new Set();",
        "export default route({ load: async () => ({",
        "empty: {},",
        "tuple: [] as const,",
        "date: new Date(0),",
        "mapping: new Map<'key', 5>(),",
        "members: new Set<'item'>(),",
        "readOnlyMapping,",
        "readOnlyMembers,",
        "missing: undefined,",
        "}) });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-mutable-array",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({ value: 'item', tags: ['payload'] }) });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-readonly-array",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => {",
        "  const items: readonly string[] = ['item'];",
        "  return { items };",
        "} });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-array-own-push",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => Object.assign(['item'], { push: () => 1 }) });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-aliased-array-own-push",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => {",
        "  const items = Object.assign(['item'], { push: () => 1 });",
        "  const alias = items;",
        "  return { alias };",
        "} });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-array-symbol",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({ tags: [Symbol('hidden')] }) });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-array-hidden-symbol",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({ tags: [Symbol('hidden') as unknown as string] }) });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-tuple-hidden-symbol",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({",
        "tuple: [] as const,",
        "hidden: Symbol('hidden') as unknown as string,",
        "}) });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-terminal",
      source:
        "import { route } from 'hesperia/routing'; export default route({ load: () => new Response() });",
      expected: "callable",
    },
    {
      id: "native-server-node",
      source: [
        "import { route } from 'hesperia/routing';",
        "import type { ServerNode } from 'hesperia/runtime';",
        "declare const node: ServerNode;",
        "export default route({ load: () => node });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-server-node-nested",
      source: [
        "import { route } from 'hesperia/routing';",
        "import type { ServerNode } from 'hesperia/runtime';",
        "declare const node: ServerNode;",
        "export default route({ load: () => ({ nested: node }) });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-ordinary-node-lookalike",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => ({ type: 'text' as const, value: 'hello' }) });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-annotated-promise-return",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = () => Promise.resolve({ kind: 'ready' as const, missing: undefined });",
        "export default route({ load });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-annotated-promise-like",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const value: PromiseLike<'ready'> = Promise.resolve('ready' as const);",
        "const load: Route.Load = () => value;",
        "export default route({ load });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-custom-thenable",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const value = { then(resolve: (value: 'ready') => unknown) { resolve('ready'); } };",
        "const load: Route.Load = () => value;",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-unused-nested-accessor",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = () => {",
        "  const unused = { get value() { return Symbol('hidden') as unknown as string; } };",
        "  void unused;",
        "  return 1 as const;",
        "};",
        "export default route({ load });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-annotated-async-valid",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = async () => await Promise.resolve({ kind: 'ready' as const, missing: undefined });",
        "export default route({ load });",
      ].join("\n"),
      expected: "callable",
    },
    {
      id: "native-annotated-async-nested-response",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = async () => await Promise.resolve({ nested: new Response() });",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-nested-response",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = () => ({ nested: new Response() });",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-nested-promise",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const load: Route.Load = () => ({ nested: Promise.resolve(1) });",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-recursive-terminal",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "type Recursive = Response | { readonly nested: Recursive };",
        "const value: Recursive = { nested: new Response() };",
        "const load: Route.Load = () => value;",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-direct-cast-symbol",
      source: [
        "import { route } from 'hesperia/routing';",
        "export default route({ load: () => Symbol('hidden') as unknown as string });",
      ].join("\n"),
      expected: "unproved",
    },
    {
      id: "native-dynamic",
      source: [
        "import { route, type Route } from 'hesperia/routing';",
        "const value: unknown = 1;",
        "const load: Route.Load = () => value;",
        "export default route({ load });",
      ].join("\n"),
      expected: "unproved",
    },
  ] as const;
  const modules = cases.flatMap(({ id, source }) => [
    { filename: "src/routes/" + id + "/+route.ts", source },
    {
      filename: "src/routes/" + id + "/+page.tsx",
      source: "export default function Page() { return null; }",
    },
  ]);
  const session = await openCheckingProject(modules, { root });

  try {
    for (const item of cases) {
      const result = await analyzeCheckedRouteLoad(session, "src/routes/" + item.id + "/+route.ts");

      if (item.id === "native-mutable-array") {
        const authored = session.result.modules.find((module) =>
          module.filename.endsWith("src/routes/native-mutable-array/+route.ts"),
        );

        if (!authored) throw new Error("Missing mutable array request loader");

        const errors = authored.diagnostics.filter((diagnostic) => diagnostic.severity === "error");

        expect(errors).toStrictEqual([]);
      }

      if (result.kind !== item.expected) {
        const received = {
          kind: result.kind,
          diagnostics:
            result.kind === "unproved"
              ? result.diagnostics.map((diagnostic) => ({
                  code: diagnostic.code,
                  severity: diagnostic.severity,
                  message: diagnostic.message,
                  ...(diagnostic.filename === undefined ? {} : { filename: diagnostic.filename }),
                  ...(diagnostic.span === undefined
                    ? {}
                    : {
                        span: {
                          start: diagnostic.span.start,
                          end: diagnostic.span.end,
                        },
                      }),
                }))
              : [],
        };

        throw new Error(
          item.id + ": expected " + item.expected + ", received " + JSON.stringify(received),
        );
      }

      expect(result.kind).toBe(item.expected);

      if (result.kind === "unproved")
        expect(result.diagnostics[0]?.code).toBe("HES-ROUTE-LOAD-UNPROVED");

      if (
        (item.id === "native-direct-cast-symbol" || item.id === "native-tuple-hidden-symbol") &&
        result.kind === "unproved"
      ) {
        const cast = "Symbol('hidden') as unknown as string";
        const start = item.source.indexOf(cast);
        const span = result.diagnostics[0]?.span;

        expect(start).toBeGreaterThanOrEqual(0);
        expect(span?.start).toBeLessThanOrEqual(start);
        expect(span?.end).toBeGreaterThanOrEqual(start + cast.length);

        if (item.id === "native-tuple-hidden-symbol")
          expect(span).toMatchObject({ start, end: start + cast.length });
      }
    }
  } finally {
    await session.dispose();
  }
});

test("mixed checking retains static page inputs in both programs", async () => {
  const root = resolve(import.meta.dir, "../..");
  const route = 'import { route } from "hesperia/routing"; export default route({});';
  const page = (name: string) => ({
    filename: "src/routes/static/" + name + "/+page.tsx",
    source: [
      'import type { StaticPage } from "hesperia";',
      'export default function Page(_props: StaticPage.Props<"/static/' + name + '", {}>) {',
      "  return <main>" + name + "</main>;",
      "}",
    ].join("\n"),
  });
  const session = await openCheckingProject(
    [
      { filename: "src/routes/early/+route.ts", source: route },
      {
        filename: "src/routes/early/+page.tsx",
        source: "export default function Page() { return <main>early</main>; }",
      },
      { filename: "src/routes/static/+route.ts", source: route },
      { filename: "src/routes/static/present/+route.ts", source: route },
      page("present"),
      page("absent"),
    ],
    {
      root,
      routeSelections: [
        {
          filename: resolve(root, "src/routes/early/+route.ts"),
          routeId: "/early",
          pattern: "/early",
          modes: ["request"],
        },
        {
          filename: resolve(root, "src/routes/static/+route.ts"),
          routeId: "/static",
          pattern: "/static",
          modes: ["static"],
          matchedPageRouteIds: ["/static/absent", "/static/present"],
        },
        {
          filename: resolve(root, "src/routes/static/present/+route.ts"),
          routeId: "/static/present",
          pattern: "/static/present",
          modes: ["static"],
          matchedPageRouteIds: ["/static/present"],
        },
      ],
    },
  );

  try {
    const request = checkedRouteModeSession(session, "request");
    const selected = checkedRouteModeSession(session, "static");

    if (!request || !selected) throw new Error("Both route checking modes must be available");

    expect(request.project).toBeDefined();
    expect(selected.project).toBeDefined();
    expect(request.project).not.toBe(selected.project);

    const errors: string[][] = [];

    for (const current of [request, selected]) {
      expect(current.result.modules).toHaveLength(6);

      for (const module of current.result.modules) {
        for (const problem of module.diagnostics) {
          if (problem.severity === "error")
            errors.push([
              current === request ? "request" : "static",
              module.filename,
              problem.code,
              problem.message,
            ]);
        }
      }
    }

    expect(errors).toEqual([]);
  } finally {
    await session.dispose();
  }
});
