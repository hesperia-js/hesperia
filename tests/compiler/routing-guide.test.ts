import { expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { checkProjectModules, compile } from "../../packages/compiler/src/index.ts";

test(
  "routing guide examples pass authored checking and executable emission",
  async () => {
    const guide = await Bun.file(resolve(import.meta.dir, "../../docs/routing.md")).text();
    const examples = [...guide.matchAll(/```(?:tsx|ts)\r?\n([\s\S]*?)```/gu)];

    expect(examples).toHaveLength(3);

    for (const [index, example] of examples.entries()) {
      const source = example[1]!;
      const filename = `routing-guide-${index}.tsx`;

      expect((await checkProjectModules([{ filename, source }])).diagnostics).toStrictEqual([]);

      const compiled = await compile(source, { filename });

      expect(compiled.diagnostics).toStrictEqual([]);

      if (index === 0) expect(compiled.code).toContain("route");
      else if (index === 1) expect(compiled.code).toContain("registerDeparture");
      else checkTraversalListener(compiled.code);
    }
  },
  { timeout: 30_000 },
);

function checkTraversalListener(code: string) {
  const target = new EventTarget();
  const state = { tab: "details" };
  const trace: unknown[] = [];
  const back = Object.defineProperty(new Event("popstate"), "state", {
    get() {
      trace.push("read");

      return state;
    },
  });

  target.addEventListener("route-selected", (event) => {
    if (event instanceof CustomEvent) trace.push(event.type, event.detail);
  });

  // The standalone listener uses only browser APIs. Drop the compiler's runtime import.
  const install = new Function("window", code.replace(/^import[^\r\n]*;[ \t]*\r?\n/gmu, ""));

  const registration = spyOn(target, "addEventListener");

  try {
    install(target);

    expect(registration.mock.calls).toStrictEqual([
      ["popstate", expect.any(Function), { capture: true }],
    ]);
  } finally {
    registration.mockRestore();
  }

  target.dispatchEvent(back);

  expect(trace).toStrictEqual(["read", "route-selected", state]);

  expect(trace[2]).toBe(state);
}
