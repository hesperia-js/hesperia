import { describe, expect, test } from "bun:test";
import { checkProjectModules, compile } from "../../packages/compiler/src/index.ts";

const shell = `export default function App() {
  return <html lang="en">
    <head>
      <meta charSet="utf-8" />
      <link rel="stylesheet" href="/app.css" />
      <title>Hesperia</title>
    </head>
    <body><main>Ready</main></body>
  </html>;
}`;

describe("document-shell compilation mode", () => {
  test("emits a native html/head/body tree only when the mode is enabled", async () => {
    const rejected = await compile(shell, { filename: "app.tsx" });

    expect(rejected.code).toBe("");

    expect(
      rejected.diagnostics.filter((item) => item.code === "HES-HTML-CONTEXT"),
    ).not.toHaveLength(0);

    const result = await compile(shell, { filename: "app.tsx", documentShell: true });

    expect(result.diagnostics).toEqual([]);

    expect(result.code).toContain('element(owner, "html"');

    expect(result.code).toContain('element(owner, "head"');

    expect(result.code).toContain('element(owner, "body"');

    expect(result.code).toContain('element(owner, "meta"');

    expect(result.code).toContain('scalarElement(owner, "title"');

    expect(result.code).toContain('element(owner, "link"');
  }, 30000);

  test("accepts an SVG title as body content outside the HTML head", async () => {
    const source = [
      "export default function App(){",
      "  return <html><head><title>Document</title></head>",
      "<body><svg><title>Graphic</title></svg></body></html>;",
      "}",
    ].join("");
    const result = await compile(source, {
      filename: "svg-title-shell.tsx",
      documentShell: true,
    });

    expect(result.diagnostics).toEqual([]);
  });

  test("allows style and inert JSON script content in the document head", async () => {
    const source = [
      "export default function App(){",
      "  return <html><head><style>body</style>",
      "<script type=' APPLICATION/JSON '>{'  true  '}</script>",
      "<title>Re<>ad</>y</title></head><body/></html>;",
      "}",
    ].join("");
    const result = await compile(source, {
      filename: "shell-raw-text.tsx",
      documentShell: true,
    });

    expect(result.diagnostics).toEqual([]);
  });

  test("allows inert template content in the document-shell body", async () => {
    const source = [
      "export default function App(){",
      "  return <html><head><title>Template</title></head>",
      "<body><template><span>Ready</span>",
      "<script type='application/json'>{'  true  '}</script>",
      "</template></body></html>;",
      "}",
    ].join("");
    const result = await compile(source, {
      filename: "shell-template.tsx",
      documentShell: true,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.code).not.toBe("");
  });

  test("keeps executable scripts outside the released scalar-text baseline", async () => {
    const source = [
      "export default function App(){",
      "  return <html><head><script type='text/javascript'>window.run()</script></head>",
      "<body/></html>;",
      "}",
    ].join("");
    const result = await compile(source, {
      filename: "shell-active-script.tsx",
      documentShell: true,
    });

    expect(result.code).toBe("");
    expect(result.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);
  });

  test("enables shell validation for the root app only in a project snapshot", async () => {
    const result = await checkProjectModules(
      [
        { filename: "app.tsx", source: shell },
        {
          filename: "Child.tsx",
          source:
            "export default function Child(){ return <html><head><title>x</title></head><body><main/></body></html>; }",
        },
      ],
      { root: ".", documentShell: true },
    );
    const child = result.modules.find((module) => module.filename === "Child.tsx");

    expect(child?.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);

    expect(result.modules.find((module) => module.filename === "app.tsx")?.diagnostics).toEqual([]);
  });

  test.each([
    "export default function App(){ return <html><head/><main/></html>; }",
    "export default function App(){ return <html><head/><head/><body/></html>; }",
    "export default function App(){ return <html><head/><body><head/></body></html>; }",
    "export default function App(){ return <html><head><div>invalid metadata</div></head><body/></html>; }",
  ])("rejects malformed shell: %s", async (source) => {
    const result = await compile(source, { filename: "app.tsx", documentShell: true });

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-DOCUMENT-SHELL")).toBe(true);
  });

  test("a project containing only a non-root module does not enable shell mode for it", async () => {
    const result = await checkProjectModules([{ filename: "Child.tsx", source: shell }], {
      root: ".",
      documentShell: true,
    });

    expect(result.diagnostics.some((item) => item.code === "HES-HTML-CONTEXT")).toBe(true);
  });

  test("an empty default component cannot borrow an unused html expression", async () => {
    const result = await compile(
      "const Unused = () => <html><head/><body/></html>; export default function App(){ return null; }",
      { filename: "app.tsx", documentShell: true },
    );

    expect(result.code).toBe("");

    expect(result.diagnostics.some((item) => item.code === "HES-DOCUMENT-SHELL")).toBe(true);
  });

  test("does not mistake an unused html expression for the app shell", async () => {
    const source = `const Unused = () => <html><head/><body/></html>;
export default function App(){ return <div>content</div>; }`;
    const result = await compile(source, { filename: "app.tsx", documentShell: true });

    expect(result.code).toBe("");

    expect(
      result.diagnostics.some(
        (item) => item.code === "HES-DOCUMENT-SHELL" && item.message.includes("root <html>"),
      ),
    ).toBe(true);
  });

  test("preserves authored spans for shell placement errors", async () => {
    const source = `export default function App() {
  return <html><head /><body><head /></body></html>;
}`;
    const result = await compile(source, { filename: "app.tsx", documentShell: true });
    const diagnostic = result.diagnostics.find(
      (item) => item.code === "HES-DOCUMENT-SHELL" && item.message.startsWith("<head> must"),
    );

    expect(diagnostic?.span).toEqual({
      start: source.lastIndexOf("<head />"),
      end: source.lastIndexOf("<head />") + "<head />".length,
    });
  });
});
