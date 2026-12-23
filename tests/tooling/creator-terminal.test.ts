import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createRenderHostRoot,
  projectPolicyFor,
  type CompiledProjectPolicy,
  type RenderHostRoot,
  type RuntimeComponent,
} from "hesperia/runtime";
import type { CheckingSession } from "../../packages/compiler/src/checking.ts";
import { createTerminalHost } from "../../packages/create-hesperia/src/terminal/host.ts";
import {
  createTestRenderer,
  type InputRenderable,
  type Renderable,
  type TestRendererSetup,
  type TextRenderable,
} from "../../packages/create-hesperia/tests/terminal-renderer.fixture.ts";

type TerminalHost = ReturnType<typeof createTerminalHost>;
type TerminalHandle = TerminalHost["root"];
type TerminalRoot = RenderHostRoot<TerminalHandle, NonNullable<ReturnType<TerminalHost["native"]>>>;

type TerminalEffect = {
  readonly id: string;
  readonly position: number;
  readonly count: number;
  readonly value: string;
  readonly maxLength: number;
  readonly installed: boolean;
  readonly focused: boolean;
};

type TerminalRowControl = {
  readonly increment: () => void;
};

type TerminalFixture = {
  factoryCalls: number;
  readonly effects: TerminalEffect[];
  readonly effectCleanups: string[];
  readonly cleanups: string[];
  readonly rows: Record<string, TerminalRowControl>;
  readonly conditional?: TerminalRowControl;
  readonly setOrder?: (ids: string[]) => void;
  readonly setConditional?: (visible: boolean) => void;
};

type CompiledTerminalFixture = {
  readonly App: RuntimeComponent<Record<string, never>, unknown>;
  readonly EffectStateApp: RuntimeComponent<Record<string, never>, unknown>;
  readonly fixture: TerminalFixture;
};

type ExpectedTerminalEffect = Pick<
  TerminalEffect,
  "id" | "position" | "count" | "value" | "maxLength"
>;

const terminalFixtureSource = `
import { client, type Component } from "hesperia";
import type { InputRenderable } from "@opentui/core";

type Snapshot = {
  id: string;
  position: number;
  count: number;
  value: string;
  maxLength: number;
  installed: boolean;
  focused: boolean;
};

type Control = { increment: () => void };

export const fixture: {
  factoryCalls: number;
  effects: Snapshot[];
  effectCleanups: string[];
  cleanups: string[];
  rows: Record<string, Control>;
  conditional?: Control;
  setOrder?: (ids: string[]) => void;
  setConditional?: (visible: boolean) => void;
} = {
  factoryCalls: 0,
  effects: [],
  effectCleanups: [],
  cleanups: [],
  rows: {},
};

const Row: Component<{ id: string; position: number }> = (props) => {
  const id = props.id();

  client.cleanup(() => fixture.cleanups.push("row:" + id));

  if (id === "empty") return <></>;

  const count = client.state(0);
  const input = client.bind<InputRenderable>();

  Object.assign(fixture.rows, {
    [id]: { increment: () => count.update((current) => current + 1) },
  });

  client.effect(() => {
    const position = props.position();
    const currentCount = count();
    const boundInput = input();

    boundInput.focus();
    fixture.effects.push({
      id,
      position,
      count: currentCount,
      value: boundInput.value,
      maxLength: boundInput.maxLength,
      installed: boundInput.parent !== null,
      focused: boundInput.focused,
    });

    return () => fixture.effectCleanups.push("row:" + id + ":" + position + ":" + currentCount);
  });

  return <>
    <input
      bind={input}
      value={id + ":" + props.position() + ":" + count()}
      maxLength={20 + props.position()}
      on:enter={() => count.update((current) => current + 1)}
    />
    <text>{id}:{props.position()}:{count()}</text>
  </>;
};

const Conditional: Component = () => {
  const count = client.state(0);

  client.cleanup(() => fixture.cleanups.push("conditional"));

  Object.assign(fixture, {
    conditional: { increment: () => count.update((current) => current + 1) },
  });

  return <text>conditional:{count()}</text>;
};

function positioned(ids: readonly string[]) {
  return ids.map((id, position) => ({ id, position }));
}

export function App() {
  fixture.factoryCalls++;
  const order = client.state(["a", "empty", "b"]);
  const visible = client.state(true);

  Object.assign(fixture, { setOrder: order.set, setConditional: visible.set });

  return <box flexDirection="column">
    <text>START</text>
    {positioned(order()).map((row) => <Row key={row.id} id={row.id} position={row.position} />)}
    {visible() ? <Conditional /> : null}
    <text>END</text>
  </box>;
}

export function EffectStateApp() {
  const revision = client.state(0);
  const observed = client.state("pending");
  const input = client.bind<InputRenderable>();

  client.effect(() => {
    const current = revision();
    const boundInput = input();

    boundInput.focus();

    const installed = boundInput.parent?.getChildren().includes(boundInput) === true;

    observed.set(
      "seen:" + current + " " + boundInput.value + " max:" + boundInput.maxLength +
      " attached:" + installed + " focus:" + boundInput.focused,
    );
  });

  return <box flexDirection="column">
    <input
      bind={input}
      value={"entry:" + revision()}
      maxLength={20 + revision()}
      on:enter={() => revision.update((current) => current + 1)}
    />
    <text>{observed()}</text>
  </box>;
}
`;

function expectEffectBatch(
  fixture: TerminalFixture,
  from: number,
  expected: readonly ExpectedTerminalEffect[],
): void {
  const effects = fixture.effects.slice(from);

  expect(effects.length).toBeGreaterThan(0);

  for (const effect of effects) {
    const state = expected.find((item) => item.id === effect.id);

    if (!state) throw new Error(`Unexpected effect for row ${effect.id}.`);

    expect(effect).toMatchObject({ ...state, installed: true, focused: true });
  }

  for (const state of expected) {
    expect(effects.some((effect) => effect.id === state.id)).toBe(true);
  }
}

function expectFrameOrder(frame: string, labels: readonly string[]): void {
  let previous = -1;

  for (const label of labels) {
    const current = frame.indexOf(label);

    expect(current).toBeGreaterThan(previous);

    previous = current;
  }
}

function inputChildAt(parent: Renderable, index: number): InputRenderable {
  const child = parent.getChildren()[index];

  if (!child || !("value" in child) || !("focus" in child))
    throw new Error(`The native child at position ${index} is not an input renderable.`);

  return child as InputRenderable;
}

function textContent(renderable: Renderable): string {
  if (!("content" in renderable))
    throw new Error("The native renderable does not expose text content.");

  return (renderable as TextRenderable).content.chunks.map((chunk) => chunk.text).join("");
}

function rowControlFor(fixture: TerminalFixture, id: string): TerminalRowControl {
  const control = fixture.rows[id];

  if (!control) throw new Error(`No row control was captured for ${id}.`);

  return control;
}

function conditionalControlFor(fixture: TerminalFixture): TerminalRowControl {
  const control = fixture.conditional;

  if (!control) throw new Error("No conditional control was captured.");

  return control;
}

function setFixtureOrder(fixture: TerminalFixture, ids: string[]): void {
  if (!fixture.setOrder) throw new Error("The fixture did not expose its order setter.");

  fixture.setOrder(ids);
}

function setFixtureConditional(fixture: TerminalFixture, visible: boolean): void {
  if (!fixture.setConditional)
    throw new Error("The fixture did not expose its conditional setter.");

  fixture.setConditional(visible);
}

async function withCompiledTerminalFixture(
  run: (module: CompiledTerminalFixture) => Promise<void>,
  projectPolicy?: CompiledProjectPolicy,
): Promise<void> {
  const repositoryRoot = resolve(import.meta.dir, "../..");
  const artifactRoot = join(repositoryRoot, "packages/create-hesperia/.hesperia");

  await mkdir(artifactRoot, { recursive: true });

  const ownedDirectory = await mkdtemp(join(artifactRoot, "terminal-conformance-"));
  const filename = join(ownedDirectory, "creator-view.tsx");
  const outputFilename = join(ownedDirectory, "creator-view.mjs");
  let session: CheckingSession | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const compiler = await import("../../packages/compiler/src/index.ts");
    const options = {
      root: repositoryRoot,
      ...(projectPolicy === undefined
        ? {}
        : {
            allowUnsafeEmbed: projectPolicy.allowUnsafeEmbed,
            channelDefaults: projectPolicy.channelDefaults,
          }),
    };

    const checkedSession = await compiler.openTerminalCliProject(
      [{ filename, source: terminalFixtureSource }],
      options,
    );

    session = checkedSession;

    expect(checkedSession.result.diagnostics).toStrictEqual([]);

    const emitted = await compiler.emitTerminalCliSession(checkedSession, options);

    expect(emitted.checking.diagnostics).toStrictEqual([]);
    expect(
      emitted.checking.modules.find((module) => module.filename === filename)?.diagnostics,
    ).toStrictEqual([]);

    const compiled = emitted.modules.get(filename);

    if (!compiled) throw new Error("The terminal compiler did not emit the authored fixture.");

    expect(compiled.diagnostics).toStrictEqual([]);
    expect(compiled.code.length).toBeGreaterThan(0);

    const retainedSession = checkedSession;

    session = undefined;

    await retainedSession.dispose();

    const runtimeFilename = resolve(
      repositoryRoot,
      "packages/create-hesperia/src/terminal/runtime.ts",
    );
    const runtimeSpecifier = "hesperia:creator-terminal-runtime:v1";
    const bundle = await Bun.build({
      entrypoints: [filename],
      root: repositoryRoot,
      target: "bun",
      format: "esm",
      packages: "external",
      plugins: [
        {
          name: "compiled-terminal-conformance",
          setup(builder) {
            builder.onResolve({ filter: /.*/u }, ({ path, kind }) => {
              if (kind === "entry-point-build" && path === filename)
                return { path: filename, namespace: "compiled-terminal-conformance" };

              if (path === runtimeSpecifier)
                return { path: pathToFileURL(runtimeFilename).href, external: true };

              throw new Error(`Unexpected compiled terminal import: ${path}`);
            });

            builder.onLoad(
              { filter: /.*/u, namespace: "compiled-terminal-conformance" },
              ({ path }) => {
                if (path !== filename)
                  throw new Error(`Unexpected compiled terminal entry: ${path}`);

                return { contents: compiled.code, loader: "js" };
              },
            );
          },
        },
      ],
    });

    if (!bundle.success) throw new Error(bundle.logs.map((log) => log.message).join("\n"));

    if (bundle.outputs.length !== 1)
      throw new Error(`Expected one compiled fixture output, got ${bundle.outputs.length}.`);

    await Bun.write(outputFilename, await bundle.outputs[0]!.text());

    const module = (await import(pathToFileURL(outputFilename).href)) as CompiledTerminalFixture;

    await run(module);
  } catch (error) {
    failed = true;
    failure = error;
  }

  const cleanupErrors: unknown[] = [];

  if (session) {
    const retainedSession = session;

    session = undefined;

    try {
      await retainedSession.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  try {
    await rm(ownedDirectory, { recursive: true, force: true });
  } catch (error) {
    cleanupErrors.push(error);
  }

  if (failed) {
    if (cleanupErrors.length)
      throw new AggregateError([failure, ...cleanupErrors], "Terminal fixture and cleanup failed.");

    throw failure;
  }

  if (cleanupErrors.length)
    throw new AggregateError(cleanupErrors, "Terminal fixture cleanup failed.");
}

async function withRenderer(run: (setup: TestRendererSetup) => Promise<void>): Promise<void> {
  const setup = await createTestRenderer({ width: 48, height: 16 });

  try {
    await run(setup);
  } finally {
    await setup.dispose();
  }
}

function appendText(host: TerminalHost, parent: TerminalHandle, content: string): TerminalHandle {
  const text = host.createElement("text");

  host.setProperty(text, "content", content);

  host.insert(parent, text);

  return text;
}

function labelledBox(host: TerminalHost, content: string): TerminalHandle {
  const box = host.createElement("box");

  appendText(host, box, content);

  return box;
}

function appendInput(host: TerminalHost): TerminalHandle {
  const input = host.createElement("input");

  host.setProperty(input, "value", "");

  host.setProperty(input, "placeholder", "Type a name");

  host.setProperty(input, "maxLength", 8);

  host.insert(host.root, input);

  return input;
}

test("moves, detaches, and reinserts nested logical ranges without replacing native children", async () =>
  withRenderer(async ({ renderer, flush, captureCharFrame }) => {
    const host = createTerminalHost(renderer, () => undefined);
    const source = host.createElement("box");
    const target = host.createElement("box");

    host.insert(host.root, source);

    host.insert(host.root, target);

    appendText(host, source, "L");

    const range = host.createFragment();
    const nested = host.createFragment();
    const empty = host.createFragment();
    const first = labelledBox(host, "A");
    const second = labelledBox(host, "B");
    const last = labelledBox(host, "C");

    host.insert(nested, first);

    host.insert(nested, second);

    host.insert(range, nested);

    host.insert(range, empty);

    host.insert(range, last);

    host.insert(source, range);

    appendText(host, source, "R");

    const anchor = appendText(host, target, "X");

    host.finishInstall();

    await flush();

    const rootChildren = renderer.root.getChildren();

    expect(rootChildren).toHaveLength(2);

    const [sourceOutput, targetOutput] = rootChildren;
    const sourceChildren = sourceOutput!.getChildren();
    const targetAnchor = targetOutput!.getChildren()[0]!;

    expect(sourceChildren).toHaveLength(5);

    expect(targetOutput!.getChildren()).toHaveLength(1);

    const [left, firstOutput, secondOutput, lastOutput, right] = sourceChildren;

    host.moveRange(target, nested, last, anchor);

    expect(host.parent(nested)).toBe(target);

    expect(host.parent(empty)).toBe(target);

    expect(host.nextSibling(nested)).toBe(empty);

    expect(host.nextSibling(empty)).toBe(last);

    expect(sourceOutput!.getChildren()).toHaveLength(2);

    expect(sourceOutput!.getChildren()[0]).toBe(left);

    expect(sourceOutput!.getChildren()[1]).toBe(right);

    expect(targetOutput!.getChildren()).toHaveLength(4);

    expect(targetOutput!.getChildren()[0]).toBe(firstOutput);

    expect(targetOutput!.getChildren()[1]).toBe(secondOutput);

    expect(targetOutput!.getChildren()[2]).toBe(lastOutput);

    expect(targetOutput!.getChildren()[3]).toBe(targetAnchor);

    host.detachRange(nested, last);

    expect(targetOutput!.getChildren()).toHaveLength(1);

    expect(targetOutput!.getChildren()[0]).toBe(targetAnchor);

    expect(host.parent(nested)).toBeDefined();

    expect(host.parent(empty)).toBe(host.parent(nested));

    expect(host.nextSibling(nested)).toBe(empty);

    expect(host.nextSibling(empty)).toBe(last);

    host.moveRange(target, nested, last, anchor);

    expect(targetOutput!.getChildren()).toHaveLength(4);

    expect(targetOutput!.getChildren()[0]).toBe(firstOutput);

    expect(targetOutput!.getChildren()[1]).toBe(secondOutput);

    expect(targetOutput!.getChildren()[2]).toBe(lastOutput);

    expect(targetOutput!.getChildren()[3]).toBe(targetAnchor);

    host.finishInstall();

    await flush();

    const frame = captureCharFrame();

    for (const label of ["L", "R", "A", "B", "C", "X"]) {
      expect(frame).toContain(label);
    }

    expect(frame.indexOf("L")).toBeLessThan(frame.indexOf("R"));

    expect(frame.indexOf("A")).toBeLessThan(frame.indexOf("B"));

    expect(frame.indexOf("B")).toBeLessThan(frame.indexOf("C"));

    expect(frame.indexOf("C")).toBeLessThan(frame.indexOf("X"));
  }));

test("validates and applies a controlled input batch without echo", async () => {
  await withRenderer(async ({ renderer }) => {
    const host = createTerminalHost(renderer, () => undefined);
    const box = host.createElement("box");
    const incompleteInput = host.createElement("input");

    host.setProperty(box, "focusable", true);

    host.insert(host.root, box);

    host.insert(host.root, incompleteInput);

    const [nativeBox] = renderer.root.getChildren();

    expect(nativeBox!.focusable).toBe(false);

    expect(() => host.finishInstall()).toThrow();

    expect(nativeBox!.focusable).toBe(false);
  });

  await withRenderer(async ({ renderer, mockInput, flush, captureCharFrame }) => {
    const failures: unknown[] = [];
    const host = createTerminalHost(renderer, (error) => failures.push(error));
    const inputHandle = appendInput(host);
    const authoredValues: string[] = [];

    host.listen(inputHandle, "input", (value) => {
      const next = String(value);

      authoredValues.push(next);

      host.setProperty(inputHandle, "value", next.toUpperCase());

      host.finishInstall();
    });

    host.finishInstall();

    const nativeInput = host.native(inputHandle);

    if (!nativeInput || !("value" in nativeInput))
      throw new Error("The terminal host did not create an input renderable.");

    expect(nativeInput.value).toBe("");

    expect(nativeInput.placeholder).toBe("Type a name");

    expect(nativeInput.maxLength).toBe(8);

    nativeInput.focus();

    await mockInput.typeText("q");

    await flush();

    expect(authoredValues).toStrictEqual(["q"]);

    expect(nativeInput.value).toBe("Q");

    expect(failures).toStrictEqual([]);

    expect(captureCharFrame()).toContain("Q");
  });
});

test("a stale listener release preserves its replacement and the current release stops dispatch", async () =>
  withRenderer(async ({ renderer, mockInput, flush }) => {
    const host = createTerminalHost(renderer, () => undefined);
    const inputHandle = appendInput(host);
    const authoredValues: string[] = [];
    const nativeValues: string[] = [];

    host.finishInstall();

    const nativeInput = host.native(inputHandle);

    if (!nativeInput || !("value" in nativeInput))
      throw new Error("The terminal host did not create an input renderable.");

    const releaseOld = host.listen(inputHandle, "enter", () => authoredValues.push("old"));
    const releaseCurrent = host.listen(inputHandle, "enter", (value) => {
      authoredValues.push(String(value));
    });
    const observeEnter = (value: string) => nativeValues.push(value);

    nativeInput.on("enter", observeEnter);

    releaseOld();

    nativeInput.focus();

    await mockInput.typeText("q");

    await flush();

    expect(nativeInput.value).toBe("q");

    mockInput.pressEnter();

    await flush();

    expect(nativeValues).toStrictEqual(["q"]);

    expect(authoredValues).toStrictEqual(["q"]);

    releaseCurrent();

    mockInput.pressEnter();

    await flush();

    expect(nativeValues).toStrictEqual(["q", "q"]);

    expect(authoredValues).toStrictEqual(["q"]);

    nativeInput.off("enter", observeEnter);

    host.destroy(inputHandle);

    expect(nativeInput.isDestroyed).toBe(true);

    expect(host.isInstalled(inputHandle)).toBe(false);

    expect(renderer.root.getChildren()).toHaveLength(0);
  }));

test("rejects sparse select options without changing the installed selection", async () => {
  await withRenderer(async ({ renderer, flush, captureCharFrame }) => {
    const host = createTerminalHost(renderer, () => undefined);
    const selectHandle = host.createElement("select");
    const authoredOptions = [
      { key: "alpha", label: "Alpha", description: "First option" },
      { key: "beta", label: "Beta", description: "Second option" },
    ];

    host.setProperty(selectHandle, "height", 4);

    host.setProperty(selectHandle, "options", authoredOptions);

    host.setProperty(selectHandle, "selectedIndex", 0);

    host.insert(host.root, selectHandle);

    host.finishInstall();

    await flush();

    const nativeSelect = host.native(selectHandle);

    if (!nativeSelect || !("options" in nativeSelect))
      throw new Error("The terminal host did not create a select renderable.");

    const expectedOptions = [
      { name: "Alpha", description: "First option", value: "alpha" },
      { name: "Beta", description: "Second option", value: "beta" },
    ];
    const installedOptions = nativeSelect.options;

    expect(installedOptions).toStrictEqual(expectedOptions);

    expect(nativeSelect.getSelectedIndex()).toBe(0);

    const sparseOptions: { key: string; label: string; description?: string }[] = [];

    sparseOptions.length = 1;

    expect(() => host.setProperty(selectHandle, "options", sparseOptions)).toThrow(
      "Terminal select options must be key/label records.",
    );

    expect(nativeSelect.options).toBe(installedOptions);

    expect(nativeSelect.getSelectedIndex()).toBe(0);

    host.finishInstall();

    await flush();

    expect(nativeSelect.options).toBe(installedOptions);

    expect(nativeSelect.getSelectedIndex()).toBe(0);

    expect(captureCharFrame()).toContain("Alpha");
  });
});

test(
  "compiled terminal roots retain full project policy and reject invalid or conflicting policy before attachment",
  async () => {
    const policy: CompiledProjectPolicy = {
      allowUnsafeEmbed: false,
      channelDefaults: { sendTimeoutMs: 2300, maxPendingSends: 7 },
    };
    const environment = (await import(
      new URL("../data/environment.js", import.meta.resolve("hesperia/runtime")).href
    )) as typeof import("../../packages/hesperia/dist/data/environment.js");

    await withCompiledTerminalFixture(async ({ App, fixture }) => {
      const rejectedPolicies = [
        {
          policy: { ...policy, channelDefaults: { ...policy.channelDefaults, sendTimeoutMs: 0 } },
          kind: "project-policy-value",
          message: "channels.sendTimeoutMs must be finite and positive",
        },
        {
          policy: {
            ...policy,
            channelDefaults: { ...policy.channelDefaults, sendTimeoutMs: 2301 },
          },
          kind: "project-policy-conflict",
          message: "Generated project policy conflicts with the compiled definition policy",
        },
        {
          policy: { ...policy, channelDefaults: { ...policy.channelDefaults, maxPendingSends: 8 } },
          kind: "project-policy-conflict",
          message: "Generated project policy conflicts with the compiled definition policy",
        },
        {
          policy: { ...policy, allowUnsafeEmbed: true },
          kind: "project-policy-conflict",
          message: "Generated project policy conflicts with the compiled definition policy",
        },
      ];

      for (const rejected of rejectedPolicies) {
        await withRenderer(async ({ renderer }) => {
          let root: TerminalRoot | undefined;
          let rejection: unknown;
          let attachCalls = 0;

          try {
            try {
              root = createRenderHostRoot(
                createTerminalHost(renderer, () => undefined),
                {
                  onFailure: () => undefined,
                  projectPolicy: rejected.policy,
                  dataBinding: {
                    application: environment.createDataApplication(),
                    security: () => ({ kind: "none" }),
                    attach: () => {
                      attachCalls++;
                    },
                  },
                },
              );

              root.mount(App, {});
            } catch (cause) {
              rejection = cause;
            }

            expect(rejection).toMatchObject({
              name: "RenderFault",
              kind: rejected.kind,
              message: rejected.message,
            });

            expect(attachCalls).toBe(0);

            expect(fixture.factoryCalls).toBe(0);

            expect(fixture.effects).toStrictEqual([]);

            expect(renderer.root.getChildren()).toStrictEqual([]);
          } finally {
            root?.dispose();
          }
        });
      }

      for (const explicitPolicy of [policy, undefined]) {
        await withRenderer(async ({ renderer, flush }) => {
          const application = environment.createDataApplication();
          const failures: unknown[] = [];
          const factoriesBefore = fixture.factoryCalls;
          const effectsBefore = fixture.effects.length;
          let attachCalls = 0;
          let detachCalls = 0;
          const root: TerminalRoot = createRenderHostRoot(
            createTerminalHost(renderer, (error) => failures.push(error)),
            {
              onFailure: (error) => failures.push(error),
              ...(explicitPolicy === undefined ? {} : { projectPolicy: explicitPolicy }),
              dataBinding: {
                application,
                security: () => ({ kind: "none" }),
                attach: (control) => {
                  attachCalls++;

                  expect(control.signal).toBe(root.owner.signal);

                  expect(
                    environment.currentDataBindingEnvironment(root.owner.context).channelDefaults,
                  ).toStrictEqual(policy.channelDefaults);

                  return () => {
                    detachCalls++;
                  };
                },
              },
            },
          );

          try {
            root.mount(App, {});

            await root.settled();

            await flush();

            const current = environment.currentDataBindingEnvironment(root.owner.context);

            expect(projectPolicyFor(root.owner)).toStrictEqual(policy);

            expect(current.application).toBe(application);

            expect(current.security).toBeUndefined();

            expect(current.channelDefaults).toStrictEqual(policy.channelDefaults);

            expect(attachCalls).toBe(1);

            expect(fixture.factoryCalls).toBe(factoriesBefore + 1);

            expect(fixture.effects.length).toBeGreaterThan(effectsBefore);

            expect(renderer.root.getChildren()).toHaveLength(1);
          } finally {
            root.dispose();
          }

          expect(detachCalls).toBe(1);

          expect(renderer.root.getChildren()).toStrictEqual([]);

          expect(failures).toStrictEqual([]);
        });
      }
    }, policy);
  },
  { timeout: 30_000 },
);

test(
  "compiled effects publish observed native installation through state on every input update",
  async () =>
    withCompiledTerminalFixture(async ({ EffectStateApp }) => {
      await withRenderer(async ({ renderer, mockInput, flush, captureCharFrame }) => {
        const failures: unknown[] = [];
        const root = createRenderHostRoot(
          createTerminalHost(renderer, (error) => failures.push(error)),
          { onFailure: (error) => failures.push(error) },
        );

        try {
          root.mount(EffectStateApp, {});

          await root.settled();

          await flush();

          const rootBox = renderer.root.getChildren()[0];

          if (!rootBox)
            throw new Error("The compiled effect-state app did not mount its root box.");

          const nativeInput = inputChildAt(rootBox, 0);
          const observationText = rootBox.getChildren()[1];

          if (!observationText)
            throw new Error("The compiled effect-state output was not installed.");

          const expectedStates = [
            {
              value: "entry:0",
              maxLength: 20,
              observation: "seen:0 entry:0 max:20 attached:true focus:true",
            },
            {
              value: "entry:1",
              maxLength: 21,
              observation: "seen:1 entry:1 max:21 attached:true focus:true",
            },
            {
              value: "entry:2",
              maxLength: 22,
              observation: "seen:2 entry:2 max:22 attached:true focus:true",
            },
          ];

          for (const [index, expected] of expectedStates.entries()) {
            if (index > 0) {
              mockInput.pressEnter();

              await root.settled();

              await flush();
            }

            expect(renderer.root.getChildren()).toHaveLength(1);
            expect(renderer.root.getChildren()[0]).toBe(rootBox);
            expect(rootBox.getChildren()).toHaveLength(2);
            expect(rootBox.getChildren()[0]).toBe(nativeInput);
            expect(rootBox.getChildren()[1]).toBe(observationText);
            expect(nativeInput.parent).toBe(rootBox);
            expect(nativeInput.value).toBe(expected.value);
            expect(nativeInput.maxLength).toBe(expected.maxLength);
            expect(nativeInput.focused).toBe(true);
            expect(textContent(observationText)).toBe(expected.observation);
            expect(captureCharFrame()).toContain(expected.observation);
          }

          expect(failures).toStrictEqual([]);
        } finally {
          root.dispose();
        }
      });
    }),
  { timeout: 30_000 },
);

test(
  "compiled keyed rows retain native inputs through reorder and dispose removed lifetimes",
  async () =>
    withCompiledTerminalFixture(async ({ App, fixture }) => {
      await withRenderer(async ({ renderer, mockInput, flush, captureCharFrame }) => {
        const failures: unknown[] = [];
        const root = createRenderHostRoot(
          createTerminalHost(renderer, (error) => failures.push(error)),
          { onFailure: (error) => failures.push(error) },
        );
        let retainedB: InputRenderable | undefined;
        let retainedTextB: Renderable | undefined;
        let remountedConditional: { readonly isDestroyed: boolean } | undefined;

        try {
          root.mount(App, {});

          await root.settled();

          await flush();

          const rootBox = renderer.root.getChildren()[0];

          if (!rootBox) throw new Error("The compiled creator app did not mount its root box.");

          const initialChildren = rootBox.getChildren();
          const nativeA = inputChildAt(rootBox, 1);
          const nativeB = inputChildAt(rootBox, 3);
          const textA = initialChildren[2];
          const textB = initialChildren[4];

          if (!textA || !textB) throw new Error("The compiled rows did not mount both text roots.");

          retainedB = nativeB;
          retainedTextB = textB;

          expect(initialChildren).toHaveLength(7);
          expect(initialChildren[1]).toBe(nativeA);
          expect(initialChildren[2]).toBe(textA);
          expect(initialChildren[3]).toBe(nativeB);
          expect(initialChildren[4]).toBe(textB);
          expect(textContent(textA)).toBe("a:0:0");
          expect(textContent(textB)).toBe("b:2:0");
          expect(nativeA.parent).toBe(rootBox);
          expect(nativeB.parent).toBe(rootBox);
          expectEffectBatch(fixture, 0, [
            { id: "a", position: 0, count: 0, value: "a:0:0", maxLength: 20 },
            { id: "b", position: 2, count: 0, value: "b:2:0", maxLength: 22 },
          ]);
          expectFrameOrder(captureCharFrame(), ["START", "a:0:0", "b:2:0", "conditional:0", "END"]);

          const enterMark = fixture.effects.length;

          nativeA.focus();
          mockInput.pressEnter();

          await root.settled();

          await flush();

          expect(nativeA.value).toBe("a:0:1");
          expect(textContent(textA)).toBe("a:0:1");
          expectEffectBatch(fixture, enterMark, [
            { id: "a", position: 0, count: 1, value: "a:0:1", maxLength: 20 },
          ]);

          const reorderMark = fixture.effects.length;

          setFixtureOrder(fixture, ["b", "empty", "a"]);

          await root.settled();

          await flush();

          const reorderedChildren = rootBox.getChildren();

          expect(reorderedChildren).toHaveLength(7);
          expect(reorderedChildren[1]).toBe(nativeB);
          expect(reorderedChildren[2]).toBe(textB);
          expect(reorderedChildren[3]).toBe(nativeA);
          expect(reorderedChildren[4]).toBe(textA);
          expect(textContent(textB)).toBe("b:0:0");
          expect(textContent(textA)).toBe("a:2:1");
          expect(nativeA.value).toBe("a:2:1");
          expect(nativeA.maxLength).toBe(22);
          expect(nativeB.value).toBe("b:0:0");
          expect(nativeB.maxLength).toBe(20);
          expectEffectBatch(fixture, reorderMark, [
            { id: "b", position: 0, count: 0, value: "b:0:0", maxLength: 20 },
            { id: "a", position: 2, count: 1, value: "a:2:1", maxLength: 22 },
          ]);
          expect(fixture.effectCleanups.some((item) => item === "row:a:0:1")).toBe(true);
          expectFrameOrder(captureCharFrame(), ["START", "b:0:0", "a:2:1", "conditional:0", "END"]);

          setFixtureOrder(fixture, ["b"]);

          await root.settled();

          await flush();

          expect(nativeA.isDestroyed).toBe(true);
          expect(textA.isDestroyed).toBe(true);
          expect(nativeB.isDestroyed).toBe(false);
          expect(textB.isDestroyed).toBe(false);
          expect(rootBox.getChildren()).toHaveLength(5);
          expect(rootBox.getChildren()[1]).toBe(nativeB);
          expect(() => rowControlFor(fixture, "a").increment()).toThrow();
          expect(fixture.cleanups.filter((item) => item === "row:a")).toHaveLength(1);
          expect(fixture.cleanups.filter((item) => item === "row:empty")).toHaveLength(1);

          const firstConditional = conditionalControlFor(fixture);

          firstConditional.increment();

          await root.settled();

          await flush();

          const firstConditionalNode = rootBox.getChildren()[3];

          if (!firstConditionalNode) throw new Error("The conditional text was not installed.");

          expectFrameOrder(captureCharFrame(), ["START", "b:0:0", "conditional:1", "END"]);

          setFixtureConditional(fixture, false);

          await root.settled();

          await flush();

          expect(firstConditionalNode.isDestroyed).toBe(true);
          expect(rootBox.getChildren()).toHaveLength(4);
          expect(() => firstConditional.increment()).toThrow();
          expect(fixture.cleanups.filter((item) => item === "conditional")).toHaveLength(1);

          setFixtureConditional(fixture, true);

          await root.settled();

          await flush();

          const nextConditional = conditionalControlFor(fixture);
          const nextConditionalNode = rootBox.getChildren()[3];

          if (!nextConditionalNode)
            throw new Error("The remounted conditional text was not installed.");

          remountedConditional = nextConditionalNode;

          expect(nextConditional).not.toBe(firstConditional);
          expect(nextConditionalNode).not.toBe(firstConditionalNode);
          expectFrameOrder(captureCharFrame(), ["START", "b:0:0", "conditional:0", "END"]);

          nextConditional.increment();

          await root.settled();

          await flush();

          expectFrameOrder(captureCharFrame(), ["START", "b:0:0", "conditional:1", "END"]);
        } finally {
          root.dispose();
        }

        if (!retainedB) throw new Error("The keyed B input was not captured.");

        if (!retainedTextB) throw new Error("The keyed B text root was not captured.");

        if (!remountedConditional)
          throw new Error("The remounted conditional text was not captured.");

        expect(retainedB.isDestroyed).toBe(true);
        expect(retainedTextB.isDestroyed).toBe(true);
        expect(remountedConditional.isDestroyed).toBe(true);
        expect(fixture.cleanups.filter((item) => item === "row:b")).toHaveLength(1);
        expect(fixture.cleanups.filter((item) => item === "conditional")).toHaveLength(2);
        expect(failures).toStrictEqual([]);
      });
    }),
  { timeout: 30_000 },
);

test(
  "compiled suspension retains native nodes in place and installs current values before resumed effects",
  async () =>
    withCompiledTerminalFixture(async ({ App, fixture }) => {
      await withRenderer(async ({ renderer, flush, captureCharFrame }) => {
        const failures: unknown[] = [];
        const root = createRenderHostRoot(
          createTerminalHost(renderer, (error) => failures.push(error)),
          { onFailure: (error) => failures.push(error) },
        );
        let nativeA: InputRenderable | undefined;
        let nativeB: InputRenderable | undefined;
        let textA: Renderable | undefined;
        let textB: Renderable | undefined;

        try {
          root.mount(App, {});

          await root.settled();

          await flush();

          const rootBox = renderer.root.getChildren()[0];

          if (!rootBox) throw new Error("The compiled creator app did not mount its root box.");

          nativeA = inputChildAt(rootBox, 1);
          nativeB = inputChildAt(rootBox, 3);

          const initialChildren = rootBox.getChildren();

          textA = initialChildren[2];
          textB = initialChildren[4];

          if (!textA || !textB) throw new Error("The compiled rows did not mount both text roots.");

          expect(initialChildren[1]).toBe(nativeA);
          expect(initialChildren[2]).toBe(textA);
          expect(initialChildren[3]).toBe(nativeB);
          expect(initialChildren[4]).toBe(textB);
          expect(textContent(textA)).toBe("a:0:0");
          expect(textContent(textB)).toBe("b:2:0");

          const effectsBeforePause = fixture.effects.length;
          const effectCleanupsBeforePause = fixture.effectCleanups.length;

          root.owner.suspend();

          expect(fixture.effectCleanups.slice(effectCleanupsBeforePause).sort()).toStrictEqual([
            "row:a:0:0",
            "row:b:2:0",
          ]);
          expect(fixture.cleanups).toStrictEqual([]);

          setFixtureOrder(fixture, ["b", "empty", "a"]);
          rowControlFor(fixture, "a").increment();

          await root.settled();

          await flush();

          expect(fixture.effects).toHaveLength(effectsBeforePause);
          expect(fixture.effectCleanups.slice(effectCleanupsBeforePause).sort()).toStrictEqual([
            "row:a:0:0",
            "row:b:2:0",
          ]);
          expect(fixture.cleanups).toStrictEqual([]);
          expect(rootBox.getChildren()[1]).toBe(nativeA);
          expect(rootBox.getChildren()[2]).toBe(textA);
          expect(rootBox.getChildren()[3]).toBe(nativeB);
          expect(rootBox.getChildren()[4]).toBe(textB);
          expect(textContent(textA)).toBe("a:0:0");
          expect(textContent(textB)).toBe("b:2:0");
          expect(nativeA.value).toBe("a:0:0");
          expect(nativeA.maxLength).toBe(20);
          expect(nativeB.value).toBe("b:2:0");
          expect(nativeB.maxLength).toBe(22);

          const resumedEffectMark = fixture.effects.length;

          root.owner.resume();

          expect(rootBox.getChildren()[1]).toBe(nativeB);
          expect(rootBox.getChildren()[2]).toBe(textB);
          expect(rootBox.getChildren()[3]).toBe(nativeA);
          expect(rootBox.getChildren()[4]).toBe(textA);
          expect(textContent(textA)).toBe("a:2:1");
          expect(textContent(textB)).toBe("b:0:0");
          expect(nativeA.value).toBe("a:2:1");
          expect(nativeA.maxLength).toBe(22);
          expect(nativeB.value).toBe("b:0:0");
          expect(nativeB.maxLength).toBe(20);

          await root.settled();

          await flush();

          expectEffectBatch(fixture, resumedEffectMark, [
            { id: "b", position: 0, count: 0, value: "b:0:0", maxLength: 20 },
            { id: "a", position: 2, count: 1, value: "a:2:1", maxLength: 22 },
          ]);
          expectFrameOrder(captureCharFrame(), ["START", "b:0:0", "a:2:1", "conditional:0", "END"]);
          expect(textContent(textA)).toBe("a:2:1");
          expect(textContent(textB)).toBe("b:0:0");
        } finally {
          root.dispose();
        }

        if (!nativeA || !nativeB || !textA || !textB)
          throw new Error("The compiled native rows were not captured.");

        expect(nativeA.isDestroyed).toBe(true);
        expect(nativeB.isDestroyed).toBe(true);
        expect(textA.isDestroyed).toBe(true);
        expect(textB.isDestroyed).toBe(true);
        expect(() => rowControlFor(fixture, "a").increment()).toThrow();
        expect(fixture.cleanups.filter((item) => item === "row:a")).toHaveLength(1);
        expect(fixture.cleanups.filter((item) => item === "row:b")).toHaveLength(1);
        expect(failures).toStrictEqual([]);
      });
    }),
  { timeout: 30_000 },
);
