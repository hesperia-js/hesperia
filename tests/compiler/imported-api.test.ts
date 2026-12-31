import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { treaty } from "@elysia/eden";
import { Elysia } from "elysia";
import { Window, type HTMLButtonElement as HappyDOMHTMLButtonElement } from "happy-dom";
import type { Component, Rendered } from "hesperia";
import type { RouteTable } from "hesperia/routing";
import { ProjectError } from "@hesperia/tooling/project-service";
import type {
  NativeValidationGate,
  NativeValidationHarness,
} from "./fixtures/applications/imported-api/src/validation";
import { compile } from "../../packages/compiler/src/index.ts";
import { createElysiaHttpApi } from "../../packages/elysia/src/http-adapter.ts";
import { bindImported, mount, Owner, type RuntimeContext } from "hesperia/runtime";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "../tooling/fixture-dependencies.ts";
import { installHistoryCloneAdapter } from "../routing/history-platform.ts";

type WorkerClient = typeof import("../../packages/tooling/dist/project-worker-client.js");

const workerClientURL = new URL(
  "./project-worker-client.js",
  import.meta.resolve("@hesperia/tooling/project-service"),
);
const { buildInProjectProcess }: WorkerClient = await import(workerClientURL.href);

const fixtureDirectory = resolve(import.meta.dir, "../../.hesperia");

const importedApiFixtures = join(import.meta.dir, "fixtures/applications/imported-api");

async function writeFixture(name: string, source: string): Promise<string> {
  await mkdir(fixtureDirectory, { recursive: true });

  const filename = join(fixtureDirectory, `${name}-${randomUUID()}.ts`);

  await writeFile(filename, source);

  return filename;
}

async function importGenerated<T extends object>(code: string): Promise<T> {
  await mkdir(fixtureDirectory, { recursive: true });

  const filename = join(fixtureDirectory, `imported-api-${randomUUID()}.mjs`);

  await writeFile(filename, code);

  try {
    return await import(pathToFileURL(filename).href);
  } finally {
    await unlink(filename);
  }
}

test("a named default component retains its sibling binding and one exported definition", async () => {
  const result = await compile(
    `export default function Shell() {
  return <main>retained</main>;
}
export function Sibling() {
  return <Shell />;
}
export const reference = () => Shell;`,
    { filename: "named-default.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);
  const generated = await importGenerated<{
    default: Component;
    Sibling: Component;
    reference: () => Component;
  }>(result.code);

  expect(generated.reference()).toBe(generated.default);
  const window = new Window();
  const target = window.document.createElement("div");

  window.document.body.append(target);

  const app = mount(target as unknown as Element, generated.Sibling, {});

  try {
    await app.settled();
    expect(target.querySelector("main")?.textContent).toBe("retained");
  } finally {
    app.dispose();
    await window.happyDOM.close();
  }
});

test("direct imported values are preserved while component references bind through the owner", async () => {
  const result = await compile(
    `import api, { helper as named } from "./api";
import * as tools from "./tools";
export function App() {
  const user = api.users.get("ada");
  return <main>{user.value()}:{named()}:{tools.value}</main>;
}`,
    { filename: "imported-api.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.code).toContain('import api, { helper as named } from "./api";');

  expect(result.code).toContain('import * as tools from "./tools";');

  expect(result.code).toContain("_$.bindImported(owner, api)");

  expect(result.code).toContain("_$.bindImported(owner, named)");

  expect(result.code).toContain("_$.bindImported(owner, tools");
});

test("a directly imported form operation binds validation to each compiled component owner", async () => {
  const result = await compile(
    `import { form as createForm } from "hesperia/client";
export const inputs: unknown[] = [];
export const controllers: { run(input: string): PromiseLike<unknown> }[] = [];
const schema = {
  "~standard": {
    version: 1 as const,
    vendor: "hesperia-compiler-test",
    validate(input: unknown) {
      inputs.push(input);
      return { value: String(input).toUpperCase() };
    },
  },
};
export function Form() {
  controllers.push(createForm(schema));
  return <output>ready</output>;
}`,
    { filename: "form-operation.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const generated = await importGenerated<{
    Form: Component;
    inputs: unknown[];
    controllers: { run(input: string): PromiseLike<unknown> }[];
  }>(result.code);
  const window = new Window();
  const firstTarget = window.document.createElement("section");
  const secondTarget = window.document.createElement("section");

  window.document.body.append(firstTarget, secondTarget);

  const first = mount(firstTarget as unknown as Element, generated.Form, {});
  const second = mount(secondTarget as unknown as Element, generated.Form, {});

  try {
    await first.settled();

    await second.settled();

    expect(generated.controllers).toHaveLength(2);

    await generated.controllers[0]!.run("ada");

    first.dispose();

    await expect(
      Promise.resolve().then(() => generated.controllers[0]!.run("disposed")),
    ).rejects.toThrow();

    await generated.controllers[1]!.run("grace");

    expect(generated.inputs).toStrictEqual(["ada", "grace"]);

    expect(secondTarget.textContent).toBe("ready");
  } finally {
    first.dispose();

    second.dispose();

    await window.happyDOM.close();
  }
});

test("a compiled component consumes a public adapted API while ordinary namespace values stay live", async () => {
  const apiFile = await writeFixture(
    "api",
    await readFile(join(importedApiFixtures, "adapted-api.ts"), "utf8"),
  );

  const componentFile = join(fixtureDirectory, `component-${randomUUID()}.tsx`);

  await writeFile(
    componentFile,
    `import defaultApi, { api as namedApi, recordRender, registerQueryViews, registerTask } from "./${apiFile.split(/[\\/]/).pop()}";
import * as modules from "./${apiFile.split(/[\\/]/).pop()}";
import { client } from "hesperia";
import { queryOptions } from "hesperia/aeolia";
export default function App() {
  recordRender();
  const user = namedApi.user.get("ada");
  const listWithOptions = namedApi.list(
    queryOptions({ initial: "initial list", revalidateAfterMs: 5_000 }),
  );
  const listBare = namedApi.list();
  const listOverride = namedApi.listOverride(
    queryOptions({ initial: "unoverridden list", revalidateAfterMs: 5_000 }),
    { initial: "overridden list" },
  );
  const optionLikeInput = { revalidateAfterMs: "preserved as query input" };
  const optionLikeImplicit = namedApi.optionLike(optionLikeInput);
  const optionLikeExplicit = namedApi.optionLike(optionLikeInput, { revalidateAfterMs: 5_000 });
  const optionalUndefined = namedApi.optionalInput(undefined);
  const overlapImplicit = namedApi.overlap({ initial: "implicit overlap" });
  const overlapExplicit = namedApi.overlap(
    { initial: "overlap result" },
    queryOptions({ revalidateAfterMs: 5_000 }),
  );
  registerQueryViews({
    listWithOptions,
    listBare,
    optionLikeImplicit,
    optionLikeExplicit,
    optionalUndefined,
    overlapImplicit,
    overlapExplicit,
  });
  const save = defaultApi.save();
  const saveInputless = defaultApi.saveInputless();
  const task = client.task(({ signal }) => async (name) => {
    const result = await user;
    const saved = await save.run(name, queryOptions({ abortSignal: signal }));
    await saveInputless.run(queryOptions({ abortSignal: signal }));
    await saveInputless.run(
      queryOptions({ abortSignal: AbortSignal.abort("overridden caller") }),
      { abortSignal: signal },
    );
    return result().name + ":" + saved.saved;
  });
  registerTask(task);
  return <section>
    <button>{modules.native.method()}:{new modules.Box("box").value}:{task.value() ?? "idle"}</button>
    <output id="list-with-options">{listWithOptions.value() ?? "pending"}</output>
    <output id="list-bare">{listBare.value() ?? "pending"}</output>
    <output id="list-override">{listOverride.value() ?? "pending"}</output>
    <output id="option-like-implicit">{optionLikeImplicit.value() ?? "pending"}</output>
    <output id="option-like-explicit">{optionLikeExplicit.value() ?? "pending"}</output>
    <output id="optional-undefined">{optionalUndefined.value() ?? "pending"}</output>
    <output id="overlap-explicit">{overlapExplicit.value() ?? "pending"}</output>
  </section>;
}`,
  );

  const shimFile = await writeFixture(
    "runtime-shim",
    `export * from "hesperia/runtime";
export { registerDeparture } from "hesperia/routing";
`,
  );

  try {
    const plainOptions = 'api.list({ initial: "plain options" })';
    const brandedRequired = 'api.overlap(queryOptions({ initial: "required input" }))';
    const brandedRequiredOverride = 'overlap(queryOptions({ initial: "required input" }), {})';
    const brandedRequiredMutation =
      "runRequired(queryOptions({ abortSignal: AbortSignal.abort() }), {})";
    const rawBranded = 'graph.api.list(queryOptions({ initial: "raw initial" }))';

    const invalidSource = `import { api, graph } from "./${apiFile.split(/[\\/]/).pop()}";
import { queryOptions } from "hesperia/aeolia";
type OperationAlias<F> = F;
export function App() {
  const overlap: OperationAlias<typeof api.overlap> = api.overlap;
  const save = api.saveOverlap();
  const runRequired: OperationAlias<typeof save.run> = save.run;
  const first = ${plainOptions};
  const second = ${brandedRequired};
  const third = ${brandedRequiredOverride};
  const mutate = () => ${brandedRequiredMutation};
  const raw = ${rawBranded};
  void first;
  void second;
  void third;
  void mutate;
  return <output>{raw.value.get()}</output>;
}`;

    const invalid = await compile(invalidSource, {
      filename: join(fixtureDirectory, `invalid-query-options-${randomUUID()}.tsx`),
      runtimeModule: pathToFileURL(shimFile).href,
    });

    const callDiagnostics = invalid.diagnostics.filter(
      (diagnostic) => diagnostic.code === "HES-API-CALL",
    );

    const invalidCallRanges = [
      plainOptions,
      brandedRequired,
      brandedRequiredOverride,
      brandedRequiredMutation,
    ].map((call) => {
      const start = invalidSource.indexOf(call);

      return { start, end: start + call.length };
    });

    expect(
      invalid.diagnostics.filter(
        ({ span }) =>
          !span ||
          !invalidCallRanges.some((range) => span.start >= range.start && span.end <= range.end),
      ),
    ).toStrictEqual([]);

    expect(callDiagnostics).toHaveLength(4);

    for (const [call, message] of [
      [plainOptions, "Use queryOptions"],
      [brandedRequired, "This operation declares an input"],
      [brandedRequiredOverride, "This operation declares an input"],
      [brandedRequiredMutation, "This operation declares an input"],
    ] as const) {
      const start = invalidSource.indexOf(call);
      const diagnostic = callDiagnostics.find((item) => item.span?.start === start);

      expect(diagnostic).toMatchObject({
        severity: "error",
        span: { start, end: start + call.length },
      });
      expect(diagnostic?.message).toContain(message);
    }

    const componentSource = await Bun.file(componentFile).text();

    const result = await compile(componentSource, {
      filename: componentFile,
      runtimeModule: pathToFileURL(shimFile).href,
    });

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.code).toMatch(/\.list\(\s*undefined,/);
    expect(result.code).toMatch(/\.optionLike\(\s*optionLikeInput\s*\)/);
    expect(result.code).toMatch(/\.optionLike\(\s*optionLikeInput\s*,\s*\{/);
    expect(result.code).toMatch(/\.optionalInput\(\s*undefined\s*\)/);
    expect(result.code).toMatch(/\.run\(\s*undefined,/);

    const module = await importGenerated<{ default: (props: object) => unknown }>(result.code);

    const apiModule = await import(pathToFileURL(apiFile).href);

    const window = new Window();

    try {
      const first = mount(window.document.body as unknown as Element, module.default as never, {});

      const button = window.document.querySelector("button") as unknown as HTMLButtonElement;

      await first.settled();

      expect(button.textContent).toBe("before:box:idle");

      expect(apiModule.currentLabel).toBe("before");

      const firstTask = apiModule.activeTasks[0];

      const firstRun = firstTask.run("Grace");

      expect(apiModule.queryResolvers).toHaveLength(1);

      const secondTarget = window.document.createElement("section");

      window.document.body.append(secondTarget);

      const second = mount(secondTarget as unknown as Element, module.default as never, {});

      await second.settled();

      const secondButton = secondTarget.querySelector("button") as unknown as HTMLButtonElement;

      const queryViewSets = apiModule.queryViewSets as {
        readonly listWithOptions: {
          readonly key: unknown;
          readonly ready: Promise<string>;

          revalidate(): Promise<void>;
        };
        readonly listBare: { readonly key: unknown; readonly ready: Promise<string> };
        readonly optionLikeImplicit: { readonly key: unknown; readonly ready: Promise<string> };
        readonly optionLikeExplicit: { readonly key: unknown; readonly ready: Promise<string> };
        readonly optionalUndefined: { readonly key: unknown; readonly ready: Promise<string> };
        readonly overlapImplicit: { readonly ready: Promise<string> };
        readonly overlapExplicit: { readonly ready: Promise<string> };
      }[];

      const listResolvers = apiModule.listResolvers as ((value: string) => void)[];

      const optionLikeResolvers = apiModule.optionLikeResolvers as {
        readonly input: { readonly revalidateAfterMs: string };
        readonly resolve: (value: string) => void;
      }[];

      const secondTask = apiModule.activeTasks[1];

      const secondRun = secondTask.run("Grace");

      expect(apiModule.queryResolvers).toHaveLength(1);

      expect(queryViewSets).toHaveLength(2);

      const listRefresh = queryViewSets[0]!.listWithOptions.revalidate();

      expect(listResolvers).toHaveLength(1);

      for (const id of ["list-with-options", "list-bare"]) {
        expect(
          [...window.document.querySelectorAll(`#${id}`)].map((node) => node.textContent),
        ).toEqual(["initial list", "initial list"]);
      }

      expect(
        [...window.document.querySelectorAll("#list-override")].map((node) => node.textContent),
      ).toStrictEqual(["overridden list", "overridden list"]);

      const queryReadiness = queryViewSets.flatMap((views) => [
        views.listWithOptions.ready,
        views.listBare.ready,
        views.optionLikeImplicit.ready,
        views.optionLikeExplicit.ready,
        views.optionalUndefined.ready,
        views.overlapImplicit.ready,
        views.overlapExplicit.ready,
      ]);

      expect(queryViewSets[0]?.listWithOptions.key).toBe(queryViewSets[0]?.listBare.key);

      expect(queryViewSets[0]?.optionLikeImplicit.key).toBe(
        queryViewSets[0]?.optionLikeExplicit.key,
      );

      expect(listResolvers).toHaveLength(1);

      expect(optionLikeResolvers).toHaveLength(1);

      expect(optionLikeResolvers[0]?.input).toStrictEqual({
        revalidateAfterMs: "preserved as query input",
      });

      expect(apiModule.optionalInputCalls).toStrictEqual([undefined]);

      listResolvers.shift()!("loaded list");

      optionLikeResolvers.shift()!.resolve("loaded option-like input");

      await Promise.all([listRefresh, ...queryReadiness]);

      expect(apiModule.overlapFetchInputs).toContainEqual({ initial: "implicit overlap" });

      await Promise.all([first.settled(), second.settled()]);

      for (const id of ["list-with-options", "list-bare"]) {
        expect(
          [...window.document.querySelectorAll(`#${id}`)].map((node) => node.textContent),
        ).toEqual(["loaded list", "loaded list"]);
      }

      for (const id of ["option-like-implicit", "option-like-explicit"]) {
        expect(
          [...window.document.querySelectorAll(`#${id}`)].map((node) => node.textContent),
        ).toEqual(["loaded option-like input", "loaded option-like input"]);
      }

      expect(
        [...window.document.querySelectorAll("#optional-undefined")].map(
          (node) => node.textContent,
        ),
      ).toEqual(["input was undefined", "input was undefined"]);

      expect(
        [...window.document.querySelectorAll("#overlap-explicit")].map((node) => node.textContent),
      ).toEqual(["overlap result", "overlap result"]);

      first.dispose();

      await expect(firstRun).rejects.toHaveProperty("kind", "cancelled");

      apiModule.queryResolvers.shift()!({ name: "Ada" });

      await expect(secondRun).resolves.toBe("Ada:Grace");

      expect(apiModule.saveCalls).toStrictEqual(["Grace"]);
      expect(apiModule.inputlessSaveCalls).toStrictEqual([
        { input: undefined, aborted: false },
        { input: undefined, aborted: false },
      ]);

      expect(secondButton.textContent).toBe("before:box:Ada:Grace");

      expect(apiModule.currentLabel).toBe("before");

      expect(apiModule.renderCount).toBe(2);

      second.dispose();

      apiModule.graph.dispose();
    } finally {
      window.close();
    }
  } finally {
    await Promise.all([unlink(apiFile), unlink(componentFile), unlink(shimFile)]);
  }
});

type EmittedEdenProbe = Pick<
  typeof import("hesperia/runtime"),
  "bindImported" | "defineComponent" | "mount"
> & {
  readonly createEdenProbeApi: () => object;
};

type NullableEdenApi = {
  readonly nullable: { readonly get: () => { readonly ready: Promise<null> } };
};

function edenMemberReads(action: () => void): string[] {
  const descriptors = spyOn(Object, "getOwnPropertyDescriptor");
  let calls: typeof descriptors.mock.calls;

  try {
    action();
    calls = [...descriptors.mock.calls];
  } finally {
    descriptors.mockRestore();
  }

  return calls.flatMap(([source, key]) =>
    typeof key === "string" &&
    /^route[0-9]+$/.test(key) &&
    typeof Object.getOwnPropertyDescriptor(source, key)?.value === "function"
      ? [key]
      : [],
  );
}

function edenRouteNames(count: number): string[] {
  return Array.from({ length: count }, (_, index) => "route" + index).sort();
}

async function verifyEmittedEdenProjection(
  window: Window,
  emitted: EmittedEdenProbe,
  cleanupErrors: unknown[],
): Promise<void> {
  const body = window.document.body;

  if (!body?.isConnected) throw new Error("The emitted Eden probe requires a live document body");

  let selectedMarker!: object;
  const captured = edenMemberReads(() => {
    selectedMarker = emitted.createEdenProbeApi();
  });
  const read = Reflect.get;
  let hidden = 0;
  const omitCapability = spyOn(Reflect, "get").mockImplementation(
    new Proxy(read, {
      apply(get, receiver, args) {
        const original: unknown = Reflect.apply(get, receiver, args);

        if (
          args[1] !== "markOwnedProviderProjectionV2" ||
          read(args[0], "bindImported") !== emitted.bindImported
        )
          return original;

        expect(typeof original).toBe("function");
        hidden++;

        return undefined;
      },
    }),
  );
  let eagerMarker: object;

  try {
    // Hide just the optional export at the real emitted client's discovery point.
    eagerMarker = emitted.createEdenProbeApi();
  } finally {
    omitCapability.mockRestore();
  }

  expect(hidden).toBe(1);

  const owners: ReturnType<EmittedEdenProbe["mount"]>[] = [];
  const targets: Element[] = [];

  async function bindBoth() {
    let selected!: NullableEdenApi;
    let eager!: NullableEdenApi;
    let selectedReads!: string[];
    let eagerReads!: string[];
    const component = emitted.defineComponent<Record<string, never>>((owner) => {
      selectedReads = edenMemberReads(() => {
        selected = emitted.bindImported(owner, selectedMarker) as NullableEdenApi;
      });
      eagerReads = edenMemberReads(() => {
        eager = emitted.bindImported(owner, eagerMarker) as NullableEdenApi;
      });

      return "ready";
    });
    const target = window.document.createElement("section");

    body.append(target);
    targets.push(target as unknown as Element);

    const mounted = emitted.mount(target as unknown as Element, component, {});

    owners.push(mounted);
    await mounted.settled();

    return { selected, eager, selectedReads, eagerReads };
  }

  try {
    const first = await bindBoth();
    const second = await bindBoth();
    const expected = edenRouteNames(captured.length);

    expect(expected.length).toBeGreaterThanOrEqual(16);
    expect(captured.toSorted()).toStrictEqual(expected);
    expect(first.selectedReads).toEqual([]);
    expect(first.eagerReads.toSorted()).toStrictEqual(expected);
    expect(second.selectedReads).toEqual([]);
    expect(second.eagerReads.toSorted()).toStrictEqual(expected);
    expect(first.selected).not.toBe(second.selected);
    expect(first.eager).not.toBe(second.eager);

    let readSelected!: NullableEdenApi["nullable"]["get"];
    let readEager!: NullableEdenApi["nullable"]["get"];

    const visited = edenMemberReads(() => {
      readSelected = second.selected.nullable.get;
    });

    expect(visited).toHaveLength(1);
    expect(visited.every((name) => expected.includes(name))).toBe(true);
    expect(
      edenMemberReads(() => {
        readEager = second.eager.nullable.get;
      }),
    ).toEqual([]);

    expect(await readSelected().ready).toBeNull();
    expect(await readEager().ready).toBeNull();
  } finally {
    for (const owner of owners.reverse()) {
      try {
        await owner.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const target of targets) {
      try {
        target.remove();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }
}

test("an owner-bound Elysia adapter retains the constructor route across validation defaults", async () => {
  let requests = 0;
  const app = new Elysia().get("/constructor", () => {
    requests += 1;

    return { value: "constructor" };
  });

  try {
    await app.listen(0);

    const baseUrl = app.server?.url.href;

    if (baseUrl === undefined) throw new Error("Elysia did not publish its listener URL.");

    const nativeClient = treaty<typeof app>(baseUrl);
    const constructorRoutes = [{ method: "GET", path: "/constructor" }] as const;
    const constructorOutput = {
      "~standard": {
        version: 1 as const,
        vendor: "constructor-route-test",
        validate(value: unknown) {
          if (typeof value !== "object" || value === null || !("value" in value))
            return { issues: [{ message: "Missing constructor route value" }] };

          return { value: { value: `default:${String(value.value)}` } };
        },
      },
    };
    const constructorOptions: readonly ({ readonly validation: unknown } | undefined)[] = [
      undefined,
      { validation: {} },
      { validation: { constructor: { get: { output: constructorOutput } } } },
    ];

    expect(() =>
      createElysiaHttpApi(nativeClient, constructorRoutes, [], {
        validation: { constructor: { get: () => {} } },
      }),
    ).toThrow(TypeError);
    expect(requests).toBe(0);

    for (const [index, options] of constructorOptions.entries()) {
      const marker = createElysiaHttpApi(nativeClient, constructorRoutes, [], options);
      const context = {
        document: {} as Document,
        container: {} as Element,
        onError: (error: unknown) => {
          throw error;
        },
        warn: () => undefined,
        nextGeneration: 0,
        scheduler: undefined,
      } as unknown as RuntimeContext;
      const owner = new Owner(context, null, `prototype-route-${index}`);
      let bound: typeof marker | undefined;

      try {
        bound = bindImported(owner, marker) as typeof marker;
        const view = bound.constructor.get();

        owner.commit();
        await expect(view.ready).resolves.toStrictEqual({
          value: index === 2 ? "default:constructor" : "constructor",
        });
      } finally {
        await owner.dispose();
      }

      if (bound === undefined) throw new Error("The constructor route was not bound.");

      expect(() => bindImported(owner, marker)).toThrow();
      let staleError: unknown;

      try {
        bound.constructor.get();
      } catch (error) {
        staleError = error;
      }

      expect(staleError).toMatchObject({ name: "RenderFault", kind: "disposed" });
      expect(requests).toBe(index + 1);
    }
  } finally {
    if (app.server) await app.stop(true);
  }
});

test("a compiled Elysia client adapts real Treaty HTTP routes through owner-bound queries and mutations", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-elysia-http-adapter-"));

  const serverFilename = join(root, "src/server.ts");

  const clientAppFilename = join(root, "src/client-app.ts");

  const clientFilename = join(root, "src/client.ts");

  const clientEffectsFilename = join(root, "src/client-effects.ts");

  const shellFilename = join(root, "app.tsx");

  const globalBridge = globalThis as typeof globalThis & {
    __hesperiaR16ServerImports?: number;
    __hesperiaR16AllowServerImport?: boolean;
    __hesperiaR16ServerUrl?: string;
    __hesperiaR16ObserveRequest?: (path: string, options: RequestInit) => void;
    __hesperiaR16ObserveResponse?: (response: Response) => void;
    __hesperiaR16SaveSignal?: AbortSignal;
    __hesperiaR16SaveRun?: Promise<unknown>;
    __hesperiaR16SearchRun?: Promise<unknown>;
    __hesperiaR16PreviewRefreshRun?: Promise<unknown>;
    __hesperiaR16ArrayRevalidateRun?: Promise<void>;
    __hesperiaR16EmptyMutationRun?: Promise<unknown>;
    __hesperiaR16CaptureEmptyMutation?: (
      task: object,
      brandSignal: (signal: AbortSignal) => object,
    ) => void;
    __hesperiaR16CaptureRetainedGet?: (
      seededGet: object,
      guardedGet: object,
      brandInitial: (initial: { position: string; id: string }) => object,
    ) => void;
    __hesperiaR16PendingRun?: Promise<unknown>;
    __hesperiaR16QueryKeys?: unknown[];
    __hesperiaR16ArrayQueryKeys?: unknown[];
    __hesperiaR16PathKeys?: {
      readonly repeatedFirst: string;
      readonly repeatedSecond: string;
      readonly optionalOmitted: string;
      readonly optionalPresent: string;
    }[];
    __hesperiaR16InitialReady?: Promise<unknown>[];
    __hesperiaR16FailureReady?: Promise<
      { readonly state: "resolved" } | { readonly state: "rejected"; readonly error: unknown }
    >[];
    __hesperiaR16Validation?: NativeValidationHarness;
  };

  const previousWindow = Reflect.get(globalThis, "window");

  const previousServerImports = globalBridge.__hesperiaR16ServerImports;

  const previousAllowServerImport = globalBridge.__hesperiaR16AllowServerImport;

  const previousServerUrl = globalBridge.__hesperiaR16ServerUrl;

  const previousObserveRequest = globalBridge.__hesperiaR16ObserveRequest;

  const previousObserveResponse = globalBridge.__hesperiaR16ObserveResponse;

  const previousSaveSignal = globalBridge.__hesperiaR16SaveSignal;

  const previousSaveRun = globalBridge.__hesperiaR16SaveRun;

  const previousSearchRun = globalBridge.__hesperiaR16SearchRun;

  const previousPreviewRefreshRun = globalBridge.__hesperiaR16PreviewRefreshRun;

  const previousArrayRevalidateRun = globalBridge.__hesperiaR16ArrayRevalidateRun;

  const previousEmptyMutationRun = globalBridge.__hesperiaR16EmptyMutationRun;

  const previousCaptureEmptyMutation = globalBridge.__hesperiaR16CaptureEmptyMutation;

  const previousCaptureRetainedGet = globalBridge.__hesperiaR16CaptureRetainedGet;

  const previousPendingRun = globalBridge.__hesperiaR16PendingRun;

  const previousQueryKeys = globalBridge.__hesperiaR16QueryKeys;

  const previousArrayQueryKeys = globalBridge.__hesperiaR16ArrayQueryKeys;

  const previousPathKeys = globalBridge.__hesperiaR16PathKeys;

  const previousInitialReady = globalBridge.__hesperiaR16InitialReady;

  const previousFailureReady = globalBridge.__hesperiaR16FailureReady;

  const previousValidation = Object.getOwnPropertyDescriptor(
    globalBridge,
    "__hesperiaR16Validation",
  );

  let serverModule:
    | {
        readonly app: {
          readonly server?: { readonly url: URL };

          listen(port: number): unknown;

          stop(closeActiveConnections?: boolean): unknown;
        };
        readonly requests: readonly { readonly name: string; readonly data: unknown }[];
        readonly pendingStarted: Promise<void>;

        waitForRequest(name: string): Promise<{ readonly name: string; readonly data: unknown }>;

        waitForRequestCount(
          name: string,
          count: number,
        ): Promise<readonly { readonly name: string; readonly data: unknown }[]>;

        releasePending(): void;
      }
    | undefined;

  let listenerStarted = false;

  let mounted:
    | {
        dispose(reason?: unknown): void;

        settled(): Promise<void>;
      }
    | undefined;

  let secondMounted:
    | {
        dispose(reason?: unknown): void;

        settled(): Promise<void>;
      }
    | undefined;

  let secondValidationMounted: ReturnType<typeof mount> | undefined;

  let awaitedValidationMounted: ReturnType<typeof mount> | undefined;

  let browserWindow: Window | undefined;

  let testFailed = false;

  let testFailure: unknown;

  const cleanupErrors: unknown[] = [];

  const validationGates: { release(): void }[] = [];

  let standardSchemaLinked = false;

  const makeValidationGate = (): NativeValidationGate & { release(): void } => {
    let signalStart!: () => void;
    let signalRelease!: () => void;
    let started = false;

    const gate: NativeValidationGate & { release(): void } = {
      started: new Promise<void>((resolve) => {
        signalStart = resolve;
      }),
      promise: new Promise<void>((resolve) => {
        signalRelease = resolve;
      }),
      start() {
        if (started) return;

        started = true;
        signalStart();
      },
      release() {
        signalRelease();
      },
    };

    validationGates.push(gate);

    return gate;
  };

  try {
    await linkFrameworkPackages(root, { elysia: true, eden: true, elysiaAdapter: true });

    await mkdir(join(root, "node_modules/@standard-schema"), { recursive: true });

    await symlink(
      resolve(import.meta.dir, "../../node_modules/@standard-schema/spec"),
      join(root, "node_modules/@standard-schema/spec"),
      "junction",
    );

    standardSchemaLinked = true;

    await mkdir(dirname(serverFilename), { recursive: true });

    await writeFile(
      serverFilename,
      await readFile(join(importedApiFixtures, "src/server.ts"), "utf8"),
    );

    await writeFile(
      clientEffectsFilename,
      await readFile(join(importedApiFixtures, "src/client-effects.ts"), "utf8"),
    );

    await writeFile(
      clientAppFilename,
      await readFile(join(importedApiFixtures, "src/client-app.ts"), "utf8"),
    );

    await writeFile(
      join(root, "src/validation.ts"),
      await readFile(join(importedApiFixtures, "src/validation.ts"), "utf8"),
    );

    await writeFile(
      join(root, "src/validation-probe.tsx"),
      await readFile(join(importedApiFixtures, "src/validation-probe.tsx"), "utf8"),
    );

    await writeFile(
      clientFilename,
      `import { treaty } from "@elysia/eden";
import type { App } from "./client-app";
import { defineEdenEffect } from "@hesperia/elysia/effects";
import { pathParameters, withAeolia } from "@hesperia/elysia/client";
import {
  alternateSearchInput,
  alternateSearchOutput,
  failingSaveOutput,
  fileOutput,
  nullableInput,
  saveInput,
  saveOutput,
  searchInput,
  searchOutput,
  userInput,
  userOutput,
} from "./validation";

const runtime = globalThis as typeof globalThis & {
  __hesperiaR16ServerUrl?: string;
  __hesperiaR16ObserveRequest?: (path: string, options: RequestInit) => void;
  __hesperiaR16ObserveResponse?: (response: Response) => void;
};
const client = treaty<App, { readonly "x-global-head": string }>(runtime.__hesperiaR16ServerUrl ?? "http://127.0.0.1:1", {
  headers(path) {
    return path === "/global-head" ? { "x-global-head": "R16_GLOBAL_HEAD_VALUE" } : undefined;
  },
  fetcher: new Proxy(fetch, {
    apply(target, thisArg, args) {
      const [path, options] = args;
      const url = typeof path === "string" ? path : path instanceof URL ? path.href : path.url;
      runtime.__hesperiaR16ObserveRequest?.(url, options ?? {});
      return Reflect.apply(target, thisArg, args);
    },
  }),
  onResponse(response) { runtime.__hesperiaR16ObserveResponse?.(response); },
});
export const api = withAeolia(client);
export const perCallApi = withAeolia(client, { validation: {} });
export const validatedApi = withAeolia(client, {
  validation: {
    "query-array": { get: { input: searchInput, output: searchOutput } },
    nullable: { get: { input: nullableInput } },
    save: { post: { input: saveInput, output: saveOutput } },
    users: { [pathParameters]: { get: { input: userInput, output: userOutput } } },
  },
});
export const aliasFromStaticApi = withAeolia(client, {
  validation: {
    files: { preview: { [pathParameters]: { get: { output: fileOutput } } } },
  },
});
export const aliasFromCaptureApi = withAeolia(client, {
  validation: {
    files: { [pathParameters]: { preview: { [pathParameters]: { get: { output: fileOutput } } } } },
  },
});

export function createEdenProbeApi() {
  return withAeolia(client);
}

type IsAssignable<From, To> = [From] extends [To] ? true : false;
type Equal<Left, Right> = IsAssignable<Left, Right> extends true
  ? IsAssignable<Right, Left>
  : false;
type IsOptional<Value, Key extends keyof Value> = {} extends Pick<Value, Key> ? true : false;
type Assert<Condition extends true> = Condition;
type AssertFalse<Condition extends false> = Condition;
type NullableQueryView = ReturnType<typeof api.nullable.get>;
type _NullableValueIsNull = Assert<
  Equal<ReturnType<NullableQueryView["value"]>, null | undefined>
>;
type _NullableReadyIsNull = Assert<Equal<Awaited<NullableQueryView["ready"]>, null>>;
type _NullableGetNeedsNoInput = Assert<
  IsAssignable<[], Parameters<typeof api.nullable.get>>
>;
type UserGetRequest = NonNullable<Parameters<ReturnType<typeof api.users>["get"]>[0]>;
type _UserQueryIsString = Assert<
  Equal<NonNullable<UserGetRequest["query"]>, { readonly sort: string }>
>;
type UserGetHeaders = NonNullable<UserGetRequest["headers"]>;
type _UserTenantHeaderIsString = Assert<Equal<UserGetHeaders["x-tenant"], string>>;
type _UserHeaderRetainsRequiredTenant = Assert<
  IsAssignable<{ readonly "x-tenant": string }, UserGetHeaders>
>;
type _UserGlobalHeadIsOptional = Assert<IsOptional<UserGetHeaders, "x-global-head">>;
type _UserHeaderStillRequiresTenant = AssertFalse<IsAssignable<{}, UserGetHeaders>>;
type _UserQueryIsRequired = AssertFalse<
  IsAssignable<{ readonly headers: { readonly "x-tenant": string } }, UserGetRequest>
>;
type _UserRequestHasDeclaredFields = Assert<
  IsAssignable<
    {
      readonly query: { readonly sort: string };
      readonly headers: { readonly "x-tenant": string };
    },
    UserGetRequest
  >
>;
type _UserHeadersAreRequired = AssertFalse<
  IsAssignable<{ readonly query: { readonly sort: string } }, UserGetRequest>
>;
type SaveTask = ReturnType<typeof api.save.post>;
type SaveRequest = Parameters<SaveTask["run"]>[0];
type SaveHeaders = NonNullable<SaveRequest["headers"]>;
type SaveBody = { readonly name: string; readonly optimistic: string };
type _SaveHeaderIsString = Assert<Equal<SaveHeaders["x-save"], string>>;
type _SaveBodyHasName = Assert<
  Equal<SaveRequest["body"], SaveBody>
>;
type _SaveQueryHasSource = Assert<
  Equal<NonNullable<SaveRequest["query"]>, { readonly source: string }>
>;
type _SaveHeaderRetainsRequiredXSave = Assert<
  IsAssignable<{ readonly "x-save": string }, SaveHeaders>
>;
type _SaveGlobalHeadIsOptional = Assert<IsOptional<SaveHeaders, "x-global-head">>;
type _SaveHeaderStillRequiresXSave = AssertFalse<IsAssignable<{}, SaveHeaders>>;
type _SaveRequestHasDeclaredFields = Assert<
  IsAssignable<
    {
      readonly body: SaveBody;
      readonly query: { readonly source: string };
      readonly headers: { readonly "x-save": string };
    },
    SaveRequest
  >
>;
type _SaveQueryAndHeadersAreRequired = AssertFalse<
  IsAssignable<{ readonly body: SaveBody }, SaveRequest>
>;
type _SaveBodyAndHeadersAreRequired = AssertFalse<
  IsAssignable<
    { readonly query: { readonly source: string }; readonly headers: { readonly "x-save": string } },
    SaveRequest
  >
>;
type _SaveBodyAndQueryAreRequired = AssertFalse<
  IsAssignable<
    { readonly body: SaveBody; readonly query: { readonly source: string } },
    SaveRequest
  >
>;
type GlobalHeadGetArguments = Parameters<(typeof api)["global-head"]["get"]>;
type _GlobalHeadGetAllowsNoRequest = Assert<IsAssignable<[], GlobalHeadGetArguments>>;
type _NestedThenRouteSupportsGet = Assert<
  IsAssignable<[], Parameters<typeof api.x.then.get>>
>;
type _NestedCatchRouteSupportsGet = Assert<
  IsAssignable<[], Parameters<typeof api.x.catch.get>>
>;
type _NestedFinallyRouteSupportsGet = Assert<
  IsAssignable<[], Parameters<typeof api.x.finally.get>>
>;
type _ToJSONRouteSupportsGet = Assert<IsAssignable<[], Parameters<typeof api.toJSON.get>>>;
type EmptyMutationTask = ReturnType<(typeof api)["empty-mutation"]["post"]>;
type _EmptyMutationRunAllowsNoRequest = Assert<
  IsAssignable<[], Parameters<EmptyMutationTask["run"]>>
>;
type _SaveMutationRunStillRequiresRequest = AssertFalse<
  IsAssignable<[], Parameters<SaveTask["run"]>>
>;

function assertValidationAdapterTypes(
  optionalOutput?: { readonly output?: typeof alternateSearchOutput },
): void {
  const prototypeDefault = withAeolia(client, { validation: { constructor: { get: {} } } });
  void prototypeDefault;
  // @ts-expect-error An authored constructor route still requires a real operation.
  withAeolia(client, { validation: { constructor: { missing: {} } } });
  // @ts-expect-error An operation selection must be an object, not a callable.
  withAeolia(client, { validation: { constructor: { get: () => {} } } });

  const defaultQuery = validatedApi["query-array"].get({ terms: ["cedar"] });
  const defaultJoined: string | undefined = defaultQuery.value()?.joined;
  void defaultJoined;
  // @ts-expect-error The default input schema accepts its raw terms object.
  validatedApi["query-array"].get("cedar");

  const replacementOutput = validatedApi["query-array"].get(
    { terms: ["cedar"] },
    { validation: { output: alternateSearchOutput } },
  );
  const replacementTokens: readonly string[] | undefined = replacementOutput.value()?.tokens;
  void replacementTokens;
  // @ts-expect-error Replacing output validation removes the default joined result shape.
  replacementOutput.value()?.joined;

  const optionalReplacement = validatedApi["query-array"].get(
    { terms: ["cedar"] },
    { validation: optionalOutput },
  );
  const possibleResult:
    | { readonly joined: string; readonly delivery: number }
    | { readonly tokens: readonly string[]; readonly delivery: number }
    | undefined = optionalReplacement.value();
  void possibleResult;
  // @ts-expect-error An optional replacement retains the possible default output.
  const onlyTokens: { readonly tokens: readonly string[] } | undefined = optionalReplacement.value();
  void onlyTokens;

  const replacementInput = validatedApi["query-array"].get("cedar, maple", {
    validation: { input: alternateSearchInput },
  });
  const replacementJoined: string | undefined = replacementInput.value()?.joined;
  void replacementJoined;
  // @ts-expect-error The replacement schema changes the raw caller domain to string.
  validatedApi["query-array"].get({ terms: ["cedar"] }, {
    validation: { input: alternateSearchInput },
  });

  const item = validatedApi.users({ id: "42" });
  const user = item.get({ query: { sort: "latest" }, headers: { "x-tenant": "acme" } });
  const display: string | undefined = user.value()?.display;
  void display;
  // @ts-expect-error A path-parameter route keeps its native required capture.
  validatedApi.users({});

  const omittedAlias = aliasFromCaptureApi.files.preview({ fileId: "notes" }).get();
  const capturedAlias = aliasFromStaticApi.files({ version: "v1" }).preview({ fileId: "notes" }).get();
  const omittedLabel: string | undefined = omittedAlias.value()?.label;
  const capturedLabel: string | undefined = capturedAlias.value()?.label;
  void omittedLabel;
  void capturedLabel;
  // @ts-expect-error An operation default applies through its other optional alias.
  omittedAlias.value()?.fileId;
  // @ts-expect-error The schema replaces the native output through either alias.
  capturedAlias.value()?.fileId;

  const nullable = validatedApi.nullable.get(undefined);
  const nullResult: null | undefined = nullable.value();
  void nullResult;
  // @ts-expect-error This schema's raw caller domain is undefined.
  validatedApi.nullable.get({});

  const save = validatedApi.save.post();
  const run = save.run({
    body: { name: "tea", optimistic: "type check" },
    query: { source: "button" },
    headers: { "x-save": "save" },
  });
  const exactRun: PromiseLike<{ readonly receipt: string }> = run;
  const latestValue: unknown = save.value();
  void exactRun;
  void latestValue;
  // @ts-expect-error A configurable mutation controller cannot type latest output to one profile.
  save.value()?.receipt;
  // @ts-expect-error This mutable latest-value accessor must not promise a schema-specific shape.
  const invalidLatestValue: { readonly receipt: string } | undefined = save.value();
  void invalidLatestValue;
  const overrideRun = save.run(
    {
      body: { name: "tea", optimistic: "type check" },
      query: { source: "button" },
      headers: { "x-save": "save" },
    },
    { validation: { output: failingSaveOutput } },
  );
  const exactOverrideRun: PromiseLike<{ readonly receipt: string }> = overrideRun;
  void exactOverrideRun;
}
void assertValidationAdapterTypes;

function assertNativeEffectHelperTypes(): void {
  const defineEffect = defineEdenEffect<App>();
  defineEffect(
    { method: "POST", path: "/save" },
    { method: "GET", path: "/files/:version?/preview/:fileId" },
    ({ body, query, headers }) => {
      const name: string = body.name;
      const source: string = query.source;
      const saveHeader: string = headers["x-save"];
      // @ts-expect-error The selector input is checked against the configured App body.
      body.missing;
      void source;
      void saveHeader;
      return { params: { fileId: name } };
    },
    "revalidate",
  );
  // @ts-expect-error Eden effect selectors must return synchronously.
  defineEffect({ method: "POST", path: "/save" }, { method: "GET", path: "/files/:version?/preview/:fileId" }, async ({ body }) => ({ params: { fileId: body.name } }), "revalidate");
  // @ts-expect-error The target params must match the configured GET route.
  defineEffect({ method: "POST", path: "/save" }, { method: "GET", path: "/files/:version?/preview/:fileId" }, ({ body }) => ({ params: { missing: body.name } }), "revalidate");
}
void assertNativeEffectHelperTypes;
`,
    );

    const shell = await readFile(join(importedApiFixtures, "app.tsx"), "utf8");

    await writeFile(
      shellFilename,
      shell +
        '\nexport { createEdenProbeApi } from "./src/client";\n' +
        'export { bindImported, defineComponent } from "hesperia/runtime";\n',
    );

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      await readFile(join(importedApiFixtures, "src/routes/+page.tsx"), "utf8"),
    );

    await writeFile(
      join(root, "hesperia.config.ts"),
      await readFile(join(importedApiFixtures, "hesperia.config.ts"), "utf8"),
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    delete globalBridge.__hesperiaR16ServerImports;

    delete globalBridge.__hesperiaR16AllowServerImport;

    const build = await buildInProjectProcess(root, false);

    expect(globalBridge.__hesperiaR16ServerImports).toBeUndefined();

    const buildMetadata = JSON.parse(await build.files.get("/hesperia-build.json")!.text()) as {
      readonly routeTable: string;
    };

    const emittedRoot = join(root, ".r16-emitted-browser");

    const scripts = await Promise.all(
      [...build.files]
        .filter(([filename]) => filename.endsWith(".js"))
        .map(async ([filename, blob]) => [filename, await blob.text()] as const),
    );

    const sourceMaps = await Promise.all(
      [...build.files]
        .filter(([filename]) => filename.endsWith(".js.map"))
        .map(([, blob]) => blob.text()),
    );

    const publicOutput = [...scripts.map(([, source]) => source), ...sourceMaps].join("\n");

    expect(publicOutput).not.toContain("R16_EDELIA_PRIVATE_SERVER_VALUE");

    expect(publicOutput).not.toContain("R16_EDELIA_PRIVATE_HANDLER_NAME");

    expect(publicOutput).not.toContain("R16_SERVER_SOURCE_MUST_NOT_EXECUTE_DURING_ANALYSIS");

    const shellArtifact = scripts.find(([, source]) => source.includes("R16_COMPILED_HTTP_SHELL"));

    expect(shellArtifact).toBeDefined();

    for (const [filename, blob] of build.files) {
      const destination = join(emittedRoot, filename.replace(/^\/+/, ""));

      await mkdir(dirname(destination), { recursive: true });

      await writeFile(destination, new Uint8Array(await blob.arrayBuffer()));
    }

    globalBridge.__hesperiaR16AllowServerImport = true;

    const importedServer = await import(pathToFileURL(serverFilename).href);

    serverModule = importedServer as typeof serverModule;

    expect(Reflect.get(globalThis, "__hesperiaR16ServerImports")).toBe(1);

    await serverModule!.app.listen(0);

    listenerStarted = true;

    const baseUrl = serverModule!.app.server?.url.href;

    if (baseUrl === undefined) throw new Error("Elysia did not publish its listener URL.");

    globalBridge.__hesperiaR16ServerUrl = baseUrl;

    const requests: {
      readonly path: string;
      readonly url: string;
      readonly signal: AbortSignal | null | undefined;
    }[] = [];

    const responses: { readonly path: string; readonly status: number }[] = [];

    const responseWaiters = new Map<
      string,
      ((response: { readonly path: string; readonly status: number }) => void)[]
    >();

    const waitForResponse = (
      path: string,
    ): Promise<{ readonly path: string; readonly status: number }> => {
      const existing = responses.find((response) => response.path === path);

      if (existing) return Promise.resolve(existing);

      return new Promise((resolveResponse) => {
        const waiters = responseWaiters.get(path) ?? [];

        waiters.push(resolveResponse);

        responseWaiters.set(path, waiters);
      });
    };

    globalBridge.__hesperiaR16ObserveRequest = (path, options) => {
      const url = new URL(path, baseUrl);

      requests.push({
        path: url.pathname,
        url: url.href,
        signal: options.signal,
      });
    };

    globalBridge.__hesperiaR16ObserveResponse = (response) => {
      const observed = { path: new URL(response.url, baseUrl).pathname, status: response.status };

      responses.push(observed);

      for (const resolveResponse of responseWaiters.get(observed.path) ?? [])
        resolveResponse(observed);

      responseWaiters.delete(observed.path);
    };

    browserWindow = new Window({ url: baseUrl });

    // Happy DOM inserts the new document root before removing the old one.
    const document = browserWindow.document;
    const replaceChild = document.replaceChild.bind(document);

    document.replaceChild = (newChild, oldChild) => {
      if (oldChild !== document.documentElement || newChild.nodeType !== 1 || newChild === oldChild)
        return replaceChild(newChild, oldChild);

      const next = oldChild.nextSibling;

      document.removeChild(oldChild);

      try {
        document.insertBefore(newChild, next);
      } catch (error) {
        document.insertBefore(oldChild, next);
        throw error;
      }

      return oldChild;
    };

    installHistoryCloneAdapter(
      browserWindow as unknown as Parameters<typeof installHistoryCloneAdapter>[0],
    );

    Reflect.set(globalThis, "window", browserWindow);

    const shellPath = join(emittedRoot, shellArtifact![0].replace(/^\/+/, ""));

    const emittedShell = (await import(pathToFileURL(shellPath).href)) as {
      readonly default: Component<{ children: Rendered }>;
      readonly Probe: Component<Record<string, never>>;
      readonly ValidationProbe: Component<Record<string, never>>;
      readonly ValidationAwaitCase: Component<Record<string, never>>;
      readonly bootstrapApplication: typeof import("hesperia/runtime").bootstrapApplication;
    } & EmittedEdenProbe;

    expect(typeof emittedShell.mount).toBe("function");

    expect(typeof emittedShell.bootstrapApplication).toBe("function");

    const routeTablePath = join(emittedRoot, buildMetadata.routeTable.replace(/^\/+/, ""));

    const routeTableModule = (await import(pathToFileURL(routeTablePath).href)) as {
      readonly default: RouteTable;
    };

    const initialResponseWaits = [
      "/users/42",
      "/query-array",
      "/global-head",
      "/nullable",
      "/failure",
      "/subscription-status",
      "/foo/early/bar",
      "/foo/bar/late",
      "/items/first-A/parents/same",
      "/items/first-B/parents/same",
      "/files/preview/notes",
      "/files/v1/preview/notes",
      "/x/then",
      "/x/catch",
      "/x/finally",
      "/toJSON",
    ].map(waitForResponse);

    globalBridge.__hesperiaR16QueryKeys = [];

    globalBridge.__hesperiaR16ArrayQueryKeys = [];

    globalBridge.__hesperiaR16ArrayRevalidateRun = undefined;

    globalBridge.__hesperiaR16PathKeys = [];

    globalBridge.__hesperiaR16InitialReady = [];

    globalBridge.__hesperiaR16FailureReady = [];

    const validationHarness: NativeValidationHarness = {
      counts: {
        searchInput: 0,
        heldSearchInput: 0,
        alternateSearchInput: 0,
        searchOutput: 0,
        alternateSearchOutput: 0,
        heldSearchOutput: 0,
        userInput: 0,
        userOutput: 0,
        nullableInput: 0,
        prototypeOutput: 0,
        saveInput: 0,
        saveOutput: 0,
      },
      inputs: { search: [], nullable: [], save: [] },
      gates: {},
      initialReady: [],
      aliasReady: [],
      failNextSearchOutput: false,
      queryViews: [],
      saveRunSettled: false,
    };

    globalBridge.__hesperiaR16Validation = validationHarness;

    mounted = await emittedShell.bootstrapApplication(
      browserWindow as unknown as Parameters<
        typeof import("hesperia/runtime").bootstrapApplication
      >[0],
      {
        configuration: () => ({}),
        shell: () => emittedShell.default,
        routes: () => routeTableModule.default,
      },
    );

    expect(browserWindow.document.querySelector("#home-route")?.textContent).toBe("Home route");

    const secondTarget = browserWindow.document.createElement("section");

    browserWindow.document.body.append(secondTarget);

    secondMounted = emittedShell.mount(secondTarget as unknown as Element, emittedShell.Probe, {});

    const secondValidationTarget = browserWindow.document.createElement("section");

    browserWindow.document.body.append(secondValidationTarget);

    secondValidationMounted = emittedShell.mount(
      secondValidationTarget as unknown as Element,
      emittedShell.ValidationProbe,
      {},
    );

    await Promise.all(initialResponseWaits);

    await Promise.all(globalBridge.__hesperiaR16InitialReady ?? []);

    const failureReadyPromises = globalBridge.__hesperiaR16FailureReady ?? [];

    const failureReadiness = await Promise.all(failureReadyPromises);

    await Promise.all([
      mounted.settled(),
      secondMounted.settled(),
      secondValidationMounted.settled(),
    ]);

    expect(browserWindow.document.querySelector("#user")?.textContent).toBe(
      "42|latest|R16_HEADER_SECRET_ALPHA",
    );

    expect(secondTarget.querySelector("#user")?.textContent).toBe(
      "42|latest|R16_HEADER_SECRET_ALPHA",
    );

    const initialArrayOutput = browserWindow.document.querySelector("#query-array")!.textContent!;

    const initialDistinctArrayOutput =
      browserWindow.document.querySelector("#query-array-distinct")!.textContent!;

    expect(initialArrayOutput).toMatch(/^cedar\|maple\|[12]$/u);

    expect(initialDistinctArrayOutput).toMatch(/^cedar\|elm\|[12]$/u);

    expect(secondTarget.querySelector("#query-array")?.textContent).toBe(initialArrayOutput);

    expect(secondTarget.querySelector("#query-array-distinct")?.textContent).toBe(
      initialDistinctArrayOutput,
    );

    const initialArrayDelivery = Number(
      initialArrayOutput.slice(initialArrayOutput.lastIndexOf("|") + 1),
    );

    const initialDistinctDelivery = Number(
      initialDistinctArrayOutput.slice(initialDistinctArrayOutput.lastIndexOf("|") + 1),
    );

    expect([initialArrayDelivery, initialDistinctDelivery].sort()).toStrictEqual([1, 2]);

    expect(browserWindow.document.querySelector("#user-other")?.textContent).toBe(
      "42|latest|R16_HEADER_SECRET_BETA",
    );

    expect(secondTarget.querySelector("#user-other")?.textContent).toBe(
      "42|latest|R16_HEADER_SECRET_BETA",
    );

    expect(browserWindow.document.querySelector("#global-head")?.textContent).toBe(
      "R16_GLOBAL_HEAD_VALUE",
    );

    expect(secondTarget.querySelector("#global-head")?.textContent).toBe("R16_GLOBAL_HEAD_VALUE");

    expect(browserWindow.document.querySelector("#nullable")?.textContent).toBe("json-null");

    expect(browserWindow.document.querySelector("#failure")?.textContent).toBe("failed");

    expect(failureReadiness).toHaveLength(2);

    for (const outcome of failureReadiness) {
      expect(outcome.state).toBe("rejected");

      if (outcome.state !== "rejected")
        throw new Error("HTTP 422 query readiness unexpectedly resolved.");

      expect(outcome.error).toBeInstanceOf(Error);

      if (outcome.error === null || typeof outcome.error !== "object")
        throw new Error("Eden HTTP error readiness did not reject with an error object.");

      expect(Reflect.get(outcome.error, "status")).toBe(422);

      expect(Reflect.get(outcome.error, "value")).toStrictEqual({
        message: "expected HTTP failure",
      });
    }

    expect(browserWindow.document.querySelector("#subscription-status")?.textContent).toBe(
      "/subscription-status",
    );

    expect(browserWindow.document.querySelector("#capture-first")?.textContent).toBe(
      "capture-first|early",
    );

    expect(browserWindow.document.querySelector("#capture-last")?.textContent).toBe(
      "capture-last|late",
    );

    expect(browserWindow.document.querySelector("#repeated-first")?.textContent).toBe(
      "/items/first-A/parents/same",
    );

    expect(secondTarget.querySelector("#repeated-first")?.textContent).toBe(
      "/items/first-A/parents/same",
    );

    expect(browserWindow.document.querySelector("#repeated-second")?.textContent).toBe(
      "/items/first-B/parents/same",
    );

    expect(secondTarget.querySelector("#repeated-second")?.textContent).toBe(
      "/items/first-B/parents/same",
    );

    expect(browserWindow.document.querySelector("#optional-omitted")?.textContent).toBe(
      "/files/preview/notes",
    );

    expect(secondTarget.querySelector("#optional-omitted")?.textContent).toBe(
      "/files/preview/notes",
    );

    expect(browserWindow.document.querySelector("#optional-omitted-title")?.textContent).toBe(
      "before",
    );

    expect(secondTarget.querySelector("#optional-omitted-title")?.textContent).toBe("before");

    expect(browserWindow.document.querySelector("#optional-present")?.textContent).toBe(
      "/files/v1/preview/notes",
    );

    expect(secondTarget.querySelector("#optional-present")?.textContent).toBe(
      "/files/v1/preview/notes",
    );

    expect(browserWindow.document.querySelector("#optional-present-title")?.textContent).toBe(
      "before",
    );

    expect(secondTarget.querySelector("#optional-present-title")?.textContent).toBe("before");

    for (const [selector, path, requestName] of [
      ["#path-then", "/x/then", "path-then"],
      ["#path-catch", "/x/catch", "path-catch"],
      ["#path-finally", "/x/finally", "path-finally"],
      ["#path-toJSON", "/toJSON", "path-toJSON"],
    ] as const) {
      expect(browserWindow.document.querySelector(selector)?.textContent).toBe(path);

      expect(secondTarget.querySelector(selector)?.textContent).toBe(path);

      expect(serverModule!.requests).toContainEqual({ name: requestName, data: { path } });
    }

    expect(serverModule!.requests).toContainEqual({
      name: "global-head",
      data: { head: "R16_GLOBAL_HEAD_VALUE" },
    });

    const usersRequests = serverModule!.requests.filter(({ name }) => name === "users");

    expect(usersRequests).toHaveLength(2);

    expect(usersRequests.map(({ data }) => data)).toContainEqual({
      id: "42",
      sort: "latest",
      tenant: "R16_HEADER_SECRET_ALPHA",
    });

    expect(usersRequests.map(({ data }) => data)).toContainEqual({
      id: "42",
      sort: "latest",
      tenant: "R16_HEADER_SECRET_BETA",
    });

    const arrayRequests = serverModule!.requests.filter(({ name }) => name === "query-array");

    expect(arrayRequests).toHaveLength(2);

    expect(arrayRequests.map(({ data }) => data)).toContainEqual({
      values: ["cedar", "maple"],
      delivery: initialArrayDelivery,
    });

    expect(arrayRequests.map(({ data }) => data)).toContainEqual({
      values: ["cedar", "elm"],
      delivery: initialDistinctDelivery,
    });

    const arrayRequestUrls = requests.filter(({ path }) => path === "/query-array");

    expect(arrayRequestUrls).toHaveLength(2);

    const arrayUrlValues = arrayRequestUrls.map(({ url }) =>
      new URL(url).searchParams.getAll("values"),
    );

    expect(arrayUrlValues).toContainEqual(["cedar", "maple"]);

    expect(arrayUrlValues).toContainEqual(["cedar", "elm"]);

    const queryKeys = globalBridge.__hesperiaR16QueryKeys ?? [];

    expect(queryKeys).toHaveLength(4);

    expect(queryKeys[0]).toBe(queryKeys[2]);

    expect(queryKeys[1]).toBe(queryKeys[3]);

    expect(queryKeys[0]).not.toBe(queryKeys[1]);

    for (const queryKey of queryKeys) {
      expect(typeof queryKey).toBe("string");

      expect(queryKey).not.toContain("R16_HEADER_SECRET_ALPHA");

      expect(queryKey).not.toContain("R16_HEADER_SECRET_BETA");
    }

    const arrayQueryKeys = globalBridge.__hesperiaR16ArrayQueryKeys ?? [];

    expect(arrayQueryKeys).toHaveLength(4);

    expect(arrayQueryKeys[0]).toBe(arrayQueryKeys[2]);

    expect(arrayQueryKeys[1]).toBe(arrayQueryKeys[3]);

    expect(arrayQueryKeys[0]).not.toBe(arrayQueryKeys[1]);

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("#query-array-revalidate")!
      .click();

    const arrayRevalidateRun = globalBridge.__hesperiaR16ArrayRevalidateRun;

    expect(arrayRevalidateRun).toBeDefined();

    if (arrayRevalidateRun === undefined)
      throw new Error("The array query revalidation did not publish its completion promise.");

    await arrayRevalidateRun;

    await Promise.all([
      mounted.settled(),
      secondMounted.settled(),
      secondValidationMounted.settled(),
    ]);

    const revalidatedArrayRequests = serverModule!.requests.filter(
      ({ name }) => name === "query-array",
    );

    expect(revalidatedArrayRequests).toHaveLength(3);

    expect(revalidatedArrayRequests[2]?.data).toStrictEqual({
      values: ["cedar", "maple"],
      delivery: 3,
    });

    const revalidatedArrayRequestUrls = requests.filter(({ path }) => path === "/query-array");

    expect(revalidatedArrayRequestUrls).toHaveLength(3);

    expect(
      new URL(revalidatedArrayRequestUrls[2]!.url).searchParams.getAll("values"),
    ).toStrictEqual(["cedar", "maple"]);

    expect(browserWindow.document.querySelector("#query-array")?.textContent).toBe("cedar|maple|3");

    expect(secondTarget.querySelector("#query-array")?.textContent).toBe("cedar|maple|3");

    expect(browserWindow.document.querySelector("#query-array-distinct")?.textContent).toBe(
      initialDistinctArrayOutput,
    );

    expect(secondTarget.querySelector("#query-array-distinct")?.textContent).toBe(
      initialDistinctArrayOutput,
    );

    expect(serverModule!.requests.find(({ name }) => name === "nullable")?.data).toBeNull();

    expect(serverModule!.requests.find(({ name }) => name === "capture-first")?.data).toStrictEqual(
      {
        id: "early",
      },
    );

    expect(serverModule!.requests.find(({ name }) => name === "capture-last")?.data).toStrictEqual({
      id: "late",
    });

    const repeatedRequests = serverModule!.requests.filter(({ name }) => name === "repeated");

    expect(repeatedRequests).toHaveLength(2);

    expect(repeatedRequests.map(({ data }) => data)).toContainEqual({
      id: "first-A",
      path: "/items/first-A/parents/same",
    });

    expect(repeatedRequests.map(({ data }) => data)).toContainEqual({
      id: "first-B",
      path: "/items/first-B/parents/same",
    });

    const optionalRequests = serverModule!.requests.filter(({ name }) => name === "optional");

    expect(optionalRequests).toHaveLength(2);

    expect(optionalRequests.map(({ data }) => data)).toContainEqual({
      version: "omitted",
      fileId: "notes",
      title: "before",
      path: "/files/preview/notes",
    });

    expect(optionalRequests.map(({ data }) => data)).toContainEqual({
      version: "v1",
      fileId: "notes",
      title: "before",
      path: "/files/v1/preview/notes",
    });

    const pathKeys = globalBridge.__hesperiaR16PathKeys ?? [];

    expect(pathKeys).toHaveLength(2);

    expect(pathKeys[0]!.repeatedFirst).toBe(pathKeys[1]!.repeatedFirst);

    expect(pathKeys[0]!.repeatedSecond).toBe(pathKeys[1]!.repeatedSecond);

    expect(pathKeys[0]!.optionalOmitted).toBe(pathKeys[1]!.optionalOmitted);

    expect(pathKeys[0]!.optionalPresent).toBe(pathKeys[1]!.optionalPresent);

    expect(pathKeys[0]!.repeatedFirst).not.toBe(pathKeys[0]!.repeatedSecond);

    expect(pathKeys[0]!.optionalOmitted).not.toBe(pathKeys[0]!.optionalPresent);

    for (const key of [
      pathKeys[0]!.repeatedFirst,
      pathKeys[0]!.repeatedSecond,
      pathKeys[0]!.optionalOmitted,
      pathKeys[0]!.optionalPresent,
    ]) {
      expect(key).not.toContain("first-A");

      expect(key).not.toContain("first-B");

      expect(key).not.toContain("notes");

      expect(key).not.toContain("v1");
    }

    const validationStartButtons = [
      ...browserWindow.document.querySelectorAll<HappyDOMHTMLButtonElement>(
        "[data-validation-start]",
      ),
    ];

    expect(validationStartButtons).toHaveLength(2);

    for (const button of validationStartButtons) button.click();

    await Promise.all(validationHarness.initialReady.splice(0));

    await Promise.all([
      mounted.settled(),
      secondMounted.settled(),
      secondValidationMounted.settled(),
    ]);

    expect(browserWindow.document.querySelector("#validated-array")?.textContent).toMatch(
      /^cedar\|maple\|\d+$/u,
    );

    expect(browserWindow.document.querySelector("#validated-same-pair")?.textContent).toBe(
      browserWindow.document.querySelector("#validated-array")?.textContent,
    );

    expect(
      browserWindow.document.querySelector("#validated-alternate-output")?.textContent,
    ).toMatch(/^CEDAR\|MAPLE\|\d+$/u);

    expect(browserWindow.document.querySelector("#validated-alternate-input")?.textContent).toMatch(
      /^cedar\|maple\|\d+$/u,
    );

    expect(browserWindow.document.querySelector("#validated-user")?.textContent).toBe(
      "42|latest|R16_VALIDATED_TENANT",
    );

    expect(browserWindow.document.querySelector("#validated-nullable")?.textContent).toBe("null");

    expect(validationHarness.inputs.nullable).toContain(undefined);

    expect(validationHarness.counts.alternateSearchInput).toBeGreaterThan(0);

    expect(validationHarness.counts.alternateSearchOutput).toBeGreaterThan(0);

    expect(validationHarness.counts.userInput).toBeGreaterThan(0);

    expect(validationHarness.counts.userOutput).toBeGreaterThan(0);

    expect(validationHarness.inputs.search).toContainEqual({
      terms: [" cedar ", "maple"],
    });

    const validationViews = validationHarness.queryViews as {
      readonly key: unknown;
      value(): unknown;
      error(): unknown;
      revalidate(): PromiseLike<void>;
    }[];

    expect(validationViews).toHaveLength(12);

    expect(validationViews[0]!.key).toBe(validationViews[1]!.key);

    expect(validationViews[0]!.key).toBe(validationViews[6]!.key);

    expect(validationViews[2]!.key).not.toBe(validationViews[0]!.key);

    expect(validationViews[3]!.key).not.toBe(validationViews[0]!.key);

    const validatedArrayRequests = serverModule!.requests.filter(
      ({ name }) => name === "query-array",
    );

    expect(validatedArrayRequests).toHaveLength(6);

    expect(validatedArrayRequests.slice(3).map(({ data }) => data)).toContainEqual(
      expect.objectContaining({ values: ["cedar", "maple"] }),
    );

    expect(requests.filter(({ path }) => path === "/query-array")).toHaveLength(6);

    const validatedUserRequests = serverModule!.requests.filter(({ name }) => name === "users");

    expect(validatedUserRequests).toHaveLength(3);

    expect(validatedUserRequests.map(({ data }) => data)).toContainEqual({
      id: "42",
      sort: "latest",
      tenant: "R16_VALIDATED_TENANT",
    });

    expect(serverModule!.requests.filter(({ name }) => name === "nullable")).toHaveLength(2);

    const awaitedInputGate = makeValidationGate();
    const awaitedTarget = browserWindow.document.createElement("section");
    let activateAwaited!: () => void;
    let rejectAwaited!: (reason: unknown) => void;
    let awaitedBarrierSettled = false;
    const awaitedActivation = new Promise<void>((resolve, reject) => {
      activateAwaited = () => {
        awaitedBarrierSettled = true;
        resolve();
      };
      rejectAwaited = reject;
    });

    void awaitedActivation.catch(() => undefined);

    const beforeAwaitedRequests = serverModule!.requests.filter(
      ({ name }) => name === "query-array",
    ).length;

    validationHarness.gates.heldSearchInput = awaitedInputGate;
    validationHarness.awaitedActivated = activateAwaited;
    browserWindow.document.body.append(awaitedTarget);

    awaitedValidationMounted = emittedShell.mount(
      awaitedTarget as unknown as Element,
      emittedShell.ValidationAwaitCase,
      {},
      {
        onError(error) {
          if (awaitedBarrierSettled) throw error;

          awaitedBarrierSettled = true;
          rejectAwaited(error);
        },
      },
    );

    const firstAwaitedEvent = await Promise.race([
      awaitedInputGate.started.then(() => "input-started" as const),
      awaitedActivation.then(() => "activated" as const),
    ]);

    expect(firstAwaitedEvent).toBe("input-started");

    expect(awaitedTarget.querySelector("#validated-awaiting")?.textContent).toBe("validating");
    expect(awaitedTarget.querySelector("#validated-awaited")).toBeNull();

    const awaitedView = validationHarness.awaitedView as {
      readonly graph: unknown;
      readonly key: unknown;
      readonly source: unknown;
      status(): string;
      value(): unknown;
      set(value: unknown): void;
      update(next: (value: unknown) => unknown): void;
      revalidate(): Promise<void>;
    };

    expect(awaitedView.graph).toBeDefined();
    expect(awaitedView.key).toBeUndefined();
    expect(awaitedView.source).toBeUndefined();
    expect(awaitedView.status()).toBe("validating");
    expect(awaitedView.value()).toBeUndefined();
    expect(typeof awaitedView.set).toBe("function");
    expect(typeof awaitedView.update).toBe("function");
    expect(typeof awaitedView.revalidate).toBe("function");
    expect(() => awaitedView.set({ joined: "local", delivery: 0 })).toThrow(TypeError);
    expect(() => awaitedView.update(() => ({ joined: "local", delivery: 0 }))).toThrow(TypeError);
    expect(() => awaitedView.revalidate()).toThrow(TypeError);
    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeAwaitedRequests,
    );

    awaitedInputGate.release();

    await awaitedActivation;
    await awaitedValidationMounted.settled();

    expect(awaitedTarget.querySelector("#validated-awaited")?.textContent).toBe("ash");
    expect(awaitedTarget.querySelector("#validated-awaiting")).toBeNull();
    expect(awaitedView.key).toBeDefined();
    expect(awaitedView.source).toBeDefined();
    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeAwaitedRequests + 1,
    );

    const lateInputGate = makeValidationGate();
    const lateInputController = new AbortController();
    const lateInputReason = new Error("cancel validated query before acquisition");

    validationHarness.gates.heldSearchInput = lateInputGate;
    validationHarness.lateInputSignal = lateInputController.signal;

    const beforeLateInputRequests = serverModule!.requests.filter(
      ({ name }) => name === "query-array",
    ).length;

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-late-input]")!
      .click();

    await lateInputGate.started;

    const lateInputOptions = validationHarness.lateInputOptions;

    if (lateInputOptions === undefined)
      throw new Error("The configured query did not retain its authored options.");

    expect(Object.hasOwn(lateInputOptions, "abortSignal")).toBe(false);
    expect(Object.hasOwn(lateInputOptions, "validation")).toBe(true);
    expect(Object.isFrozen(lateInputOptions)).toBe(true);
    expect(lateInputOptions.signalReads).toBeGreaterThan(0);
    expect(lateInputOptions.abortSignal).toBe(lateInputController.signal);
    expect(lateInputOptions.validation).toBeDefined();

    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeLateInputRequests,
    );

    lateInputController.abort(lateInputReason);
    lateInputGate.release();

    const lateInputRun = validationHarness.lateInputResult;

    if (lateInputRun === undefined)
      throw new Error("The caller-cancelled validation query did not retain readiness.");

    const lateInputOutcome = await lateInputRun;

    expect(lateInputOutcome?.state).toBe("rejected");

    if (lateInputOutcome.state !== "rejected")
      throw new Error("The caller-cancelled input validation unexpectedly succeeded.");

    expect(lateInputOutcome.error).toBe(lateInputReason);

    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeLateInputRequests,
    );

    const proxyInputGate = makeValidationGate();
    const proxyBacking = new AbortController();
    const proxyExposed = new AbortController();
    const proxyReason = new Error("proxy-exposed caller signal");

    validationHarness.gates.heldSearchInput = proxyInputGate;
    validationHarness.proxyBackingSignal = proxyBacking.signal;
    validationHarness.proxyInputSignal = proxyExposed.signal;
    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-proxy-input]")!
      .click();
    await proxyInputGate.started;
    proxyExposed.abort(proxyReason);
    proxyInputGate.release();

    const proxyInputResult = validationHarness.proxyInputResult;

    if (!proxyInputResult) throw new Error("The proxy validation query did not retain readiness.");

    const proxyInputOutcome = await proxyInputResult;

    expect(proxyInputOutcome.state).toBe("rejected");

    if (proxyInputOutcome.state !== "rejected")
      throw new Error("The proxy-exposed caller signal did not cancel validation.");

    expect(proxyInputOutcome.error).toBe(proxyReason);
    expect(proxyBacking.signal.aborted).toBe(false);
    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeLateInputRequests,
    );

    const heldOutputGate = makeValidationGate();

    validationHarness.gates.heldSearchOutput = heldOutputGate;

    const heldOutputRequests = beforeLateInputRequests + 1;

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-held-output]")!
      .click();

    await serverModule!.waitForRequestCount("query-array", heldOutputRequests);

    await heldOutputGate.started;

    const heldOutputView = validationViews[validationViews.length - 1]!;

    expect(heldOutputView.value()).toBeUndefined();

    heldOutputGate.release();

    const heldOutputRun = validationHarness.heldOutputRun;

    if (heldOutputRun === undefined)
      throw new Error("The held output validation query did not retain readiness.");

    await heldOutputRun;

    await Promise.all([mounted.settled(), secondValidationMounted.settled()]);

    expect(browserWindow.document.querySelector("#validated-held-output")?.textContent).toMatch(
      /^alder\|\d+$/u,
    );

    const committedBeforeFailedRefresh = validationViews[0]!.value();

    validationHarness.failNextSearchOutput = true;

    const failedRefreshRequestCount = heldOutputRequests + 1;

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-revalidate]")!
      .click();

    await serverModule!.waitForRequestCount("query-array", failedRefreshRequestCount);

    const searchRevalidateRun = validationHarness.searchRevalidateRun;

    if (searchRevalidateRun === undefined)
      throw new Error("The failed refresh did not retain its completion.");

    await searchRevalidateRun;

    await Promise.all([mounted.settled(), secondValidationMounted.settled()]);

    expect(validationViews[0]!.value()).toStrictEqual(committedBeforeFailedRefresh);

    expect(validationViews[0]!.error()).toBeInstanceOf(Error);

    expect(serverModule!.requests.filter(({ name }) => name === "preview-refresh")).toHaveLength(0);

    const previewRefreshResponse = waitForResponse("/preview-refresh");

    const previewRefreshRequest = serverModule!.waitForRequest("preview-refresh");

    browserWindow.document.querySelector<HappyDOMHTMLButtonElement>("#preview-refresh")!.click();

    const [previewRefreshObserved, previewRefreshRecord] = await Promise.all([
      previewRefreshResponse,
      previewRefreshRequest,
    ]);

    expect(previewRefreshObserved.status).toBe(200);

    expect(previewRefreshRecord.data).toStrictEqual({ fileId: "notes", title: "after" });

    await globalBridge.__hesperiaR16PreviewRefreshRun;

    await Promise.all([mounted.settled(), secondMounted.settled()]);

    const refreshedOptionalRecords = serverModule!.requests.filter(
      ({ name }) => name === "optional",
    );

    expect(refreshedOptionalRecords).toHaveLength(3);

    expect(refreshedOptionalRecords[2]?.data).toStrictEqual({
      version: "omitted",
      fileId: "notes",
      title: "after",
      path: "/files/preview/notes",
    });

    expect(requests.filter(({ path }) => path === "/files/preview/notes")).toHaveLength(2);

    expect(requests.filter(({ path }) => path === "/files/v1/preview/notes")).toHaveLength(1);

    expect(browserWindow.document.querySelector("#optional-omitted-title")?.textContent).toBe(
      "after",
    );

    expect(secondTarget.querySelector("#optional-omitted-title")?.textContent).toBe("after");

    expect(browserWindow.document.querySelector("#optional-present-title")?.textContent).toBe(
      "before",
    );

    expect(secondTarget.querySelector("#optional-present-title")?.textContent).toBe("before");

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-aliases]")!
      .click();

    await Promise.all(validationHarness.aliasReady.splice(0));
    await mounted.settled();

    expect(browserWindow.document.querySelector("#validated-aliases")?.textContent).toBe(
      [
        "omitted|notes|after|/files/preview/notes",
        "v1|notes|after|/files/v1/preview/notes",
        "omitted|notes|after|/files/preview/notes",
        "v1|notes|after|/files/v1/preview/notes",
      ].join(";"),
    );

    expect(serverModule!.requests.filter(({ name }) => name === "optional")).toHaveLength(7);

    expect(browserWindow.document.querySelector("#validated-prototype-route")?.textContent).toBe(
      "validated:hasOwnProperty",
    );
    expect(serverModule!.requests.filter(({ name }) => name === "prototype-has-own")).toHaveLength(
      1,
    );
    expect(validationHarness.counts.prototypeOutput).toBe(1);

    const saveResponse = waitForResponse("/save");

    const saveRequest = serverModule!.waitForRequest("save");

    const saveAbortController = new AbortController();

    globalBridge.__hesperiaR16SaveSignal = saveAbortController.signal;

    browserWindow.document.querySelector<HappyDOMHTMLButtonElement>("#save")!.click();

    const [saveObserved] = await Promise.all([saveResponse, saveRequest]);

    expect(saveObserved.status).toBe(200);

    await globalBridge.__hesperiaR16SaveRun;

    await mounted.settled();

    expect(serverModule!.requests.find(({ name }) => name === "save")?.data).toStrictEqual({
      body: { name: "tea", optimistic: "authored body" },
      query: { source: "button" },
      saveHeader: "save-fixed",
    });

    expect(browserWindow.document.querySelector("#saved")?.textContent).toBe("tea");

    expect(saveAbortController.signal.aborted).toBe(false);

    const saveInputGate = makeValidationGate();
    const saveOutputGate = makeValidationGate();
    const validatedSaveController = new AbortController();

    validationHarness.gates.saveInput = saveInputGate;
    validationHarness.gates.saveOutput = saveOutputGate;
    validationHarness.saveSignal = validatedSaveController.signal;

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-save]")!
      .click();

    const exactSaveRun = validationHarness.saveRun;

    expect(exactSaveRun).toBeDefined();

    if (exactSaveRun === undefined)
      throw new Error("The compiled mutation did not retain its actual TaskRun.");

    await Promise.race([
      saveInputGate.started,
      Promise.resolve(exactSaveRun).then(() => {
        throw new Error("The validated mutation settled before its input validation gate started.");
      }),
    ]);

    const validatedSaveOptions = validationHarness.saveOptions;

    if (validatedSaveOptions === undefined)
      throw new Error("The configured mutation did not retain its authored options.");

    expect(Object.hasOwn(validatedSaveOptions, "abortSignal")).toBe(false);
    expect(Object.hasOwn(validatedSaveOptions, "validation")).toBe(true);
    expect(Object.isFrozen(validatedSaveOptions)).toBe(true);
    expect(validatedSaveOptions.signalReads).toBeGreaterThan(0);
    expect(validatedSaveOptions.abortSignal).toBe(validatedSaveController.signal);
    expect(validatedSaveOptions.validation).toBeDefined();

    expect(serverModule!.requests.filter(({ name }) => name === "save")).toHaveLength(1);

    expect(validationHarness.saveRunSettled).toBe(false);

    saveInputGate.release();

    await serverModule!.waitForRequestCount("save", 2);

    await saveOutputGate.started;

    expect(serverModule!.requests.filter(({ name }) => name === "save")[1]?.data).toStrictEqual({
      body: { name: "validated tea", optimistic: "validated body" },
      query: { source: "button" },
      saveHeader: "save-validated",
    });

    expect(browserWindow.document.querySelector("#validated-receipt")?.textContent).toBe("pending");

    expect(validationHarness.saveRunSettled).toBe(false);

    saveOutputGate.release();

    const exactSaveResult = await exactSaveRun;

    const savePublication = validationHarness.saveRunPublished;

    expect(savePublication).toBeDefined();

    if (savePublication === undefined)
      throw new Error("The configured TaskRun did not publish its authored state result.");

    await savePublication;

    await mounted.settled();

    expect(exactSaveResult).toStrictEqual({
      receipt: "validated tea|button|save-validated",
    });

    expect(browserWindow.document.querySelector("#validated-receipt")?.textContent).toBe(
      "validated tea|button|save-validated",
    );

    expect(validationHarness.publishedReceipt).toBe("validated tea|button|save-validated");

    expect(validationHarness.saveRunSettled).toBe(true);
    expect(validatedSaveController.signal.aborted).toBe(false);

    expect(validationHarness.inputs.save).toContainEqual({
      body: { name: " validated tea ", optimistic: "validated body" },
      query: { source: "button" },
      headers: { "x-save": "save-validated" },
    });

    const committedReceipt =
      browserWindow.document.querySelector("#validated-receipt")?.textContent;

    browserWindow.document
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-save-failure]")!
      .click();

    await serverModule!.waitForRequestCount("save", 3);

    const failedSaveRun = validationHarness.saveFailureRun;

    if (failedSaveRun === undefined)
      throw new Error("The failed mutation did not retain its TaskRun outcome.");

    const failedSaveOutcome = await failedSaveRun;

    await mounted.settled();

    expect(failedSaveOutcome?.state).toBe("rejected");

    if (failedSaveOutcome?.state !== "rejected")
      throw new Error("A rejected native save result unexpectedly fulfilled its TaskRun.");

    expect(failedSaveOutcome.error).toBeInstanceOf(Error);

    expect(validationHarness.saveFailureStatus).toBe("failure");

    expect(browserWindow.document.querySelector("#validated-failure-status")?.textContent).toBe(
      "failure",
    );

    expect(browserWindow.document.querySelector("#validated-receipt")?.textContent).toBe(
      committedReceipt,
    );

    expect(serverModule!.requests.filter(({ name }) => name === "save")[2]?.data).toStrictEqual({
      body: { name: "rejected tea", optimistic: "failure body" },
      query: { source: "failure" },
      saveHeader: "save-failure",
    });

    const searchResponse = waitForResponse("/custom");

    const searchRequest = serverModule!.waitForRequest("m-search");

    browserWindow.document.querySelector<HappyDOMHTMLButtonElement>("#search")!.click();

    await globalBridge.__hesperiaR16SearchRun;

    const searchObserved = await searchResponse;

    expect(searchObserved.status).toBe(200);

    await searchRequest;

    await mounted.settled();

    expect(serverModule!.requests.find(({ name }) => name === "m-search")?.data).toStrictEqual({
      body: { kind: "oolong" },
      query: { source: "button" },
    });

    expect(browserWindow.document.querySelector("#search-result")?.textContent).toBe("oolong");

    const emptyMutationResponse = waitForResponse("/empty-mutation");

    const emptyMutationRequest = serverModule!.waitForRequest("empty-mutation");

    const retainedMutation: { call?: readonly [object, (signal: AbortSignal) => object] } = {};

    globalBridge.__hesperiaR16CaptureEmptyMutation = (task, brandSignal) => {
      retainedMutation.call = [task, brandSignal];
    };

    browserWindow.document.querySelector<HappyDOMHTMLButtonElement>("#empty-mutation")!.click();

    const [emptyMutationObserved, emptyMutationRecord] = await Promise.all([
      emptyMutationResponse,
      emptyMutationRequest,
    ]);

    expect(emptyMutationObserved.status).toBe(200);

    expect(emptyMutationRecord.data).toStrictEqual({ called: true });

    await globalBridge.__hesperiaR16EmptyMutationRun;

    await mounted.settled();

    const capturedMutation = retainedMutation.call;

    if (!capturedMutation) throw new Error("The mounted Elysia Task was not retained");

    const [task, brandSignal] = capturedMutation;
    const run: unknown = Reflect.get(task, "run");

    if (typeof run !== "function") throw new Error("The mounted Elysia Task has no run method");

    const call = (...args: unknown[]): Promise<unknown> =>
      Promise.resolve(Reflect.apply(run, task, args));
    const countEmptyFetches = () =>
      requests.filter(({ path }) => path === "/empty-mutation").length;
    const countEmptyRequests = () =>
      serverModule!.requests.filter(({ name }) => name === "empty-mutation").length;
    const previousRequests = countEmptyRequests();
    const brandedAbort = new AbortController();
    const brandedReason = new DOMException("branded Elysia caller cancelled", "AbortError");

    brandedAbort.abort(brandedReason);

    await expect(call(brandSignal(brandedAbort.signal))).rejects.toBe(brandedReason);

    expect(countEmptyRequests()).toBe(previousRequests);

    const previousFetches = countEmptyFetches();
    const olderCaller = new AbortController();
    const winningCaller = new AbortController();
    const attempts: { newer?: Promise<unknown> } = {};
    let signalReads = 0;
    const older = call(brandSignal(olderCaller.signal), {
      get abortSignal() {
        signalReads++;

        const newer = call(brandSignal(brandedAbort.signal), { abortSignal: winningCaller.signal });

        attempts.newer = newer;
        void newer.catch(() => undefined);

        return olderCaller.signal;
      },
    });

    await expect(older).rejects.toMatchObject({
      name: "AbortError",
      message: "Task superseded by a newer invocation",
    });
    expect(signalReads).toBe(1);

    const newer = attempts.newer;

    if (!newer) throw new Error("The options getter did not start the newer Elysia Task");

    await expect(newer).resolves.toStrictEqual({ called: true });
    await mounted.settled();

    expect(countEmptyFetches()).toBe(previousFetches + 1);
    expect(countEmptyRequests()).toBe(previousRequests + 1);

    const retainedGet: {
      call?: Parameters<NonNullable<typeof globalBridge.__hesperiaR16CaptureRetainedGet>>;
    } = {};

    globalBridge.__hesperiaR16CaptureRetainedGet = (...call) => {
      retainedGet.call = call;
    };
    secondTarget.querySelector<HappyDOMHTMLButtonElement>("#retain-get")!.click();

    const capturedGet = retainedGet.call;

    if (!capturedGet) throw new Error("The second mount did not retain its Elysia GET members");

    const [seededGet, guardedGet, brandInitial] = capturedGet;

    if (typeof seededGet !== "function" || typeof guardedGet !== "function")
      throw new Error("The retained Elysia GET members are not callable");

    const seed = { position: "from-options", id: "retained-seed" };

    const seededView: unknown = Reflect.apply(seededGet, undefined, [brandInitial(seed)]);

    if (
      seededView === null ||
      typeof seededView !== "object" ||
      !("value" in seededView) ||
      typeof seededView.value !== "function"
    )
      throw new Error("The branded Elysia GET did not return a query view");

    expect(seededView.value()).toStrictEqual(seed);

    const countGuardedFetches = () =>
      requests.filter(({ path }) => path === "/foo/retained-guarded/bar").length;
    const countGuardedRequests = () =>
      serverModule!.requests.filter(
        ({ name, data }) =>
          name === "capture-first" &&
          data !== null &&
          typeof data === "object" &&
          "id" in data &&
          data.id === "retained-guarded",
      ).length;

    expect(countGuardedFetches()).toBe(0);
    expect(countGuardedRequests()).toBe(0);

    const getMount = secondMounted;

    let initialReads = 0;
    let laterReads = 0;
    let disposalReturned = false;
    let rejectedGet: unknown;

    try {
      Reflect.apply(guardedGet, undefined, [
        undefined,
        {
          get initial() {
            initialReads++;
            getMount.dispose();
            disposalReturned = true;
            return seed;
          },
          get equals() {
            laterReads++;
            return Object.is;
          },
        },
      ]);
    } catch (error) {
      rejectedGet = error;
    }

    if (disposalReturned) secondMounted = undefined;

    expect(initialReads).toBe(1);
    expect(disposalReturned).toBe(true);
    expect(rejectedGet).toMatchObject({ name: "RenderFault", kind: "disposed" });
    expect(laterReads).toBe(0);
    expect(countGuardedFetches()).toBe(0);
    expect(countGuardedRequests()).toBe(0);

    await verifyEmittedEdenProjection(browserWindow, emittedShell, cleanupErrors);

    const pendingRequest = serverModule!.waitForRequest("pending");

    browserWindow.document.querySelector<HappyDOMHTMLButtonElement>("#pending")!.click();

    await serverModule!.pendingStarted;

    await pendingRequest;

    const pendingTransport = requests.find(({ path }) => path === "/pending");

    expect(pendingTransport?.signal).toBeDefined();

    expect(pendingTransport?.signal?.aborted).toBe(false);

    const pendingAbortReason = new Error("dispose component owner during mutation");

    mounted.dispose(pendingAbortReason);

    expect(pendingTransport?.signal?.aborted).toBe(true);

    await expect(globalBridge.__hesperiaR16PendingRun).rejects.toBe(pendingAbortReason);

    serverModule!.releasePending();

    expect(countGuardedFetches()).toBe(0);
    expect(countGuardedRequests()).toBe(0);

    secondValidationTarget
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-proxy-seed]")!
      .click();
    expect(validationHarness.proxySeedValue).toBe("exposed seed");
    expect(validationHarness.proxySeedReady).toBeDefined();
    await validationHarness.proxySeedReady;

    const beforeRevokedSchemaRequests = serverModule!.requests.filter(
      ({ name }) => name === "query-array",
    ).length;

    let schemaDisposalReturned = false;

    validationHarness.revokeOnSchemaInput = () => {
      void secondValidationMounted!.dispose().catch(() => undefined);
      schemaDisposalReturned = true;
    };
    secondValidationTarget
      .querySelector<HappyDOMHTMLButtonElement>("[data-validation-revoked-schema]")!
      .click();
    expect(schemaDisposalReturned).toBe(true);
    expect(validationHarness.revokedSchemaError).toMatchObject({
      name: "RenderFault",
      kind: "disposed",
    });
    expect(validationHarness.revokedSchemaOutputReads ?? 0).toBe(0);
    expect(serverModule!.requests.filter(({ name }) => name === "query-array")).toHaveLength(
      beforeRevokedSchemaRequests,
    );

    try {
      await awaitedValidationMounted.dispose();
    } finally {
      awaitedValidationMounted = undefined;
    }

    await secondValidationMounted.dispose();

    secondValidationMounted = undefined;

    await serverModule!.app.stop(true);

    listenerStarted = false;

    serverModule = undefined;

    mounted = undefined;
  } catch (error) {
    if (error instanceof ProjectError) console.error(JSON.stringify(error.diagnostics, null, 2));

    testFailed = true;

    testFailure = error;
  } finally {
    const attemptCleanup = async (operation: () => unknown): Promise<void> => {
      try {
        await operation();
      } catch (error) {
        cleanupErrors.push(error);
      }
    };

    try {
      for (const gate of validationGates) await attemptCleanup(() => gate.release());

      await attemptCleanup(() => serverModule?.releasePending());

      await attemptCleanup(() => mounted?.dispose(new Error("Elysia adapter test cleanup")));

      await attemptCleanup(() => secondMounted?.dispose(new Error("Elysia adapter test cleanup")));

      await attemptCleanup(() =>
        secondValidationMounted?.dispose(new Error("Elysia adapter test cleanup")),
      );

      await attemptCleanup(() =>
        awaitedValidationMounted?.dispose(new Error("Elysia adapter test cleanup")),
      );

      if (serverModule && listenerStarted) await attemptCleanup(() => serverModule!.app.stop(true));

      await attemptCleanup(() => browserWindow?.close());

      if (standardSchemaLinked)
        await attemptCleanup(() => unlink(join(root, "node_modules/@standard-schema/spec")));

      await attemptCleanup(() => unlinkFrameworkPackages(root));

      await attemptCleanup(() => rm(root, { recursive: true, force: true }));
    } finally {
      const restore = (operation: () => unknown): void => {
        try {
          operation();
        } catch (error) {
          cleanupErrors.push(error);
        }
      };

      restore(() => {
        if (previousWindow === undefined) Reflect.deleteProperty(globalThis, "window");
        else Reflect.set(globalThis, "window", previousWindow);
      });

      restore(() => {
        if (previousServerImports === undefined) delete globalBridge.__hesperiaR16ServerImports;
        else globalBridge.__hesperiaR16ServerImports = previousServerImports;
      });

      restore(() => {
        if (previousAllowServerImport === undefined)
          delete globalBridge.__hesperiaR16AllowServerImport;
        else globalBridge.__hesperiaR16AllowServerImport = previousAllowServerImport;
      });

      restore(() => {
        if (previousServerUrl === undefined) delete globalBridge.__hesperiaR16ServerUrl;
        else globalBridge.__hesperiaR16ServerUrl = previousServerUrl;
      });

      restore(() => {
        if (previousObserveRequest === undefined) delete globalBridge.__hesperiaR16ObserveRequest;
        else globalBridge.__hesperiaR16ObserveRequest = previousObserveRequest;
      });

      restore(() => {
        if (previousObserveResponse === undefined) delete globalBridge.__hesperiaR16ObserveResponse;
        else globalBridge.__hesperiaR16ObserveResponse = previousObserveResponse;
      });

      restore(() => {
        if (previousSaveSignal === undefined) delete globalBridge.__hesperiaR16SaveSignal;
        else globalBridge.__hesperiaR16SaveSignal = previousSaveSignal;
      });

      restore(() => {
        if (previousSaveRun === undefined) delete globalBridge.__hesperiaR16SaveRun;
        else globalBridge.__hesperiaR16SaveRun = previousSaveRun;
      });

      restore(() => {
        if (previousSearchRun === undefined) delete globalBridge.__hesperiaR16SearchRun;
        else globalBridge.__hesperiaR16SearchRun = previousSearchRun;
      });

      restore(() => {
        if (previousPreviewRefreshRun === undefined)
          delete globalBridge.__hesperiaR16PreviewRefreshRun;
        else globalBridge.__hesperiaR16PreviewRefreshRun = previousPreviewRefreshRun;
      });

      restore(() => {
        if (previousArrayRevalidateRun === undefined)
          delete globalBridge.__hesperiaR16ArrayRevalidateRun;
        else globalBridge.__hesperiaR16ArrayRevalidateRun = previousArrayRevalidateRun;
      });

      restore(() => {
        if (previousEmptyMutationRun === undefined)
          delete globalBridge.__hesperiaR16EmptyMutationRun;
        else globalBridge.__hesperiaR16EmptyMutationRun = previousEmptyMutationRun;
      });

      restore(() => {
        if (previousCaptureEmptyMutation === undefined)
          delete globalBridge.__hesperiaR16CaptureEmptyMutation;
        else globalBridge.__hesperiaR16CaptureEmptyMutation = previousCaptureEmptyMutation;
      });

      restore(() => {
        if (previousCaptureRetainedGet === undefined)
          delete globalBridge.__hesperiaR16CaptureRetainedGet;
        else globalBridge.__hesperiaR16CaptureRetainedGet = previousCaptureRetainedGet;
      });

      restore(() => {
        if (previousPendingRun === undefined) delete globalBridge.__hesperiaR16PendingRun;
        else globalBridge.__hesperiaR16PendingRun = previousPendingRun;
      });

      restore(() => {
        if (previousQueryKeys === undefined) delete globalBridge.__hesperiaR16QueryKeys;
        else globalBridge.__hesperiaR16QueryKeys = previousQueryKeys;
      });

      restore(() => {
        if (previousArrayQueryKeys === undefined) delete globalBridge.__hesperiaR16ArrayQueryKeys;
        else globalBridge.__hesperiaR16ArrayQueryKeys = previousArrayQueryKeys;
      });

      restore(() => {
        if (previousPathKeys === undefined) delete globalBridge.__hesperiaR16PathKeys;
        else globalBridge.__hesperiaR16PathKeys = previousPathKeys;
      });

      restore(() => {
        if (previousInitialReady === undefined) delete globalBridge.__hesperiaR16InitialReady;
        else globalBridge.__hesperiaR16InitialReady = previousInitialReady;
      });

      restore(() => {
        if (previousFailureReady === undefined) delete globalBridge.__hesperiaR16FailureReady;
        else globalBridge.__hesperiaR16FailureReady = previousFailureReady;
      });

      restore(() => {
        if (previousValidation === undefined) delete globalBridge.__hesperiaR16Validation;
        else Object.defineProperty(globalBridge, "__hesperiaR16Validation", previousValidation);
      });
    }
  }

  if (cleanupErrors.length > 0) {
    const errors = testFailed ? [testFailure, ...cleanupErrors] : cleanupErrors;

    throw new AggregateError(
      errors,
      testFailed
        ? "Elysia adapter test and cleanup both failed."
        : "Elysia adapter test cleanup failed.",
    );
  }

  if (testFailed) throw testFailure;
});

test("public Elysia configuration rejects Eden-reserved subscribe routes", async () => {
  const cases = [
    {
      name: "normal HTTP GET /subscribe",
      route: '.get("/subscribe", () => ({ accepted: true }))',
      diagnostic: "HTTP GET route /subscribe cannot be adapted through @elysia/eden",
      cause:
        'Treaty\'s checked client types reserve the "subscribe" property for WebSocket transport',
    },
    {
      name: "custom HTTP SUBSCRIBE",
      route: '.route("SUBSCRIBE", "/http-subscribe", () => ({ accepted: true }))',
      diagnostic: "HTTP SUBSCRIBE route /http-subscribe cannot be adapted through @elysia/eden",
      cause: 'Treaty reserves ".subscribe()" for WebSocket transport',
    },
  ] as const;

  const root = await mkdtemp(join(tmpdir(), "hesperia-elysia-subscribe-refusal-"));

  const sourceDirectory = join(root, "src");

  try {
    await linkFrameworkPackages(root, { elysia: true, eden: true, elysiaAdapter: true });

    await mkdir(sourceDirectory, { recursive: true });

    await mkdir(join(sourceDirectory, "routes"), { recursive: true });

    await writeFile(
      join(sourceDirectory, "routes/+page.tsx"),
      "export default function Page() { return <main>Configured Elysia route refusal</main>; }",
    );

    await writeFile(
      join(sourceDirectory, "routes/+route.ts"),
      'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
    );

    await writeFile(
      join(sourceDirectory, "client.ts"),
      `import { treaty } from "@elysia/eden";
import { withAeolia } from "@hesperia/elysia/client";
type App = typeof import("./server").app;
export const api = withAeolia(treaty<App>("http://127.0.0.1:1"));
`,
    );

    await writeFile(
      join(root, "hesperia.config.ts"),
      `import { defineConfig } from "@hesperia/tooling";
import { elysia } from "@hesperia/elysia";
export default defineConfig({ target: { version: 1, runtime: "browser", profile: "static" }, plugins: [elysia({ serverModule: "./src/server.ts", appExport: "app" })] });
`,
    );

    await writeFile(
      join(root, "app.tsx"),
      `import "./src/client";
export default function App() {
  return <html><head></head><body><output>This route must fail compilation.</output></body></html>;
}
`,
    );

    for (const scenario of cases) {
      await writeFile(
        join(sourceDirectory, "server.ts"),
        `import { Elysia } from "elysia";\nexport const app = new Elysia()${scenario.route};\n`,
      );

      let refusal: unknown;

      try {
        await buildInProjectProcess(root, false);
      } catch (error) {
        refusal = error;
      }

      expect(refusal, scenario.name).toBeInstanceOf(ProjectError);

      const errors = (refusal as ProjectError).diagnostics.filter(
        (diagnostic) => diagnostic.severity === "error",
      );

      expect(errors, scenario.name).toHaveLength(1);

      expect(errors[0]?.message, scenario.name).toContain(scenario.diagnostic);

      expect(errors[0]?.message, scenario.name).toContain(scenario.cause);

      expect(errors[0]?.message, scenario.name).toContain("work in progress");
    }
  } finally {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

{
  const serverSource = `import { Elysia } from "elysia";
export const app = new Elysia().get("/association-proof", () => ({ value: "configured" as const }));
export const otherApp = new Elysia().get("/association-proof", () => ({ value: "configured" as const }));
`;

  const serverTypeSource = `export type App = typeof import("./server").app;\n`;

  const aliasServerSource = `import { Elysia } from "elysia";
export const app = new Elysia()
  .get("/files/:version?/preview/:fileId", () => ({ value: "native" as const }));
export const otherApp = new Elysia()
  .get("/files/:version/preview/:fileId", () => ({ value: "native" as const }))
  .get("/files/preview/:fileId", () => ({ value: "native" as const }));
`;

  const aliasClientSource = `import { treaty } from "@elysia/eden";
import { pathParameters, withAeolia } from "@hesperia/elysia/client";
type App = typeof import("./server").app;
type OtherApp = typeof import("./server").otherApp;
type Schema<Output> = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: { readonly input: unknown; readonly output: Output };
    readonly validate: (value: unknown) => { readonly value: Output };
  };
};
function outputSchema<Output>(value: Output): Schema<Output> {
  return { "~standard": { version: 1, vendor: "alias-association", validate: () => ({ value }) } };
}
const staticOutput = outputSchema({ staticResult: "static" as const });
const captureOutput = outputSchema({ captureResult: 7 as const });
const nativeA = treaty<App>("http://127.0.0.1:1");
const nativeB = treaty<OtherApp>("http://127.0.0.1:1");
type Assert<Value extends true> = Value;
type IsAssignable<From, To> = [From] extends [To] ? true : false;
type _NativeAAlsoFitsB = Assert<IsAssignable<typeof nativeA, typeof nativeB>>;
type _NativeBAlsoFitsA = Assert<IsAssignable<typeof nativeB, typeof nativeA>>;
`;

  const staticAliasShell = `import { api } from "./src/client";
export default function App() {
  const omitted = api.files.preview({ fileId: "notes" }).get();
  const captured = api.files({ version: "v1" }).preview({ fileId: "notes" }).get();
  const omittedResult: "static" | undefined = omitted.value()?.staticResult;
  const capturedResult: "static" | undefined = captured.value()?.staticResult;
  // @ts-expect-error The same operation default replaces native output through the omitted alias.
  omitted.value()?.value;
  // @ts-expect-error The same operation default replaces native output through the captured alias.
  captured.value()?.value;
  return <html><head></head><body><output>{omittedResult}:{capturedResult}</output></body></html>;
}
`;

  const consumedShell = `import { api } from "./src/client";
export default function App() {
  const result = api["association-proof"].get();
  return <html><head></head><body><output>ASSOCIATION_PROOF:{result.value()?.value ?? "pending"}</output></body></html>;
}
`;

  const cases: {
    readonly name: string;
    readonly client: string;
    readonly extraFiles: Readonly<Record<string, string>>;
    readonly shell: string;
    readonly succeeds: boolean;
    readonly diagnostic?: string;
    readonly serverSource?: string;
    readonly appExport?: string;
  }[] = [
    {
      name: "one optional route applies an omitted-alias default through both native call forms",
      serverSource: aliasServerSource,
      client: `${aliasClientSource}
export const api = withAeolia(nativeA, {
  validation: { files: { preview: { [pathParameters]: { get: { output: staticOutput } } } } },
});
`,
      extraFiles: {},
      shell: staticAliasShell,
      succeeds: true,
    },
    {
      name: "one optional route applies a captured-alias default through both native call forms",
      serverSource: aliasServerSource,
      client: `${aliasClientSource}
export const api = withAeolia(nativeA, {
  validation: { files: { [pathParameters]: { preview: { [pathParameters]: { get: { output: staticOutput } } } } } },
});
`,
      extraFiles: {},
      shell: staticAliasShell,
      succeeds: true,
    },
    {
      name: "distinct required and static routes retain distinct defaults despite matching native client shapes",
      serverSource: aliasServerSource,
      appExport: "otherApp",
      client: `${aliasClientSource}
export const api = withAeolia(nativeB, {
  validation: { files: {
    preview: { [pathParameters]: { get: { output: staticOutput } } },
    [pathParameters]: { preview: { [pathParameters]: { get: { output: captureOutput } } } },
  } },
});
`,
      extraFiles: {},
      shell: `import { api } from "./src/client";
export default function App() {
  const omitted = api.files.preview({ fileId: "notes" }).get();
  const captured = api.files({ version: "v1" }).preview({ fileId: "notes" }).get();
  const staticResult: "static" | undefined = omitted.value()?.staticResult;
  const captureResult: 7 | undefined = captured.value()?.captureResult;
  // @ts-expect-error The static route retains its own operation default.
  omitted.value()?.captureResult;
  // @ts-expect-error The required route retains its separate operation default.
  captured.value()?.staticResult;
  return <html><head></head><body><output>{staticResult}:{captureResult}</output></body></html>;
}
`,
      succeeds: true,
    },
    {
      name: "matching native client shapes do not bypass the configured App symbol check for defaults",
      serverSource: aliasServerSource,
      client: `${aliasClientSource}
export const api = withAeolia(nativeB, {
  validation: { files: { preview: { [pathParameters]: { get: { output: staticOutput } } } } },
});
`,
      extraFiles: {},
      shell: staticAliasShell,
      succeeds: false,
      diagnostic: "App type does not resolve to the configured server export",
    },
    {
      name: "direct, aliased, namespace, and multiple clients preserve the configured App identity",
      client: `import { treaty as makeTreaty } from "@elysia/eden";
import type { App as ImportedApp } from "./app-type";
import { createApi } from "./factory";
import { withAeolia as directFactory } from "@hesperia/elysia/client";
import * as adapter from "@hesperia/elysia/client";
type ClientApp = ImportedApp;
const nativeClient = makeTreaty<ClientApp>("http://127.0.0.1:1");
const clientAlias = nativeClient;
const factoryAlias = createApi;
export const api = factoryAlias(clientAlias);
export const directApi = directFactory(makeTreaty<ClientApp>("http://127.0.0.1:2"));
export const secondApi = adapter.withAeolia(makeTreaty<ClientApp>("http://127.0.0.1:3"));
export function withAeolia(value: unknown) { return { value }; }
export const lookalike = withAeolia("local");
type IsAssignable<From, To> = [From] extends [To] ? true : false;
type Assert<Condition extends true> = Condition;
type NativePayload = ReturnType<ReturnType<typeof api["association-proof"]["get"]>["value"]>;
type ExpectedPayload = { readonly value: "configured" } | undefined;
type _PayloadFitsElysiaResponse = Assert<IsAssignable<NativePayload, ExpectedPayload>>;
type _ElysiaResponseFitsPayload = Assert<IsAssignable<ExpectedPayload, NativePayload>>;
// @ts-expect-error The native Eden response value must retain its checked Elysia payload.
const invalidPayload: NativePayload = { value: 123 };
void invalidPayload;
`,
      extraFiles: {
        "server-app.ts": serverTypeSource,
        "app-type.ts": `export type { App } from "./server-app";\n`,
        "factory.ts": `export { withAeolia as createApi } from "@hesperia/elysia/client";\n`,
      },
      shell: `import { api, directApi, secondApi } from "./src/client";
export default function App() {
  const first = api["association-proof"].get();
  const direct = directApi["association-proof"].get();
  const second = secondApi["association-proof"].get();
  return <html><head></head><body><output>ASSOCIATION_PROOF:{first.value()?.value ?? "pending"}:{direct.value()?.value ?? "pending"}:{second.value()?.value ?? "pending"}</output></body></html>;
}
`,
      succeeds: true,
    },
    {
      name: "unused imports and re-exports allow zero client calls",
      client: `import { withAeolia } from "@hesperia/elysia/client";
export { withAeolia };
`,
      extraFiles: {},
      shell: `import "./src/client";
export default function App() { return <html><head></head><body><output>ASSOCIATION_UNUSED</output></body></html>; }
`,
      succeeds: true,
    },
    {
      name: "a same-shape client from a different server export is rejected",
      client: `import { treaty } from "@elysia/eden";
import { withAeolia } from "@hesperia/elysia/client";
type WrongApp = typeof import("./server").otherApp;
export const api = withAeolia(treaty<WrongApp>("http://127.0.0.1:1"));
`,
      extraFiles: {},
      shell: consumedShell,
      succeeds: false,
      diagnostic: "App type does not resolve to the configured server export",
    },
    {
      name: "storing the public factory as an object property is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import { withAeolia } from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const tools = { adapt: withAeolia };
export const api = tools.adapt(client);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "referenced outside a direct call",
    },
    {
      name: "passing the public factory as a higher-order argument is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import { withAeolia } from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const apply = (factory: typeof withAeolia) => factory(client);
export const api = apply(withAeolia);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "referenced outside a direct call",
    },
    {
      name: "capturing the public factory in an object shorthand is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import { withAeolia } from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const tools = { withAeolia };
export const api = tools.withAeolia(client);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "captured by an object shorthand",
    },
    {
      name: "capturing an immutable factory alias in an object shorthand is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import { withAeolia } from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const adapt = withAeolia;
const tools = { adapt };
export const api = tools.adapt(client);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "captured by an object shorthand",
    },
    {
      name: "destructuring a renamed factory from the public namespace is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import * as adapter from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const { withAeolia: adapt } = adapter;
export const api = adapt(client);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "destructured from a value that exposes the public factory",
    },
    {
      name: "destructuring the original factory name from the public namespace is rejected",
      client: `import { treaty } from "@elysia/eden";
import type { App } from "./server-app";
import * as adapter from "@hesperia/elysia/client";
const client = treaty<App>("http://127.0.0.1:1");
const { withAeolia } = adapter;
export const api = withAeolia(client);
`,
      extraFiles: { "server-app.ts": serverTypeSource },
      shell: consumedShell,
      succeeds: false,
      diagnostic: "destructured from a value that exposes the public factory",
    },
  ];

  for (const scenario of cases) {
    test(`public Elysia configuration verifies native Eden clients against the configured App: ${scenario.name}`, async () => {
      const root = await mkdtemp(join(tmpdir(), "hesperia-elysia-association-"));

      const sourceDirectory = join(root, "src");

      try {
        await linkFrameworkPackages(root, { elysia: true, eden: true, elysiaAdapter: true });

        await mkdir(sourceDirectory, { recursive: true });

        await mkdir(join(sourceDirectory, "routes"), { recursive: true });

        await writeFile(
          join(sourceDirectory, "routes/+page.tsx"),
          "export default function Page() { return <main>Elysia association route</main>; }",
        );

        await writeFile(
          join(sourceDirectory, "routes/+route.ts"),
          'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
        );

        await writeFile(
          join(root, "hesperia.config.ts"),
          `import { defineConfig } from "@hesperia/tooling";
import { elysia } from "@hesperia/elysia";
export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [elysia({ serverModule: "./src/server.ts", appExport: ${JSON.stringify(scenario.appExport ?? "app")} })],
});
`,
        );

        await writeFile(join(sourceDirectory, "server.ts"), scenario.serverSource ?? serverSource);

        const optionalFiles = ["server-app.ts", "app-type.ts", "factory.ts"];

        await writeFile(join(sourceDirectory, "client.ts"), scenario.client);

        for (const filename of optionalFiles) {
          const source = scenario.extraFiles[filename];

          const destination = join(sourceDirectory, filename);

          if (source === undefined) await rm(destination, { force: true });
          else await writeFile(destination, source);
        }

        await writeFile(join(root, "app.tsx"), scenario.shell);

        let result: Awaited<ReturnType<typeof buildInProjectProcess>> | undefined;

        let refusal: unknown;

        try {
          result = await buildInProjectProcess(root, false);
        } catch (error) {
          refusal = error;
        }

        if (scenario.succeeds) {
          expect(refusal, scenario.name).toBeUndefined();

          expect(result, scenario.name).toBeDefined();
        } else {
          expect(refusal, scenario.name).toBeInstanceOf(ProjectError);

          const diagnostics = (refusal as ProjectError).diagnostics;

          expect(diagnostics.filter(({ severity }) => severity === "error")).toHaveLength(1);

          expect(
            diagnostics.some(
              ({ severity, message }) =>
                severity === "error" && message.includes(scenario.diagnostic!),
            ),
            scenario.name,
          ).toBe(true);
        }
      } finally {
        await unlinkFrameworkPackages(root);

        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

test("Eden queries keep colliding tenant headers separate and reuse exact requests", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const reads: string[] = [];
  const people = {
    get: async ({ headers }: { headers: Record<string, string> }) => {
      const tenant = headers["x-tenant"]!;

      reads.push(tenant);

      return { data: tenant, error: null };
    },
  };
  const imported = createElysiaHttpApi({ people }, [{ method: "GET", path: "/people" }]);
  let bound!: typeof imported;
  const probe = defineComponent<Record<string, never>>((owner) => {
    bound = bindImported(owner, imported) as typeof imported;
    return "ready";
  });
  const mounted = mount(window.document.body as unknown as Element, probe, {});

  try {
    await mounted.settled();

    const request = { headers: { "X-Tenant": "Aa" } };
    const first = bound.people.get(request);

    request.headers["X-Tenant"] = "BB";

    const second = bound.people.get(request);

    expect(await first.ready).toBe("Aa");

    expect(await second.ready).toBe("BB");

    expect(await bound.people.get({ headers: { "x-tenant": "Aa" } }).ready).toBe("Aa");

    expect(await bound.people.get(request).ready).toBe("BB");

    expect(reads).toStrictEqual(["Aa", "BB"]);

    await first.revalidate();

    expect(reads).toStrictEqual(["Aa", "BB", "Aa"]);

    expect(second.value()).toBe("BB");
  } finally {
    mounted.dispose();

    window.close();
  }
});

test("Eden query variants retain path, query and header values across owner disposal", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const reads: { id: string; tags: string[]; tenant: string }[] = [];
  const people = Object.assign(
    ({ id }: { id: string }) => ({
      "~path": "/people/:id",
      get: async ({
        query,
        headers,
      }: {
        query: { tags: string[] };
        headers: { "x-tenant": string };
      }) => {
        const record = { id, tags: [...query.tags], tenant: headers["x-tenant"] };

        reads.push(record);

        return { data: record, error: null };
      },
    }),
    { "~path": "/people/:id" },
  );
  const imported = createElysiaHttpApi({ people }, [{ method: "GET", path: "/people/:id" }]);
  const bindings: (typeof imported)[] = [];
  const probe = defineComponent<Record<string, never>>((owner) => {
    bindings.push(bindImported(owner, imported) as typeof imported);
    return "ready";
  });
  const firstTarget = window.document.createElement("section");
  const secondTarget = window.document.createElement("section");

  window.document.body.append(firstTarget, secondTarget);

  const firstOwner = mount(firstTarget as unknown as Element, probe, {});
  const secondOwner = mount(secondTarget as unknown as Element, probe, {});

  try {
    await Promise.all([firstOwner.settled(), secondOwner.settled()]);

    const first = bindings[0]!;
    const second = bindings[1]!;
    const request = { query: { tags: ["one", "two"] }, headers: { "x-tenant": "Aa" } };
    const original = first.people({ id: "1" }).get(request);

    request.query.tags.push("three");
    request.headers["x-tenant"] = "BB";

    const changed = second.people({ id: "1" }).get(request);
    const neighbor = second.people({ id: "2" }).get(request);
    const originalData = { id: "1", tags: ["one", "two"], tenant: "Aa" };
    const changedData = { id: "1", tags: ["one", "two", "three"], tenant: "BB" };
    const neighborData = { id: "2", tags: ["one", "two", "three"], tenant: "BB" };

    expect(await original.ready).toStrictEqual(originalData);
    expect(await changed.ready).toStrictEqual(changedData);
    expect(await neighbor.ready).toStrictEqual(neighborData);
    expect(reads).toHaveLength(3);

    const reused = second.people({ id: "1" }).get({
      query: { tags: ["one", "two"] },
      headers: { "x-tenant": "Aa" },
    });

    expect(await reused.ready).toStrictEqual(originalData);
    expect(reads).toHaveLength(3);

    firstOwner.dispose();

    await changed.revalidate();

    expect(reads).toHaveLength(4);
    expect(reads[3]).toStrictEqual(changedData);
    expect(neighbor.value()).toStrictEqual(neighborData);
    expect(reused.value()).toStrictEqual(originalData);

    await reused.revalidate();

    expect(reads).toHaveLength(5);
    expect(reads[4]).toStrictEqual(originalData);
    expect(neighbor.value()).toStrictEqual(neighborData);
  } finally {
    firstOwner.dispose();
    secondOwner.dispose();
    window.close();
  }
});

test("an Eden mutation invalidates only the selected colliding query variant", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const { defineEdenEffect } = await import("../../packages/elysia/src/effects.ts");

  type App = typeof import("./fixtures/applications/imported-api/src/server.ts").app;
  const window = new Window({ url: "https://example.test/" });
  const reads: { id: string; sort: string; tenant: string }[] = [];
  const users = Object.assign(
    ({ id }: { id: string }) => ({
      "~path": "/users/:id",
      get: async ({
        query,
        headers,
      }: {
        query: { sort: string };
        headers: { "x-tenant": string };
      }) => {
        const data = { id, sort: query.sort, tenant: headers["x-tenant"] };

        reads.push(data);

        return { data, error: null };
      },
    }),
    { "~path": "/users/:id" },
  );
  const save = {
    post: async (
      body: { name: string; optimistic: string },
      _options: { query: { source: string }; headers: { "x-save": string } },
    ) => ({
      data: { saved: body.name },
      error: null,
    }),
  };
  const effect = defineEdenEffect<App>()(
    { method: "POST", path: "/save" },
    { method: "GET", path: "/users/:id" },
    ({ body, query, headers }) => ({
      params: { id: body.name },
      query: { sort: query.source },
      headers: { "x-tenant": headers["x-save"] },
    }),
    "invalidate",
  );
  const imported = createElysiaHttpApi(
    { users, save },
    [
      { method: "GET", path: "/users/:id" },
      { method: "POST", path: "/save" },
    ],
    [
      {
        ...effect,
        select(input) {
          const { body, query, headers } = input;

          if (
            body === null ||
            typeof body !== "object" ||
            !("name" in body) ||
            typeof body.name !== "string" ||
            !("optimistic" in body) ||
            typeof body.optimistic !== "string" ||
            query === null ||
            typeof query !== "object" ||
            !("source" in query) ||
            typeof query.source !== "string" ||
            headers === null ||
            typeof headers !== "object" ||
            !("x-save" in headers) ||
            typeof headers["x-save"] !== "string"
          )
            throw new TypeError("Invalid save request in the invalidation fixture.");

          return effect.select({
            body: { name: body.name, optimistic: body.optimistic },
            query: { source: query.source },
            headers: { "x-save": headers["x-save"] },
          });
        },
      },
    ],
  );
  let bound!: typeof imported;
  const probe = defineComponent<Record<string, never>>((owner) => {
    bound = bindImported(owner, imported) as typeof imported;
    return "ready";
  });
  const mounted = mount(window.document.body as unknown as Element, probe, {});

  try {
    await mounted.settled();

    const request = (tenant: string) => ({
      query: { sort: "latest" },
      headers: { "x-tenant": tenant },
    });
    const first = bound.users({ id: "42" }).get(request("Aa"));
    const neighbor = bound.users({ id: "42" }).get(request("BB"));
    const firstData = { id: "42", sort: "latest", tenant: "Aa" };
    const neighborData = { id: "42", sort: "latest", tenant: "BB" };

    expect(await first.ready).toStrictEqual(firstData);
    expect(await neighbor.ready).toStrictEqual(neighborData);
    expect(reads).toStrictEqual([firstData, neighborData]);

    await bound.save.post().run({
      body: { name: "42", optimistic: "updated" },
      query: { source: "latest" },
      headers: { "x-save": "Aa" },
    });

    expect(first.status()).toBe("stale");
    expect(neighbor.status()).toBe("ready");
    expect(await bound.users({ id: "42" }).get(request("BB")).ready).toStrictEqual(neighborData);
    expect(reads).toStrictEqual([firstData, neighborData]);

    expect(await bound.users({ id: "42" }).get(request("Aa")).ready).toStrictEqual(firstData);
    expect(reads).toStrictEqual([firstData, neighborData, firstData]);
    expect(neighbor.value()).toStrictEqual(neighborData);
  } finally {
    mounted.dispose();
    window.close();
  }
});

test("an optional Eden prefix remains eligible alongside literal siblings", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const facts = [
    { method: "GET", path: "/api/:region?/people" },
    { method: "GET", path: "/api/status" },
    { method: "GET", path: "/api/get" },
    { method: "GET", path: "/api/alerts" },
    { method: "GET", path: "/api/:region?/alerts" },
    { method: "GET", path: "/api/:region?/events" },
    { method: "GET", path: "/api/events" },
  ];
  const endpoint = (data: string) => ({
    get: async () => ({ data, error: null }),
  });
  const api = Object.assign(() => ({ "~path": "/api", status: endpoint("status") }), {
    people: endpoint("people"),
    status: endpoint("status"),
    alerts: endpoint("alerts"),
    get: endpoint("literal"),
    events: endpoint("events"),
  });
  const imported = createElysiaHttpApi({ api }, facts);
  let bound!: typeof imported;
  const probe = defineComponent<Record<string, never>>((owner) => {
    bound = bindImported(owner, imported) as typeof imported;

    return "ready";
  });

  const mounted = mount(window.document.body as unknown as Element, probe, {});

  try {
    await mounted.settled();

    expect(await bound.api.status.get().ready).toBe("status");
    expect(await bound.api().status.get().ready).toBe("status");
    expect(await bound.api.get.get().ready).toBe("literal");
    expect(await bound.api.people.get().ready).toBe("people");

    expect(() => bound.api.alerts.get).toThrow(
      "Eden route access is ambiguous for GET /api/alerts.",
    );
    expect(() => bound.api.events.get).toThrow(
      "Eden route access is ambiguous for GET /api/events.",
    );
  } finally {
    mounted.dispose();
    window.close();
  }
});

test("Eden path matches keep fresh values and reject lookalike properties", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const requests: string[] = [];
  const api = ({ id }: { id: string }) => ({
    "~path": "/api/" + id,
    people: {
      get: async () => {
        requests.push(id);

        return { data: id, error: null };
      },
    },
  });
  const imported = createElysiaHttpApi({ api }, [
    { method: "GET", path: "/api/:id/people" },
    { method: "GET", path: "/api/:id/alerts" },
    { method: "GET", path: "/api/:id/:region?/alerts" },
    { method: "GET", path: "/pairs/:id/:region" },
    { method: "GET", path: "/pairs/:region/:id" },
  ]);
  let bound!: typeof imported;
  const probe = defineComponent<Record<string, never>>((owner) => {
    bound = bindImported(owner, imported) as typeof imported;

    return "ready";
  });
  const mounted = mount(window.document.body as unknown as Element, probe, {});

  try {
    await mounted.settled();

    const params = { id: "north" };
    const first = bound.api(params).people.get();

    params.id = "south";

    expect(await first.ready).toBe("north");

    expect(await bound.api(params).people.get().ready).toBe("south");

    expect(await bound.api({ id: "north" }).people.get().ready).toBe("north");

    expect(requests).toStrictEqual(["north", "south"]);

    expect(() => Reflect.apply(bound.api, undefined, [{ region: "east" }])).toThrow(
      "Eden path parameters do not match a route after /api.",
    );

    expect(() => Reflect.get(bound.api({ id: "north" }), "alerts").get).toThrow(
      "Eden route access is ambiguous for GET /api/:id/alerts.",
    );

    const pairs = Reflect.get(bound, "pairs");

    expect(() => pairs({ id: "1", region: "east" })).toThrow(
      "Eden path parameter position is ambiguous after /pairs.",
    );

    const literal = Reflect.get(bound.api, ":id");

    expect(() => literal.people.get({ id: "north" })).toThrow(
      "Eden path parameters do not match a route",
    );
  } finally {
    mounted.dispose();
    window.close();
  }
});

test("Eden paths distinguish separate properties and captures from joined lookalikes", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const requests: string[] = [];
  const client = {
    api: ({ id }: { id: string }) => ({
      "~path": "/api/" + id,
      teams: {
        members: {
          get: async () => {
            requests.push(id);

            return { data: id, error: null };
          },
        },
      },
    }),
  };
  const facts = [{ method: "get", path: "//api//:id/teams/members/" }];
  const imported = createElysiaHttpApi(client, facts);

  facts[0]!.path = "/other";

  let bound!: typeof imported;
  const probe = defineComponent<Record<string, never>>((owner) => {
    bound = bindImported(owner, imported) as typeof imported;

    return "ready";
  });
  const mounted = mount(window.document.body as unknown as Element, probe, {});

  try {
    await mounted.settled();

    const north = bound.api({ id: "north" });

    expect(await north.teams.members.get().ready).toBe("north");

    const joined = Reflect.get(north, "teams/members");
    const literal = Reflect.get(bound.api, ":id");

    expect(() => joined.get({ id: "bad" })).toThrow("Eden path parameters do not match a route");
    expect(() => literal.teams.members.get({ id: "bad" })).toThrow(
      "Eden path parameters do not match a route",
    );
    expect(await bound.api({ id: "south" }).teams.members.get().ready).toBe("south");
    expect(requests).toStrictEqual(["north", "south"]);
  } finally {
    mounted.dispose();
    window.close();
  }
});

test("Eden lookups stay local to each API across 65 route shapes and owner disposal", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { createElysiaHttpApi } = await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const requests: string[] = [];
  const groups = Array.from({ length: 65 }, (_, index) => `g${index}`);
  const facts = groups.map((group) => ({ method: "GET", path: `/${group}/:id` }));
  const client = (label: string) => {
    const select = ({ id }: { id: string }) => ({
      "~path": "/entry/" + id,
      get: async () => {
        const data = label + ":" + id;

        requests.push(data);

        return { data, error: null };
      },
    });
    const siblings: Record<string, typeof select> = Object.fromEntries(
      groups.map((group) => [group, select]),
    );

    return { ...siblings, entry: select };
  };
  const entry = { method: "GET", path: "/entry/:id" };
  const first = createElysiaHttpApi(client("first"), [entry, ...facts]);
  const second = createElysiaHttpApi(client("second"), [...facts, entry]);
  let one!: typeof first;
  let two!: typeof second;
  const firstProbe = defineComponent<Record<string, never>>((owner) => {
    one = bindImported(owner, first) as typeof first;

    return "ready";
  });
  const secondProbe = defineComponent<Record<string, never>>((owner) => {
    two = bindImported(owner, second) as typeof second;

    return "ready";
  });
  const left = window.document.createElement("section");
  const right = window.document.createElement("section");

  window.document.body.append(left, right);

  const firstOwner = mount(left as unknown as Element, firstProbe, {});
  const secondOwner = mount(right as unknown as Element, secondProbe, {});

  try {
    await Promise.all([firstOwner.settled(), secondOwner.settled()]);

    const original = one.entry({ id: "north" }).get();

    expect(await original.ready).toBe("first:north");

    for (const group of groups) {
      const select = Reflect.get(one, group) as typeof first.entry;

      expect(typeof select({ id: "ignored" }).get).toBe("function");
    }

    expect(await one.entry({ id: "south" }).get().ready).toBe("first:south");
    expect(original.value()).toBe("first:north");

    const neighbor = two.entry({ id: "south" }).get();

    expect(await neighbor.ready).toBe("second:south");

    firstOwner.dispose();

    await neighbor.revalidate();

    expect(requests).toStrictEqual(["first:north", "first:south", "second:south", "second:south"]);
  } finally {
    firstOwner.dispose();
    secondOwner.dispose();
    window.close();
  }
});

test("Eden selects one factory per Owner and projects each capture independently", async () => {
  const { bindImported, defineComponent } = await import("hesperia/runtime");
  const { markOwnedProviderProjectionV2 } = await import("hesperia/internal/compiler-runtime");
  const { createElysiaHttpApi, createElysiaProviderHttpApi } =
    await import("../../packages/elysia/src/http-adapter.ts");
  const window = new Window({ url: "https://example.test/" });
  const requests: string[] = [];
  const entry = ({ id }: { id: string }) => ({
    "~path": "/entry/" + id,
    get: async () => {
      requests.push("read:" + id);

      return { data: id, error: null };
    },
    post: async (body: string) => {
      const data = id + ":" + body;

      requests.push(data);

      return { data, error: null };
    },
  });
  const groups = Array.from({ length: 15 }, (_, i) => "g" + i);
  const siblings: Record<string, typeof entry> = Object.fromEntries(
    groups.map((group) => [group, entry]),
  );
  const client = { ...siblings, entry };
  const facts = [
    { method: "GET", path: "/entry/:id" },
    { method: "POST", path: "/entry/:id" },
    ...groups.map((group) => ({ method: "GET", path: "/" + group + "/:id" })),
  ];

  const small = createElysiaProviderHttpApi(
    client,
    facts.slice(0, 15),
    [],
    markOwnedProviderProjectionV2,
  );
  let exact!: typeof small;
  let larger!: typeof small;
  const exactConstruction = edenMemberReads(() => {
    exact = createElysiaProviderHttpApi(
      client,
      facts.slice(0, 16),
      [],
      markOwnedProviderProjectionV2,
    );
  });
  const largerConstruction = edenMemberReads(() => {
    larger = createElysiaProviderHttpApi(client, facts, [], markOwnedProviderProjectionV2);
  });

  expect(exactConstruction.toSorted()).toStrictEqual(edenRouteNames(16));
  expect(largerConstruction.toSorted()).toStrictEqual(edenRouteNames(17));
  const supplied = Reflect.apply(createElysiaHttpApi, undefined, [client, facts, [], {}]);
  let first!: typeof exact;
  let second!: typeof exact;
  let dense!: typeof larger;
  const left = defineComponent<Record<string, never>>((owner) => {
    expect(edenMemberReads(() => bindImported(owner, small)).toSorted()).toStrictEqual(
      edenRouteNames(15),
    );
    expect(edenMemberReads(() => bindImported(owner, supplied)).toSorted()).toStrictEqual(
      edenRouteNames(17),
    );
    const exactCold = edenMemberReads(() => {
      first = bindImported(owner, exact) as typeof exact;
    });
    const largerCold = edenMemberReads(() => {
      dense = bindImported(owner, larger) as typeof larger;
    });

    expect(exactCold).toEqual([]);
    expect(largerCold).toEqual([]);
    expect(edenMemberReads(() => expect(bindImported(owner, exact)).toBe(first))).toStrictEqual([]);

    return "ready";
  });
  const right = defineComponent<Record<string, never>>((owner) => {
    expect(
      edenMemberReads(() => {
        second = bindImported(owner, exact) as typeof exact;
      }),
    ).toStrictEqual([]);

    return "ready";
  });
  const firstRoot = window.document.createElement("section");
  const secondRoot = window.document.createElement("section");

  window.document.body.append(firstRoot, secondRoot);

  const firstOwner = mount(firstRoot as unknown as Element, left, {});
  const secondOwner = mount(secondRoot as unknown as Element, right, {});

  try {
    await Promise.all([firstOwner.settled(), secondOwner.settled()]);

    const north = first.entry({ id: "north" });
    const south = first.entry({ id: "south" });

    expect(
      edenMemberReads(() => {
        expect(typeof north.get).toBe("function");
        expect(typeof south.get).toBe("function");
        expect(typeof south.post).toBe("function");
        expect(typeof north.post).toBe("function");
        expect(typeof second.entry({ id: "east" }).get).toBe("function");
      }),
    ).toStrictEqual(["route0", "route1", "route0"]);

    const selectAll = () => {
      for (const group of groups) {
        const choose = Reflect.get(dense, group) as typeof dense.entry;

        expect(typeof choose({ id: group }).get).toBe("function");
      }

      expect(typeof dense.entry({ id: "dense" }).get).toBe("function");
      expect(typeof dense.entry({ id: "dense" }).post).toBe("function");
    };

    expect(edenMemberReads(selectAll)).toStrictEqual([
      ...groups.map((_, i) => "route" + (i + 2)),
      "route0",
      "route1",
    ]);
    expect(edenMemberReads(selectAll)).toStrictEqual([]);
    expect(requests).toStrictEqual([]);

    const readNorth = north.get;
    const readSouth = south.get;
    const writeNorth = north.post;
    const writeSouth = south.post;

    expect(await readSouth().ready).toBe("south");
    expect(await readNorth().ready).toBe("north");

    await writeSouth().run({ body: "one" });
    await writeNorth().run({ body: "two" });

    expect(requests).toStrictEqual(["read:south", "read:north", "south:one", "north:two"]);

    firstOwner.dispose();

    const cold = Reflect.get(first, "g0") as typeof first.entry;

    expect(() => north.get).toThrow("no longer active");
    expect(() => cold({ id: "cold" }).get).toThrow("no longer active");
    expect(() => readNorth()).toThrow("no longer active");
    expect(() => writeSouth()).toThrow("no longer active");
    expect(await second.entry({ id: "west" }).get().ready).toBe("west");
  } finally {
    firstOwner.dispose();
    secondOwner.dispose();
    window.close();
  }
});
