import { expect, test } from "bun:test";
import { EditorProject } from "../../packages/language-server/src/project.ts";

async function completionsFor<T>(cases: readonly T[], author: (entry: T) => string) {
  const requests = cases.map((entry, index) => {
    const authored = author(entry);
    return {
      entry,
      filename: `events-${index}.tsx`,
      offset: authored.indexOf("|"),
      source: authored.replace("|", ""),
    };
  });
  const project = await EditorProject.create(requests);

  try {
    const replies = [];
    for (const { entry, filename, offset, source } of requests) {
      replies.push({ entry, source, items: await project.completions(filename, offset) });
    }
    return replies;
  } finally {
    await project.dispose();
  }
}

test("native event completion works in unfinished attributes and replaces only the event name", async () => {
  const cases = ["<button on:| />", "<button on:|", "<button on:dr|agend />"];
  const replies = await completionsFor(
    cases,
    (markup) => `const emoji = "🐈";\r\nexport const App = () => ${markup}`,
  );

  for (const { entry: markup, source, items } of replies) {
    const drag = items.find((item) => item.label === "dragstart");

    expect(drag).toBeDefined();

    expect(items.some((item) => item.label === "dragStart")).toBe(false);

    expect(drag?.insertText).toBe("dragstart");

    expect(drag?.replacement).toStrictEqual({
      start: source.indexOf("on:") + 3,
      end: source.indexOf("on:") + 3 + (markup.includes("dr|agend") ? 7 : 0),
    });

    if (markup.includes("dr|"))
      expect(items.every((item) => item.label.startsWith("dr"))).toBe(true);
    else
      for (const event of ["click", "dragend", "mouseenter", "mouseleave", "keydown"])
        expect(items.some((item) => item.label === event)).toBe(true);
  }
});

test("event completion uses the matching DOM event map for complete and unfinished JSX", async () => {
  const cases = [
    ["<button on:| />", "htmlEvent"],
    ["<svg><circle on:| /></svg>", "svgEvent"],
    ["<math><mi on:| /></math>", "mathEvent"],
    ["<svg><foreignObject><button on:| /></foreignObject></svg>", "htmlEvent"],
    [
      '<math><annotation-xml encoding={"text/html"}><button on:| /></annotation-xml></math>',
      "htmlEvent",
    ],
    ["<button on:html| />", "htmlEvent"],
    ["<svg><circle on:svg| /></svg>", "svgEvent"],
    ["<math><mi on:math| /></math>", "mathEvent"],
  ] as const;
  const replies = await completionsFor(
    cases,
    ([markup]) => `declare global {
      interface HTMLElementEventMap { htmlEvent: MouseEvent }
      interface SVGElementEventMap { svgEvent: MouseEvent }
      interface MathMLElementEventMap { mathEvent: MouseEvent }
    }
    export const App = () => ${markup}`,
  );

  for (const {
    entry: [, event],
    items,
  } of replies) {
    expect(items.find((item) => item.label === event)?.detail).toContain("MouseEvent");

    for (const other of ["htmlEvent", "svgEvent", "mathEvent"].filter((name) => name !== event))
      expect(items.some((item) => item.label === other)).toBe(false);
  }
}, 45000);

test("native event completion stays out of expressions, strings, comments and components", async () => {
  const cases = [
    'export const text = "on:|";',
    'export const App = () => <button title="on:|" />;',
    'export const App = () => <button>{"on:|"}</button>;',
    "export const App = () => <button data-on:dr| />;",
    "export const App = () => <Child on:| />;",
    "// on:|\nexport const value = 1;",
  ];
  const replies = await completionsFor(cases, (source) => source);
  for (const { items } of replies) {
    expect(items.some((item) => item.label === "dragstart")).toBe(false);
  }
}, 45000);
