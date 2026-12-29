import { expect, test } from "bun:test";
import {
  authoredDefaultPagePropsCapture,
  checkingView,
} from "../../packages/compiler/src/checking-view.ts";

const filename = "src/routes/+page.tsx";
const namedPage = "export default function Screen(props: Page.Props) { return <span />; }";
const replacement = "const Replacement = () => <em />;";

test.each([
  [
    "a TypeScript receiver before props",
    "export default function Screen(this: void, props: Page.Props) { return <span />; }",
    true,
  ],
  [
    "a receiver without runtime props",
    "export default function Screen(this: Page.Props) { return <span />; }",
    false,
  ],
  [
    "a receiver and two runtime parameters",
    "export default function Screen(this: void, props: Page.Props, extra?: string) { return <span />; }",
    false,
  ],
  [
    "an anonymous default arrow",
    `const script = "1";
export default (props: Page.Props) => { eval(script); return <span />; };`,
    true,
  ],
  [
    "a const function-expression alias",
    `const script = "1";
const Screen = function Inner(props: Page.Props) { eval(script); return <span />; };
export { Screen as default };`,
    true,
  ],
  [
    "literal-only, missing and non-string eval input",
    `export default function Screen(props: Page.Props) {
  eval("1"); eval(); eval(2); return <span />;
}`,
    true,
  ],
  [
    "indirect eval",
    `${namedPage}
(0, eval)("Screen = Replacement");`,
    true,
  ],
  [
    "a shadowing parameter",
    `${namedPage}
function helper(Screen: number) { eval("Screen = 2"); }`,
    true,
  ],
  [
    "a named default reassigned by eval",
    `${namedPage}
${replacement}
eval("Screen = Replacement");`,
    false,
  ],
  [
    "a named default with dynamic eval input",
    `${namedPage}
const script = "Screen = Replacement";
eval(script);`,
    false,
  ],
  [
    "a TypeScript-wrapped direct call",
    `${namedPage}
${replacement}
(eval as typeof eval)("Screen = Replacement");`,
    false,
  ],
  [
    "a const export alias initialized after its source changes",
    `function Screen(props: Page.Props) { return <span />; }
${replacement}
eval("Screen = Replacement");
const Selected = Screen;
export { Selected as default };`,
    false,
  ],
  [
    "writes through a property or a computed key",
    `${namedPage}
const holder = { Screen: 0 };
holder.Screen++;
Screen.renderHint = 1;
holder[String(Screen)] = 1;
for (holder.Screen of [2]) {}`,
    true,
  ],
  [
    "a destructuring key named for the Page",
    `${namedPage}
let other = 0;
({ Screen: other } = { Screen: 1 });
({ [String(Screen)]: other } = {});`,
    true,
  ],
  [
    "a block-local destructured binding",
    `${namedPage}
{
  const update = () => { Screen++; };
  let { Screen } = { Screen: 1 };
  update();
  eval("Screen = 2");
}`,
    true,
  ],
  [
    "a shadowing catch binding",
    `${namedPage}
try {} catch ({ Screen }) { Screen++; }`,
    true,
  ],
  [
    "a loop-local binding",
    `${namedPage}
for (let Screen of [1]) { Screen++; }
for (let Screen = 0; Screen < 1; Screen++) {}
for (let Screen in { x: 1 }) { Screen = "y"; }`,
    true,
  ],
  [
    "a real destructuring assignment to the Page",
    `${namedPage}
${replacement}
({ screen: Screen } = { screen: Replacement });`,
    false,
  ],
  [
    "an outer write inside a computed key",
    `${namedPage}
${replacement}
const holder = {};
holder[String(Screen = Replacement)] = 1;`,
    false,
  ],
  [
    "a real assignment through a TypeScript wrapper",
    `${namedPage}
${replacement}
(Screen as typeof Screen) = Replacement;`,
    false,
  ],
  [
    "an outer write after a shadowing block",
    `${namedPage}
${replacement}
{ let Screen = 0; Screen++; }
for (Screen of [Replacement]) {}`,
    false,
  ],
  [
    "a write from a function default parameter",
    `${namedPage}
${replacement}
function helper(value = (Screen = Replacement)) { var Screen; }`,
    false,
  ],
  [
    "an erased declaration followed by a real write",
    `${namedPage}
${replacement}
{ declare let Screen: typeof Replacement; Screen = Replacement; }`,
    false,
  ],
  [
    "a var loop target with the selected name",
    `${namedPage}
${replacement}
for (var Screen of [Replacement]) {}`,
    false,
  ],
  [
    "an outer write while a different alias is shadowed",
    `function Screen(props: Page.Props) { return <span />; }
${replacement}
const Selected = Screen;
export { Selected as default };
for (let Selected of [Screen = Replacement]) {}`,
    false,
  ],
] as const)("scopes the Page loader context around %s", (_form, source, expected) => {
  const capture = authoredDefaultPagePropsCapture(filename, source);
  const view = checkingView(source, filename, false, {
    authoredDefaultPropsAlias: capture.alias,
    pageRouteContext: "SelectedPageRoute",
    scopePageLoadersToDefault: true,
  });

  expect(view.diagnostics).toStrictEqual([]);
  expect(capture.complete).toBe(expected);
  expect(view.source.includes(`export type ${capture.alias} = Page.Props;`)).toBe(expected);
  expect(view.source.includes("AtPageRoute<Page.Props, SelectedPageRoute>")).toBe(expected);
});
