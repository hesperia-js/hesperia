import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import {
  acquireServerRenderSessionLifetime,
  componentResumeDescriptor,
  decodeResumeGraph,
  defineComponent,
  readResumeCapture,
  rejoinCapturedRenderedArray,
  renderServerComponent,
  preflightOrdinaryServerResumeGraph,
  type ResumeValue,
  resumeServerTree,
  resumeServerTreeSync,
  type ComponentResumeDescriptor,
} from "hesperia/runtime";
import type { Component } from "hesperia";
import { createDataApplication, mount } from "hesperia";
import { nativeProgressivePolicyV1 } from "../../packages/hosting/src/progressive-policy.ts";
import { renderBufferedServer } from "../../packages/hosting/src/server-render.ts";
import { compile } from "../../packages/compiler/src/index.ts";
import { openCheckingProject } from "../../packages/compiler/src/checking.ts";
import { emitCheckingSession } from "../../packages/compiler/src/project-compilation.ts";
import { checkedRenderPair } from "../../packages/compiler/src/render-emission.ts";

const applicationFixtureRoot = join(
  import.meta.dir,
  "fixtures/applications/conditional-capture/src",
);

type AuthoredSourceUse = NonNullable<
  ReturnType<typeof checkedRenderPair>
>["modules"][number]["renderPlan"]["sourceUses"][number];

function authoredSourceUses(
  session: Awaited<ReturnType<typeof openCheckingProject>>,
  filename: string,
  source: string,
  uses: readonly AuthoredSourceUse[],
): AuthoredSourceUse[] {
  const analysis = session.analyses.get(filename);

  if (!analysis?.normalized?.map || !analysis.mapOffset)
    throw new Error("The checked source has no authored source-use mapping");

  const normalized = analysis.normalized.code;
  const mapOffset = analysis.mapOffset;

  return uses.map((use) => {
    const span = use.span;

    if (
      !span ||
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end <= span.start ||
      span.end > normalized.length
    )
      throw new Error("A checked source-use span cannot be mapped");

    const start = mapOffset(span.start);
    const end = mapOffset(span.end - 1) + 1;

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start <= 0 ||
      end <= start ||
      end > source.length ||
      normalized[span.start] !== source[start] ||
      normalized[span.end - 1] !== source[end - 1]
    )
      throw new Error("A checked source-use span cannot be mapped to its authored occurrence");

    return { ...use, span: { start, end } };
  });
}

async function importGenerated<T extends object>(code: string): Promise<T> {
  const directory = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(directory, { recursive: true });

  const filename = join(directory, `conditional-capture-${randomUUID()}.mjs`);

  await writeFile(filename, code);

  try {
    return await import(pathToFileURL(filename).href);
  } finally {
    await unlink(filename);
  }
}

test("conditional native branches transport row captures through updates and keyed moves", async () => {
  const result = await compile(
    await readFile(join(applicationFixtureRoot, "row-updates-and-keyed-moves.tsx"), "utf8"),
    { filename: "conditional-capture.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.code).toContain("scope.row().label");

  const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
    result.code,
  );

  const window = new Window();

  const target = window.document.createElement("div") as unknown as Element;

  const application = mount(target, generated.default, {});

  await application.settled();

  const first = target.querySelector('li[data-row="a"] span')!;

  const second = target.querySelector('li[data-row="b"] span')!;

  expect(first.textContent).toBe("A");

  expect(second.textContent).toBe("B");

  (target.querySelector("#toggle") as unknown as HTMLButtonElement).click();

  await application.settled();

  expect(target.querySelector('li[data-row="a"] span')).toBeNull();

  expect(target.querySelector('li[data-row="b"] span')).toBe(second);

  (target.querySelector("#reorder") as unknown as HTMLButtonElement).click();

  await application.settled();

  expect([...target.querySelectorAll("li")].map((item) => item.dataset.row)).toStrictEqual([
    "b",
    "a",
  ]);

  expect(target.querySelector('li[data-row="b"] span')).toBe(second);

  expect(target.querySelector('li[data-row="a"] span')?.textContent).toBe("A");

  application.dispose();

  window.close();
});

test("nested map callbacks with the same parameter spelling keep conditional captures distinct", async () => {
  const result = await compile(
    await readFile(join(applicationFixtureRoot, "nested-same-name-captures.tsx"), "utf8"),
    { filename: "nested-conditional-capture.tsx" },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
    result.code,
  );

  const window = new Window();

  const target = window.document.createElement("div") as unknown as Element;

  const application = mount(target, generated.default, {});

  await application.settled();

  expect(target.querySelector('[data-group="g"] [data-item="i"] b')?.textContent).toBe("inner");

  application.dispose();

  window.close();
});

test("same-session render pairs retain positioned Feed calls and exclude ordinary Feed views, mutations, and lookalikes", async () => {
  const apiFilename = "conditional-capture-api.ts";
  const pageFilename = "conditional-capture-source.tsx";
  const apiSource = [
    'import { createGraph, createMutation, createQuery, createPositionedStream, createStream, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    "const message = createQuery({",
    '  name: "message",',
    "  key: (id: string) => id,",
    "  fetch: (id, { abortSignal }) => {",
    "    void abortSignal;",
    "    return Promise.resolve({ message: id });",
    "  },",
    "});",
    'const status = createQuery<void, { ready: boolean }, "status">({',
    '  name: "status",',
    '  key: (_input: void) => "status",',
    "  fetch: (_input: void, { abortSignal }) => {",
    "    void abortSignal;",
    "    return Promise.resolve({ ready: true });",
    "  },",
    "});",
    'const save = createMutation({ name: "save", run: (id: string) => Promise.resolve(id), affects: [] });',
    "const events = createPositionedStream({",
    '  name: "events",',
    "  key: (channel: string) => channel,",
    "  source: {",
    "    async *open(_channel: string, _options) { yield { position: 1, value: { value: 1 } }; },",
    "    acquireReader: ({ input, signal }) => Promise.resolve({ reader: { input, signal } }),",
    "    validateReader: (_input, _reader, _after, _checkpoint, _seed) => true,",
    "    isReaderCurrent: (_input, _reader, _after, _seed) => true,",
    "    acknowledge: (_input, _reader, _receipt) => {},",
    "    releaseReader: (_input, _reader) => {},",
    "  },",
    "});",
    'const ordinary = createStream({ name: "ordinary", key: (channel: string) => channel, async *open(channel) { yield { value: channel }; } });',
    'const contract = defineContract({ namespace: "conditional-capture-source", operations: { message, status, save, events, ordinary } });',
    "const graph = createGraph({ contract });",
    "export const api = withAeolia(graph, contract);",
    "const wrapper: typeof withAeolia = (g, c) => withAeolia(g, c);",
    "export const wrapped = wrapper(graph, contract);",
  ].join("\n");
  const pageSource = [
    'import * as client from "hesperia/client";',
    'import { api, wrapped } from "./conditional-capture-api";',
    "export async function App() {",
    "  const count = client.state(2);",
    "  const doubled = client.derived(() => count() * 2);",
    '  const message = await api.message("checked-source-use");',
    '  const oneArgMessage = await api.message("one-arg");',
    '  const twoArgMessage = await api.message("two-arg", {});',
    "  const status = await api.status();",
    '  const makeFeedArguments = () => ["room", {}] as const;',
    '  const makeFeedPolicy = () => ({ kind: "accumulate" as const, max: 4 });',
    '  const makeNestedFeedArguments = () => ["nested-room", {}] as const;',
    "  const directFeed = api.events(...makeFeedArguments());",
    "  const createEvents = api.events;",
    "  const aliasedFeed = createEvents(...makeFeedArguments());",
    "  const receiver = { get events() { return api.events; } };",
    "  const receiverFeed = receiver.events(...makeFeedArguments());",
    "  const history = directFeed.project(makeFeedPolicy());",
    '  const total = aliasedFeed.project({ kind: "reduce", initial: 0, step: (sum, item) => sum + item.value });',
    "  const getFeed = () => directFeed;",
    "  const projected = getFeed().project(makeFeedPolicy());",
    "  const nestedHistory = api.events(...makeNestedFeedArguments()).project(makeFeedPolicy());",
    "  const optionalApi = [undefined, api][0];",
    "  const optionalFeed = optionalApi?.events(...makeFeedArguments());",
    '  const feedLookalike = { events: (input: string) => input, project: (policy: { kind: "accumulate"; max: number }) => policy };',
    '  const lookalikeFeed = feedLookalike.events("lookalike");',
    '  const lookalikeProjection = feedLookalike.project({ kind: "accumulate", max: 1 });',
    "  void receiverFeed;",
    "  void projected;",
    "  void optionalFeed;",
    "  void lookalikeFeed;",
    "  void lookalikeProjection;",
    '  const ordinaryView = api.ordinary("ordinary-room");',
    "  const ordinaryProjection = ordinaryView.project(makeFeedPolicy());",
    "  const disguisedApi = { events: (channel: string) => api.ordinary(channel) };",
    '  const disguisedView = disguisedApi.events("disguised-room");',
    "  const disguisedProjection = disguisedView.project(makeFeedPolicy());",
    '  const wrappedView = wrapped.events("wrapped-room");',
    "  const wrappedProjection = wrappedView.project(makeFeedPolicy());",
    "  void wrappedProjection;",
    "  void ordinaryView;",
    "  void ordinaryProjection;",
    "  void disguisedView;",
    "  void disguisedProjection;",
    "  const mutation = api.save();",
    "  void mutation;",
    "  const lookalike = { message: (id: string) => id };",
    '  const lookalikeResult = lookalike.message("checked-source-use");',
    "  void lookalikeResult;",
    "  return <button>{doubled()}:{message().message}:{oneArgMessage().message}:{twoArgMessage().message}:{status().ready}:{history.value().length}:{total.value()}:{nestedHistory.value().length}</button>;",
    "}",
  ].join("\n");
  const session = await openCheckingProject(
    [
      { filename: apiFilename, source: apiSource },
      { filename: pageFilename, source: pageSource },
    ],
    { root: resolve(import.meta.dir, "../..") },
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity: "conditional-capture-source-pair",
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity: "conditional-capture-source-pair",
    });
    const pair = checkedRenderPair(server, resume);

    expect(pair).toBeDefined();

    if (!pair) throw new Error("The same checked source session did not produce a render pair");

    const page = pair.modules.find((module) => module.filename === pageFilename);
    const apiModule = pair.modules.find((module) => module.filename === apiFilename);
    const component = page?.renderPlan.components.find((item) => item.name === "App");

    expect(page).toBeDefined();
    expect(apiModule).toBeDefined();
    expect(component).toBeDefined();

    const uses = authoredSourceUses(
      session,
      pageFilename,
      pageSource,
      component?.continuations.flatMap((continuation) => continuation.sourceUses) ?? [],
    );
    const pageSourceUses = authoredSourceUses(
      session,
      pageFilename,
      pageSource,
      page?.renderPlan.sourceUses ?? [],
    );
    const state = uses.find((use) => use.kind === "state");
    const derived = uses.find((use) => use.kind === "derived");
    const queryUses = uses.filter((use) => use.kind === "query");
    const query = queryUses.find(
      (use) => use.span.start === pageSource.indexOf('api.message("checked-source-use")'),
    );
    const graph = apiModule?.renderPlan.sourceUses.find((use) => use.kind === "graph");
    const queryTexts = [
      'api.message("checked-source-use")',
      'api.message("one-arg")',
      'api.message("two-arg", {})',
      "api.status()",
    ];
    const mutationStart = pageSource.indexOf("api.save()");
    const lookalikeStart = pageSource.indexOf('lookalike.message("checked-source-use")');

    if (mutationStart < 0 || lookalikeStart < 0)
      throw new Error("The Query negative-control expressions are absent from the authored source");

    const feedCalls = [
      "api.events(...makeFeedArguments())",
      "createEvents(...makeFeedArguments())",
      "receiver.events(...makeFeedArguments())",
      "directFeed.project(makeFeedPolicy())",
      'aliasedFeed.project({ kind: "reduce", initial: 0, step: (sum, item) => sum + item.value })',
      "getFeed().project(makeFeedPolicy())",
      "api.events(...makeNestedFeedArguments())",
      "api.events(...makeNestedFeedArguments()).project(makeFeedPolicy())",
    ];
    const feedUseEntries = pageSourceUses.filter((use) => use.kind === "feed");
    const optionalFeedText = "optionalApi?.events(...makeFeedArguments())";
    const optionalFeedStart = pageSource.indexOf(optionalFeedText);

    if (optionalFeedStart < 0)
      throw new Error("The optional Feed negative control is absent from its source fixture");

    expect(pageSourceUses.some((use) => use.span.start === optionalFeedStart)).toBe(false);
    const lookalikeFeedStart = pageSource.indexOf('feedLookalike.events("lookalike")');
    const lookalikeProjectionStart = pageSource.indexOf(
      'feedLookalike.project({ kind: "accumulate", max: 1 })',
    );

    if (lookalikeFeedStart < 0 || lookalikeProjectionStart < 0)
      throw new Error("The Feed lookalike negative controls are absent from the authored source");

    expect(state?.component).toBe(component?.id);
    expect(derived?.component).toBe(component?.id);
    expect(query).toMatchObject({
      component: component?.id,
      kind: "query",
      span: {
        start: pageSource.indexOf(queryTexts[0]!),
        end: pageSource.indexOf(queryTexts[0]!) + queryTexts[0]!.length,
      },
    });
    expect(queryUses).toHaveLength(4);

    for (const text of queryTexts) {
      const start = pageSource.indexOf(text);

      expect(
        queryUses.some((use) => use.span.start === start && use.span.end === start + text.length),
      ).toBe(true);
    }

    expect(
      uses
        .filter((use) => use.kind !== "feed")
        .map((use) => use.kind)
        .sort(),
    ).toStrictEqual(["derived", "query", "query", "query", "query", "state"]);
    expect(pageSourceUses.some((use) => use.span.start === mutationStart)).toBe(false);
    const ordinaryStart = pageSource.indexOf('api.ordinary("ordinary-room")');
    const ordinaryProjectStart = pageSource.indexOf("ordinaryView.project(makeFeedPolicy())");
    const disguisedStart = pageSource.indexOf('disguisedApi.events("disguised-room")');
    const disguisedProjectStart = pageSource.indexOf("disguisedView.project(makeFeedPolicy())");
    const wrappedStart = pageSource.indexOf('wrapped.events("wrapped-room")');
    const wrappedProjectStart = pageSource.indexOf("wrappedView.project(makeFeedPolicy())");

    if (
      [
        ordinaryStart,
        ordinaryProjectStart,
        disguisedStart,
        disguisedProjectStart,
        wrappedStart,
        wrappedProjectStart,
      ].some((start) => start < 0)
    )
      throw new Error("The ordinary Feed negative controls are absent from the authored source");

    expect(pageSourceUses.some((use) => use.span.start === ordinaryStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === ordinaryProjectStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === disguisedStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === disguisedProjectStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === lookalikeStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === wrappedStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === wrappedProjectStart)).toBe(false);
    expect(feedUseEntries).toHaveLength(feedCalls.length);

    for (const text of feedCalls) {
      const start = pageSource.indexOf(text);

      expect(
        feedUseEntries.filter(
          (use) => use.span.start === start && use.span.end === start + text.length,
        ),
      ).toHaveLength(1);
    }

    expect(pageSourceUses.some((use) => use.span.start === lookalikeFeedStart)).toBe(false);
    expect(pageSourceUses.some((use) => use.span.start === lookalikeProjectionStart)).toBe(false);
    expect(graph).toMatchObject({ kind: "graph" });
    expect(graph?.component).toBeUndefined();
    const resumeModules = resume.modules;

    if (!resumeModules) throw new Error("The resume emission did not include its module map");

    const resumedPage = resumeModules.get(pageFilename);
    const resumedApiModule = resumeModules.get(apiFilename);

    if (!resumedPage || !resumedApiModule)
      throw new Error("The resume emission did not include the checked page and API modules");

    const resumedPageRenderPlan = resumedPage.renderPlan;
    const resumedApiRenderPlan = resumedApiModule.renderPlan;

    if (!resumedPageRenderPlan || !resumedApiRenderPlan)
      throw new Error("The resume emission did not include the checked page and API render plans");

    expect(page?.renderPlan.sourceUses).toStrictEqual(resumedPageRenderPlan.sourceUses);
    expect(apiModule?.renderPlan.sourceUses).toStrictEqual(resumedApiRenderPlan.sourceUses);
  } finally {
    await session.dispose();
  }
});

test("generated resumption shares each dormant Mutation between its handler and reactive reads", async () => {
  const filename = "app.tsx";
  const apiFilename = "dormant-mutation-api.ts";
  const renderIdentity = "dormant-mutation";
  const apiSource = [
    'import { createGraph, createMutation, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    "export const starts: string[] = [];",
    "export const started = Promise.withResolvers<void>();",
    "export const release = Promise.withResolvers<string>();",
    "export const completed = Promise.withResolvers<void>();",
    "const save = createMutation({",
    '  name: "save",',
    "  run: (input: string) => {",
    "    starts.push(input);",
    "    started.resolve();",
    "    return release.promise;",
    "  },",
    "  affects: [],",
    "});",
    'const contract = defineContract({ namespace: "dormant-mutation", operations: { save } });',
    "export const graph = createGraph({ contract });",
    "export const api = withAeolia(graph, contract);",
  ].join("\n");
  const source = [
    'import { api, completed } from "./dormant-mutation-api";',
    "export let componentRuns = 0;",
    "export default function App() {",
    "  componentRuns++;",
    "  const first = api.save();",
    "  const second = api.save();",
    "  return <html><head></head><body>",
    '    <output id="first-status">{first.status()}</output>',
    '    <output id="first-value">{first.value() ?? "unset"}</output>',
    '    <output id="second-status">{second.status()}</output>',
    '    <button id="save" on:click={async () => { await first.run("client"); completed.resolve(); }}>Save</button>',
    "  </body></html>;",
    "}",
  ].join("\n");
  const root = resolve(import.meta.dir, "../..");
  const generatedRoot = join(root, ".hesperia");

  await mkdir(generatedRoot, { recursive: true });
  const directory = await mkdtemp(join(generatedRoot, "dormant-mutation-"));
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let application: Awaited<ReturnType<typeof resumeServerTree>> | undefined;
  const window = new Window();
  const rejected = new Window();

  try {
    session = await openCheckingProject(
      [
        { filename, source },
        { filename: apiFilename, source: apiSource },
      ],
      { root, documentShell: true },
    );

    expect(session.result.diagnostics).toStrictEqual([]);
    const server = emitCheckingSession(session, { renderTarget: "server", renderIdentity });
    const resume = emitCheckingSession(session, { renderTarget: "resume", renderIdentity });
    const pair = checkedRenderPair(server, resume);
    const page = pair?.modules.find((module) => module.filename === filename);
    const plan = page?.renderPlan.components.find((item) => item.name === "App");
    const descriptorName = resume.modules.get(filename)?.resumeExports?.descriptors;

    if (!plan || !descriptorName)
      throw new Error("The dormant Mutation page has no exact checked pair");

    const captures = plan.continuations
      .flatMap((item) => item.captures)
      .filter((capture) => capture.mutationTask);

    expect(captures.map((capture) => capture.name).sort()).toStrictEqual(["first", "second"]);
    expect(new Set(captures.map((capture) => capture.mutationTask!.useId)).size).toBe(2);
    expect(captures.map((capture) => capture.mutationTask!.memberName)).toStrictEqual([
      "save",
      "save",
    ]);
    const loadPair = async (target: "server" | "resume", result: typeof server) => {
      const api = result.modules.get(apiFilename);
      const page = result.modules.get(filename);

      if (!api || !page) throw new Error("The dormant Mutation pair did not emit its inputs");

      const output = join(directory, target);

      await mkdir(output);
      await writeFile(join(output, apiFilename), api.code);
      await writeFile(join(output, filename + ".mjs"), page.code);

      return {
        api: (await import(pathToFileURL(join(output, apiFilename)).href)) as {
          starts: string[];
          started: PromiseWithResolvers<void>;
          completed: PromiseWithResolvers<void>;
          release: PromiseWithResolvers<string>;
        },
        page: (await import(pathToFileURL(join(output, filename + ".mjs")).href)) as Record<
          string,
          unknown
        > & {
          default: Component<Record<string, never>>;
          componentRuns: number;
        },
      };
    };
    const sender = await loadPair("server", server);
    const receiver = await loadPair("resume", resume);
    const descriptors = receiver.page[descriptorName];

    if (!Array.isArray(descriptors)) throw new Error("The Mutation receiver lost its descriptors");

    const dataBinding = () => ({
      application: createDataApplication(),
      security: () => ({ kind: "none" as const }),
    });
    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      maxBoundaryCount: nativeProgressivePolicyV1.maxBoundaryCount,
      dataBinding: dataBinding(),
      render: (lifetime) => renderServerComponent(lifetime, sender.page.default, {}),
    });

    window.document.write(rendered.html);
    const target = window.document.documentElement;
    const carrier = window.document.createElement("template");

    carrier.innerHTML = rendered.resumeCarrier;
    const packet = carrier.content.querySelector("script[data-hesperia-resume]")?.textContent;

    if (!target || !packet) throw new Error("The Mutation document is missing its resume carrier");

    const snapshot = JSON.parse(packet) as Parameters<typeof resumeServerTree>[1];
    const options = { dataBinding: dataBinding() };
    const firstStatus = target.querySelector("#first-status");

    expect(snapshot.graph.requiredTransfer).toBeUndefined();
    expect(firstStatus?.textContent).toBe("idle");
    expect(sender.page.componentRuns).toBe(1);
    expect(sender.api.starts).toStrictEqual([]);

    application = await resumeServerTree(
      target as unknown as Element,
      snapshot,
      descriptors,
      options,
    );
    await application.settled();

    expect(receiver.page.componentRuns).toBe(0);
    expect(receiver.api.starts).toStrictEqual([]);
    expect(target.querySelector("#first-status")).toBe(firstStatus);

    const button = target.querySelector("#save") as unknown as HTMLButtonElement;

    button.click();
    await receiver.api.started.promise;
    await application.settled();

    expect(firstStatus?.textContent).toBe("pending");
    expect(target.querySelector("#second-status")?.textContent).toBe("idle");

    receiver.api.release.resolve("saved");
    await receiver.api.completed.promise;
    await application.settled();

    expect(firstStatus?.textContent).toBe("success");
    expect(target.querySelector("#first-value")?.textContent).toBe("saved");
    expect(target.querySelector("#second-status")?.textContent).toBe("idle");
    expect(receiver.api.starts).toStrictEqual(["client"]);
    expect(sender.api.starts).toStrictEqual([]);

    const cloned = structuredClone(snapshot);
    const objects = [...cloned.graph.objects];
    const mutationRow = objects.find(
      (entry) =>
        entry.type === "object" &&
        entry.properties.some((property) => property.key === "useId") &&
        entry.properties.some((property) => property.key === "ownerId") &&
        entry.properties.some((property) => property.key === "componentId"),
    );

    if (mutationRow?.type !== "object") throw new Error("Missing a checked Mutation capture row");

    const properties = mutationRow.properties.map((property) => {
      if (property.key === "ownerId") return { ...property, value: "foreign-mutation-owner" };

      return property;
    });

    objects[objects.indexOf(mutationRow)] = { ...mutationRow, properties };
    const wrongOwner = { ...cloned, graph: { ...cloned.graph, objects } };

    rejected.document.write(rendered.html);
    const foreignTarget = rejected.document.documentElement as unknown as Element;

    let receiverFault: unknown;

    try {
      const invalid = await resumeServerTree(foreignTarget, wrongOwner, descriptors, {
        dataBinding: dataBinding(),
      });

      await invalid.dispose();
    } catch (cause) {
      receiverFault = cause;
    }

    expect(ordinaryStructuredErrorMessages(receiverFault, "resume-source")).toContain(
      "A Mutation capture has no exact checked receiver",
    );
    expect(foreignTarget.querySelector("#first-status")?.textContent).toBe("idle");

    await application.dispose();
    application = undefined;

    button.click();
    expect(receiver.api.starts).toStrictEqual(["client"]);
  } finally {
    try {
      await application?.dispose();
    } finally {
      await session?.dispose();

      window.close();
      rejected.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
}, 45_000);

test("generated server captures resume called sources without evaluating skipped arguments", async () => {
  const filename = "conditional-source-branch.tsx";
  const firstSourceUses = [
    { expression: 'client.state(createSource("first-called-a"))' },
    { expression: 'client.state(createSource("first-called-b"))' },
    { expression: 'client.state(createSource("first-skipped-a"))' },
    { expression: 'client.state(createSource("first-skipped-b"))' },
  ] as const;
  const secondSourceUses = [
    { expression: 'client.state(createSource("second-called-a"))' },
    { expression: 'client.state(createSource("second-called-b"))' },
    { expression: 'client.state(createSource("second-skipped-a"))' },
    { expression: 'client.state(createSource("second-skipped-b"))' },
  ] as const;
  const source = [
    'import * as client from "hesperia/client";',
    'import type { Component } from "hesperia";',
    "type Consumer = (retained: number, first: unknown, second: unknown) => null;",
    "export const initializationLog: string[] = [];",
    "export const consumedValues: number[] = [];",
    "const createSource = (label: string): string => { initializationLog.push(label); return label; };",
    "const consume: Consumer = (retained, first, second) => { void first; void second; consumedValues.push(retained); return null; };",
    "const selectConsumer = (called: boolean): Consumer | undefined => called ? consume : undefined;",
    "export function App(props: Component.Props<{ second: boolean }>) {",
    "  const retained = 73;",
    '  if (!props.second()) return selectConsumer(true)?.(retained, client.state(createSource("first-called-a")), client.state(createSource("first-called-b"))) ?? selectConsumer(false)?.(retained, client.state(createSource("first-skipped-a")), client.state(createSource("first-skipped-b"))) ?? null;',
    '  return selectConsumer(true)?.(retained, client.state(createSource("second-called-a")), client.state(createSource("second-called-b"))) ?? selectConsumer(false)?.(retained, client.state(createSource("second-skipped-a")), client.state(createSource("second-skipped-b"))) ?? null;',
    "}",
  ].join("\n");
  const branchCases = [
    {
      second: false,
      sourceUses: firstSourceUses,
      initialized: ["first-called-a", "first-called-b"],
    },
    {
      second: true,
      sourceUses: secondSourceUses,
      initialized: ["second-called-a", "second-called-b"],
    },
  ];
  const session = await openCheckingProject([{ filename, source }], {
    root: resolve(import.meta.dir, "../.."),
  });
  const lifetimes: ReturnType<typeof acquireServerRenderSessionLifetime>[] = [];
  const serverSessions: ReturnType<
    ReturnType<typeof acquireServerRenderSessionLifetime>["create"]
  >[] = [];
  const applications: ReturnType<typeof resumeServerTreeSync>[] = [];
  const windows: Window[] = [];
  let primaryError: unknown;
  let hasPrimaryError = false;
  const cleanupErrors: unknown[] = [];

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity: "conditional-source-branch-capture",
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity: "conditional-source-branch-capture",
    });
    const pair = checkedRenderPair(server, resume);

    if (!pair) throw new Error("The same checked source session did not produce a render pair");

    const pairModule = pair.modules.find((module) => module.filename === filename);
    const serverResult = server.modules.get(filename);
    const resumeResult = resume.modules.get(filename);
    const component = pairModule?.renderPlan.components.find((item) => item.name === "App");

    if (!pairModule || !serverResult || !resumeResult || !component)
      throw new Error("The checked pair did not retain its actual App module and emissions");

    expect(pairModule.renderPlan.exports).toContainEqual({
      exported: "App",
      componentId: component.id,
    });
    const serverComponent = pairModule.server.renderPlan.components.find(
      (item) => item.id === component.id,
    );
    const resumeComponent = pairModule.resume.renderPlan.components.find(
      (item) => item.id === component.id,
    );

    if (!serverComponent || !resumeComponent)
      throw new Error("The actual server and resume emissions omitted App");

    expect(serverComponent.continuations).toStrictEqual(resumeComponent.continuations);

    const branchPlans = branchCases.map((branch) => {
      const sourceStarts = branch.sourceUses.map(({ expression }) => ({
        expression,
        start: source.indexOf(expression),
      }));

      expect(sourceStarts.every(({ start }) => start >= 0)).toBe(true);

      if (sourceStarts.some(({ start }) => start < 0))
        throw new Error("A fixture source-use expression is absent from its authored source");

      const authoredContinuations = component.continuations.map((continuation) => ({
        ...continuation,
        sourceUses: authoredSourceUses(session, filename, source, continuation.sourceUses),
      }));
      const continuations = authoredContinuations.filter((continuation) =>
        sourceStarts.every(({ expression, start }) =>
          continuation.sourceUses.some(
            (use) =>
              use.kind === "state" &&
              !("resolution" in use) &&
              use.span.start === start &&
              use.span.end === start + expression.length,
          ),
        ),
      );

      expect(continuations).toHaveLength(1);

      const continuation = continuations[0]!;

      for (const { expression, start } of sourceStarts) {
        const matches = continuation.sourceUses.filter(
          (use) => use.span.start === start && use.span.end === start + expression.length,
        );

        expect(matches).toHaveLength(1);
        expect(matches[0]?.kind).toBe("state");
        expect(matches[0] && "resolution" in matches[0]).toBe(false);
      }

      const retainedCapture = continuation.captures.find(
        (capture) => capture.name === "retained" && capture.kind === "value",
      );

      expect(retainedCapture).toBeDefined();

      if (!retainedCapture)
        throw new Error("The checked continuation did not retain its ordinary value capture");

      return { branch, continuation };
    });

    expect(new Set(branchPlans.map(({ continuation }) => continuation.id)).size).toBe(2);

    const descriptorName = resumeResult.resumeExports?.descriptors;

    if (!descriptorName)
      throw new Error("The generated resume emission has no descriptor export name");

    const generatedServer = await importGenerated<{
      App: Component<{ second: boolean }>;
      initializationLog: string[];
      consumedValues: number[];
    }>(serverResult.code);
    const generatedResume = await importGenerated<
      Record<string, unknown> & { initializationLog: string[]; consumedValues: number[] }
    >(resumeResult.code);
    const descriptorValue = generatedResume[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The actual resume descriptor export is not an array");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];

    expect(descriptors.some((descriptor) => descriptor.componentId === component.id)).toBe(true);

    for (const { branch } of branchPlans) {
      generatedServer.initializationLog.length = 0;
      generatedServer.consumedValues.length = 0;
      generatedResume.initializationLog.length = 0;
      generatedResume.consumedValues.length = 0;

      const lifetime = acquireServerRenderSessionLifetime();

      lifetimes.push(lifetime);

      const serverSession = lifetime.create("conditional-source-branch:" + String(branch.second));

      serverSessions.push(serverSession);

      const serverOutput = await renderServerComponent(serverSession, generatedServer.App, {
        second: branch.second,
      });

      expect(serverOutput).toBeNull();

      const snapshot = serverSession.captureSync();

      expect(generatedServer.initializationLog).toStrictEqual(branch.initialized);
      expect(generatedServer.consumedValues).toStrictEqual([73]);

      const window = new Window();

      windows.push(window);

      const target = window.document.body as unknown as Element;
      const application = resumeServerTreeSync(target, snapshot, descriptors);

      applications.push(application);

      await application.settled();

      expect(target.childNodes).toHaveLength(0);
      expect(generatedResume.initializationLog).toStrictEqual([]);
      expect(generatedResume.consumedValues).toStrictEqual([73]);
    }
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  } finally {
    for (const application of applications.reverse()) {
      try {
        await application.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const window of windows.reverse()) {
      try {
        window.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const serverSession of serverSessions.reverse()) {
      try {
        await serverSession.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const lifetime of lifetimes.reverse()) {
      try {
        await lifetime.retire();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    try {
      await session.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length > 0)
      throw new AggregateError(
        [primaryError, ...cleanupErrors],
        "Test failed and cleanup also failed",
        { cause: primaryError },
      );

    throw primaryError;
  }

  if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, "Test cleanup failed");
});

test("a checked rendered array requires its declaration, ordered claims and active record", async () => {
  const filename = "shared-array.tsx";
  const source = await readFile(
    join(
      import.meta.dir,
      "../tooling/fixtures/applications/buffered-shared-array/src/routes/shared-array/+page.tsx",
    ),
    "utf8",
  );
  const session = await openCheckingProject([{ filename, source }], {
    root: resolve(import.meta.dir, "../.."),
  });

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const renderIdentity = "buffered-rendered-array";
    const server = emitCheckingSession(session, { renderTarget: "server", renderIdentity });
    const resume = emitCheckingSession(session, { renderTarget: "resume", renderIdentity });
    const pair = checkedRenderPair(server, resume);
    const component = pair?.modules
      .find((item) => item.filename === filename)
      ?.renderPlan.components.find((item) => item.name === "Page");
    const serverModule = server.modules.get(filename);
    const resumeModule = resume.modules.get(filename);
    const name = resumeModule?.resumeExports?.descriptors;

    if (!component || !serverModule || !resumeModule || !name)
      throw new Error("The checked Page has no paired emissions");

    const generated = await importGenerated<{ default: Component<Record<string, never>> }>(
      serverModule.code,
    );
    const receiver = await importGenerated<Record<string, ComponentResumeDescriptor[]>>(
      resumeModule.code,
    );
    const descriptor = receiver[name]?.find((item) => item.componentId === component.id);

    if (!descriptor?.definition) throw new Error("The generated Page lost its declaration");

    const { definition, ...detached } = descriptor;

    expect(componentResumeDescriptor(definition).resume).toBe(descriptor.resume);

    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "fragment",
      render: (lifetime) => renderServerComponent(lifetime, generated.default, {}),
    });
    const entry = import.meta.resolve("hesperia/runtime");
    const { prepareResumeTree } = (await import(
      new URL("resume.js", entry).href
    )) as typeof import("../../packages/hesperia/dist/runtime/resume.js");

    const rows = component.continuations.flatMap((item) =>
      item.captures.flatMap((capture) =>
        capture.renderedArrayAlias
          ? [{ continuationId: item.id, captureId: capture.id, ...capture.renderedArrayAlias }]
          : [],
      ),
    );

    expect(rows).toHaveLength(1);
    const copy = defineComponent(
      () => {
        throw new Error("The lookalike factory must not run");
      },
      {
        id: descriptor.componentId,
        resume: descriptor.resume,
        ...(descriptor.sourceUses ? { sourceUses: descriptor.sourceUses } : {}),
        renderedArrayAliases: rows,
      },
    );
    const lookalike = componentResumeDescriptor(copy);

    expect(lookalike.definition).not.toBe(definition);
    expect(lookalike.componentId).toBe(descriptor.componentId);
    expect(lookalike.resume).toBe(descriptor.resume);
    expect(lookalike.sourceUses).toBe(descriptor.sourceUses);

    for (const mode of ["detached", "lookalike", "reversed", "original"]) {
      const window = new Window();

      try {
        const target = window.document.body as unknown as Element;

        target.innerHTML = rendered.html;
        const carrier = window.document.createElement("template");

        carrier.innerHTML = rendered.resumeCarrier;
        const data = carrier.content.querySelector("script[data-hesperia-resume]")?.textContent;
        const first = target.querySelector("#shared-array-first");
        const second = target.querySelector("#shared-array-second");

        if (!data || !first || !second) throw new Error("Missing buffered array or elements");

        const snapshot = JSON.parse(data) as Parameters<typeof resumeServerTree>[1];
        const prepared = prepareResumeTree(target, snapshot, [
          mode === "detached" ? detached : mode === "lookalike" ? lookalike : descriptor,
        ]);

        try {
          const record = prepared.records.find((item) => item.componentId === component.id);
          const owner = record && prepared.owners.get(record.owner);
          const continuation = component.continuations.find(
            (item) => item.id === record?.continuationId,
          );
          const capture = continuation?.captures.find((item) => item.name === "alias");

          if (!record || !owner || !capture?.renderedArrayAlias)
            throw new Error("The live Page does not own the checked alias");

          const occurrences = capture.renderedArrayAlias.elementOccurrences;
          const value = readResumeCapture(owner, record, capture.id);

          if (!Array.isArray(value)) throw new Error("The captured alias is not an array");

          expect(value).toHaveLength(2);
          expect(value[0]).toBe(first);
          expect(value[1]).toBe(second);

          const assertOriginalNodes = () => {
            expect(target.querySelector("#shared-array-first")).toBe(first);
            expect(target.querySelector("#shared-array-second")).toBe(second);
          };

          if (mode === "detached") {
            expect(() => prepared.activate()).toThrow(
              "A rendered array has no exact active capture and continuation",
            );
          } else if (mode === "lookalike") {
            expect(() => prepared.activate()).toThrow(
              "A rendered array belongs to a different compiled declaration",
            );
          } else if (mode === "reversed") {
            value.reverse();
            expect(() => prepared.activate()).toThrow(
              "A rendered array does not contain its exact claimed elements",
            );
          } else {
            prepared.activate();
            const replay = () =>
              rejoinCapturedRenderedArray(
                owner,
                record,
                record.continuationId,
                capture.id,
                definition,
                value,
                [first, second],
                occurrences,
              );

            expect(replay).toThrow("A rendered array has no exact active capture and continuation");
            assertOriginalNodes();
            await prepared.root.owner.dispose();
            expect(replay).toThrow("is no longer active");
          }

          if (mode !== "original") assertOriginalNodes();
        } finally {
          await prepared.root.owner.dispose();
        }
      } finally {
        window.close();
      }
    }
  } finally {
    await session.dispose();
  }
});

test("ordinary metadata resume updates repeated readers and preserves head nodes", async () => {
  const filename = "app.tsx";
  const renderIdentity = "ordinary-buffered-metadata-resume";
  const source = [
    'import * as client from "hesperia/client";',
    'import { metadata as registerMetadata } from "hesperia/client";',
    'import type { Component } from "hesperia";',
    "",
    "export let componentRuns = 0;",
    "export let fixedArgumentEvents: string[] = [];",
    "export let readerEvents: string[] = [];",
    "export let derivedEvents: string[] = [];",
    "",
    "export default function App(props: Component.Props<{ includeConditionalMetadata: boolean }>) {",
    "  componentRuns++;",
    "",
    '  const shared = client.state("initial");',
    "  const registerActivation = (activation: string) => {",
    "    const derived = client.derived(() => {",
    '      derivedEvents.push("derived:" + activation + ":" + shared());',
    '      return "derived-" + activation + "-" + shared();',
    "    });",
    "    const fixedRow = {",
    '      name: "fixed-snapshot-" + activation,',
    '      content: activation + "-registered",',
    "    };",
    "    const fixedInput = { meta: [fixedRow] };",
    "",
    '    client.metadata((fixedArgumentEvents.push("fixed:" + activation), fixedInput));',
    '    fixedRow.content = activation + "-mutated";',
    "",
    "    registerMetadata(() => {",
    '      readerEvents.push("reader:" + activation);',
    "",
    '      return activation === "first"',
    '        ? { title: "reader-first-" + derived() }',
    '        : { link: [{ rel: "alternate", href: "/reader-second-" + derived() }] };',
    "    });",
    "  };",
    "",
    '  registerActivation("first");',
    '  registerActivation("second");',
    "",
    "  if (props.includeConditionalMetadata()) {",
    "    client.metadata(() => {",
    '      readerEvents.push("reader:conditional");',
    '      return { meta: [{ name: "conditional-metadata", content: "present" }] };',
    "    });",
    "  }",
    "",
    "  return (",
    "    <html>",
    "      <head>",
    '        <title id="ordinary-metadata-title">Authored metadata baseline</title>',
    "        <meta",
    '          id="ordinary-metadata-literal"',
    '          name="ordinary-metadata-literal"',
    '          content="preserved"',
    "        />",
    "      </head>",
    "      <body>",
    '        <main id="ordinary-metadata-app">',
    "          <button",
    '            id="ordinary-metadata-update"',
    '            on:click={() => shared.set("updated")}',
    "          >",
    "            Update metadata",
    "          </button>",
    '          <output id="ordinary-metadata-state">{shared()}</output>',
    "        </main>",
    "      </body>",
    "    </html>",
    "  );",
    "}",
  ].join("\n");
  const session = await openCheckingProject([{ filename, source }], {
    root: resolve(import.meta.dir, "../.."),
    documentShell: true,
  });
  const windows: Window[] = [];
  const applications: Awaited<ReturnType<typeof resumeServerTree>>[] = [];
  let primaryError: unknown;
  let hasPrimaryError = false;
  const cleanupErrors: unknown[] = [];

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity,
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity,
    });
    const pair = checkedRenderPair(server, resume);

    if (!pair) throw new Error("The checked ordinary source did not produce a server/resume pair");

    const pairModule = pair.modules.find((module) => module.filename === filename);
    const appPlan = pairModule?.renderPlan.components.find((item) => item.name === "App");
    const derivedCallStart = source.indexOf("client.derived");

    if (!pairModule || !appPlan || derivedCallStart < 0)
      throw new Error("The paired render plan omitted the authored Derived callsite");

    const derivedUses = authoredSourceUses(
      session,
      filename,
      source,
      pairModule.renderPlan.sourceUses,
    ).filter(
      (use) =>
        use.kind === "derived" &&
        use.component === appPlan.id &&
        use.span.start === derivedCallStart,
    );

    expect(derivedUses).toHaveLength(1);

    if (derivedUses.length !== 1)
      throw new Error("The authored client.derived call has no unique checked source-use identity");

    const derivedUse = derivedUses[0]!;

    const serverResult = server.modules.get(filename);
    const resumeResult = resume.modules.get(filename);
    const descriptorName = resumeResult?.resumeExports?.descriptors;

    if (!serverResult || !resumeResult || !descriptorName)
      throw new Error("The ordinary metadata source omitted its generated server or resume module");

    const generatedServer = await importGenerated<{
      default: Component<{ includeConditionalMetadata: boolean }>;
      componentRuns: number;
      fixedArgumentEvents: string[];
      readerEvents: string[];
      derivedEvents: string[];
    }>(serverResult.code);
    const generatedResume = await importGenerated<
      Record<string, unknown> & {
        componentRuns: number;
        fixedArgumentEvents: string[];
        readerEvents: string[];
        derivedEvents: string[];
      }
    >(resumeResult.code);
    const descriptorValue = generatedResume[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The ordinary generated resume descriptor export is not an array");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];

    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      render(session) {
        return renderServerComponent(session, generatedServer.default, {
          includeConditionalMetadata: false,
        });
      },
    });

    expect(generatedServer.componentRuns).toBe(1);
    expect(generatedServer.fixedArgumentEvents).toStrictEqual(["fixed:first", "fixed:second"]);
    expect(generatedServer.readerEvents).toStrictEqual(["reader:first", "reader:second"]);
    expect(generatedServer.derivedEvents).toStrictEqual([
      "derived:first:initial",
      "derived:second:initial",
    ]);

    const window = new Window();

    windows.push(window);
    window.document.write(rendered.html);

    const document = window.document;
    const target = document.documentElement;

    if (!target) throw new Error("The buffered ordinary document has no HTML root");

    const carrierTemplate = document.createElement("template");

    carrierTemplate.innerHTML = rendered.resumeCarrier;

    const encodedSnapshot = carrierTemplate.content.querySelector(
      "script[data-hesperia-resume]",
    )?.textContent;

    if (!encodedSnapshot) throw new Error("The buffered ordinary response has no resume image");

    const snapshot = JSON.parse(encodedSnapshot) as Parameters<typeof resumeServerTree>[1];

    expect(snapshot.identity).toBe(rendered.identity);

    const nativeTransfer = snapshot.graph.requiredTransfer as
      | {
          readonly image?: {
            readonly format?: unknown;
            readonly version?: unknown;
            readonly nodes?: readonly {
              readonly slot?: unknown;
              readonly kind?: unknown;
            }[];
          };
          readonly reactive?: readonly {
            readonly slot?: unknown;
            readonly ownerId?: unknown;
            readonly useId?: unknown;
            readonly kind?: unknown;
          }[];
        }
      | undefined;
    const transferImage = nativeTransfer?.image;
    const reactiveRows = nativeTransfer?.reactive;

    if (!transferImage || !Array.isArray(transferImage.nodes) || !Array.isArray(reactiveRows))
      throw new Error("The ordinary capture omitted its actual Native image or reactive rows");

    expect(transferImage.format).toBe("aeolia-required-transfer");

    if (typeof transferImage.version !== "number")
      throw new Error("The ordinary capture omitted its actual numeric Native transfer version");

    expect([1, 2]).toContain(transferImage.version);
    expect(reactiveRows.length).toBeGreaterThan(0);
    expect(
      reactiveRows.every(
        (row) =>
          typeof row.slot === "string" &&
          row.slot.length > 0 &&
          typeof row.ownerId === "string" &&
          row.ownerId.length > 0 &&
          typeof row.useId === "string" &&
          row.useId.length > 0 &&
          (row.kind === "state" || row.kind === "derived"),
      ),
    ).toBe(true);

    const sourceRows = reactiveRows as readonly {
      readonly slot: string;
      readonly ownerId: string;
      readonly useId: string;
      readonly kind: "state" | "derived";
    }[];
    const imageNodes = transferImage.nodes;
    const stateRows = sourceRows.filter((row) => row.kind === "state");
    const derivedRows = sourceRows.filter((row) => row.kind === "derived");

    expect(stateRows.length).toBeGreaterThan(0);
    expect(derivedRows.length).toBeGreaterThan(0);
    expect(new Set(sourceRows.map((row) => row.slot)).size).toBe(sourceRows.length);
    expect(
      sourceRows.every((row) =>
        imageNodes.some(
          (node) =>
            node.slot === row.slot && node.kind === (row.kind === "state" ? "state" : "computed"),
        ),
      ),
    ).toBe(true);

    const repeatedAuthoredDerivedRows = derivedRows.filter((row) => row.useId === derivedUse.id);

    expect(repeatedAuthoredDerivedRows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(repeatedAuthoredDerivedRows.map((row) => row.ownerId)).size).toBe(1);
    expect(new Set(repeatedAuthoredDerivedRows.map((row) => row.slot)).size).toBe(
      repeatedAuthoredDerivedRows.length,
    );

    const title = document.querySelector("title");
    const fixedMeta = document.head.querySelector("meta[name=fixed-snapshot-second]");
    const readerLink = document.head.querySelector("link[rel=alternate]");
    const literalMeta = document.querySelector("#ordinary-metadata-literal");
    const sharedOutput = document.querySelector("#ordinary-metadata-state");
    const updateButton = document.querySelector("#ordinary-metadata-update");

    if (!title || !fixedMeta || !readerLink || !literalMeta || !sharedOutput || !updateButton)
      throw new Error("The buffered ordinary response omitted a head row or source-backed control");

    const titleTextAnchor = title.firstChild;

    expect(titleTextAnchor).not.toBeNull();
    expect(document.title).toBe("reader-first-derived-first-initial");
    expect(title.textContent).toBe("reader-first-derived-first-initial");
    expect(fixedMeta.getAttribute("content")).toBe("second-registered");
    expect(document.head.querySelector("meta[name=fixed-snapshot-first]")).toBeNull();
    expect(document.head.querySelectorAll("meta[name=fixed-snapshot-second]")).toHaveLength(1);
    expect(readerLink.getAttribute("href")).toBe("/reader-second-derived-second-initial");
    expect(document.head.querySelectorAll("link[rel=alternate]")).toHaveLength(1);
    expect(document.head.querySelector("meta[name=conditional-metadata]")).toBeNull();
    expect(sharedOutput.textContent).toBe("initial");

    const application = await resumeServerTree(target as unknown as Element, snapshot, descriptors);

    applications.push(application);

    await application.settled();

    expect(document.querySelector("title")).toBe(title);
    expect(document.head.querySelector("meta[name=fixed-snapshot-second]")).toBe(fixedMeta);
    expect(document.head.querySelector("link[rel=alternate]")).toBe(readerLink);
    expect(document.querySelector("#ordinary-metadata-literal")).toBe(literalMeta);
    expect(document.querySelector("#ordinary-metadata-state")).toBe(sharedOutput);
    expect(generatedResume.componentRuns).toBe(0);
    expect(generatedResume.fixedArgumentEvents).toStrictEqual([]);
    expect(generatedResume.readerEvents).toStrictEqual([]);
    expect(generatedResume.derivedEvents).toStrictEqual([]);

    (updateButton as unknown as HTMLButtonElement).click();

    await application.settled();

    expect(document.title).toBe("reader-first-derived-first-updated");
    expect(title.textContent).toBe("reader-first-derived-first-updated");
    expect(title.firstChild).toBe(titleTextAnchor);
    expect(fixedMeta.getAttribute("content")).toBe("second-registered");
    expect(document.head.querySelector("meta[name=fixed-snapshot-second]")).toBe(fixedMeta);
    expect(readerLink.getAttribute("href")).toBe("/reader-second-derived-second-updated");
    expect(document.head.querySelector("link[rel=alternate]")).toBe(readerLink);
    expect(document.head.querySelectorAll("link[rel=alternate]")).toHaveLength(1);
    expect(document.head.querySelector("meta[name=conditional-metadata]")).toBeNull();
    expect(document.head.querySelectorAll("meta[name=fixed-snapshot-second]")).toHaveLength(1);
    expect(sharedOutput.textContent).toBe("updated");
    expect(document.querySelector("#ordinary-metadata-state")).toBe(sharedOutput);
    expect(document.querySelector("#ordinary-metadata-literal")).toBe(literalMeta);
    expect(generatedResume.componentRuns).toBe(0);
    expect(generatedResume.fixedArgumentEvents).toStrictEqual([]);
    expect(generatedResume.readerEvents).toStrictEqual(["reader:first", "reader:second"]);
    expect(generatedResume.derivedEvents).toStrictEqual([
      "derived:first:updated",
      "derived:second:updated",
    ]);
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  } finally {
    for (const application of applications.reverse()) {
      try {
        await application.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const window of windows.reverse()) {
      try {
        window.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    try {
      await session.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length > 0)
      throw new AggregateError(
        [primaryError, ...cleanupErrors],
        "Test failed and cleanup also failed",
        { cause: primaryError },
      );

    throw primaryError;
  }

  if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, "Test cleanup failed");
});

test("ordinary generated metadata adopts an awaited Query without replaying it", async () => {
  const nonce = randomUUID();
  const apiFilename = `ordinary-query-api-${nonce}.ts`;
  const filename = "app.tsx";
  const renderIdentity = `ordinary-generated-query-metadata-${nonce}`;
  const apiSource = [
    'import { createGraph, createQuery, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    "",
    "export const queryKeyInputs: string[] = [];",
    "export const queryOperandInputs: string[] = [];",
    "export function recordQueryOperand(input: string): string {",
    "  queryOperandInputs.push(input);",
    "  return input;",
    "}",
    "export const queryFetchInputs: string[] = [];",
    "export const queryAbortInputs: string[] = [];",
    "export const querySettlements: string[] = [];",
    "export const queryOperations: { input: string; signal: AbortSignal; operation: Promise<{ message: string }> }[] = [];",
    "let cancelFetchStartedResolve!: () => void;",
    "export const cancelFetchStarted = new Promise<void>((resolve) => { cancelFetchStartedResolve = resolve; });",
    "const message = createQuery({",
    '  name: "ordinary-metadata-query",',
    "  key: (input: string) => {",
    "    queryKeyInputs.push(input);",
    "    return input;",
    "  },",
    "  fetch: (input: string, { abortSignal }) => {",
    "    queryFetchInputs.push(input);",
    "    let resolveOperation!: (value: { message: string }) => void;",
    "    let rejectOperation!: (reason: unknown) => void;",
    "    const operation = new Promise<{ message: string }>((resolve, reject) => {",
    "      resolveOperation = resolve;",
    "      rejectOperation = reject;",
    "    });",
    "    queryOperations.push({ input, signal: abortSignal, operation });",
    "    void operation.then(",
    '      () => querySettlements.push(input + ":fulfilled"),',
    '      () => querySettlements.push(input + ":rejected"),',
    "    );",
    '    if (input === "query-cancel") {',
    "      cancelFetchStartedResolve();",
    "      if (abortSignal.aborted) {",
    "        queryAbortInputs.push(input);",
    "        rejectOperation(abortSignal.reason);",
    "      } else {",
    '        abortSignal.addEventListener("abort", () => {',
    "          queryAbortInputs.push(input);",
    "          rejectOperation(abortSignal.reason);",
    "        }, { once: true });",
    "      }",
    "    } else {",
    "      resolveOperation({ message: input });",
    "    }",
    "    return operation;",
    "  },",
    "});",
    'const contract = defineContract({ namespace: "ordinary-metadata-query", operations: { message } });',
    "export const graph = createGraph({ contract });",
    "export const api = withAeolia(graph, contract);",
  ].join("\n");
  const queryExpression = "api.message(recordQueryOperand(props.queryKey()))";
  const source = [
    'import * as client from "hesperia/client";',
    'import { api, recordQueryOperand } from "./' + apiFilename + '";',
    'import { AsyncBoundary } from "hesperia";',
    'import type { Component } from "hesperia";',
    "",
    "export let componentRuns = 0;",
    "export let metadataEvents: string[] = [];",
    "",
    "async function App(props: Component.Props<{ queryKey: string }>) {",
    "  componentRuns++;",
    '  const revision = client.state("initial");',
    "  const message = await " + queryExpression + ";",
    "  client.metadata(() => {",
    '    metadataEvents.push("metadata:" + revision());',
    "    return {",
    '      title: "Query " + message().message + " " + revision(),',
    '      meta: [{ name: "query-metadata", content: message().message + ":" + revision() }],',
    "    };",
    "  });",
    "  return <>",
    '        <button id="query-metadata-update" on:click={() => revision.set("updated")}>Update</button>',
    '        <output id="query-metadata-result">{message().message}</output>',
    "  </>;",
    "}",
    "",
    "export default function Shell(props: Component.Props<{ queryKey: string; cancel?: boolean }>) {",
    "  return (",
    "    <html>",
    "      <head>",
    '        <title id="query-metadata-title">Authored query title</title>',
    '        <meta id="query-metadata-literal" name="query-metadata-literal" content="keep" />',
    "      </head>",
    "      <body>",
    "        <AsyncBoundary fallback={<span>Loading</span>}>",
    "          {props.cancel() ? <CancelChild /> : <App queryKey={props.queryKey()} />}",
    "        </AsyncBoundary>",
    "      </body>",
    "    </html>",
    "  );",
    "}",
    "",
    "async function CancelChild() {",
    '  await api.message("query-cancel");',
    "  return <output>completed</output>;",
    "}",
    "",
    "export function CancelApp() {",
    '  return <Shell queryKey="query-cancel" cancel={true} />;',
    "}",
  ].join("\n");
  const apiFixtureDirectory = resolve(import.meta.dir, "../../.hesperia");
  const generatedModuleDirectories: string[] = [];
  const windows: Window[] = [];
  const applications: Awaited<ReturnType<typeof resumeServerTree>>[] = [];

  type QueryApiModule = {
    readonly graph: { dispose(): void };
    readonly queryKeyInputs: string[];
    readonly queryOperandInputs: string[];
    readonly queryFetchInputs: string[];
    readonly queryAbortInputs: string[];
    readonly querySettlements: string[];
    readonly queryOperations: {
      readonly input: string;
      readonly signal: AbortSignal;
      readonly operation: Promise<{ message: string }>;
    }[];
    readonly cancelFetchStarted: Promise<void>;
  };
  let serverQueryApi: QueryApiModule | undefined;
  let receiverQueryApi: QueryApiModule | undefined;
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let cancellationController: AbortController | undefined;
  let cancellationRender: Promise<unknown> | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;
  const cleanupErrors: unknown[] = [];

  try {
    await mkdir(apiFixtureDirectory, { recursive: true });

    session = await openCheckingProject(
      [
        { filename: apiFilename, source: apiSource },
        { filename, source },
      ],
      { root: resolve(import.meta.dir, "../.."), documentShell: true },
    );

    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity,
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity,
    });
    const pair = checkedRenderPair(server, resume);

    if (!pair)
      throw new Error("The checked ordinary Query source did not produce a server/resume pair");

    const page = pair.modules.find((module) => module.filename === filename);
    const appPlan = page?.renderPlan.components.find((component) => component.name === "App");
    const queryStart = source.indexOf(queryExpression);

    if (!page || !appPlan || queryStart < 0)
      throw new Error("The paired render plan omitted the awaited Query component");

    const queryUse = authoredSourceUses(
      session,
      filename,
      source,
      appPlan.continuations.flatMap((continuation) => continuation.sourceUses),
    ).find((use) => use.kind === "query" && use.span.start === queryStart);

    expect(queryUse).toMatchObject({ kind: "query", component: appPlan.id });

    if (!queryUse) throw new Error("The awaited Query has no checked source-use identity");

    const serverResult = server.modules.get(filename);
    const resumeResult = resume.modules.get(filename);
    const serverApiResult = server.modules.get(apiFilename);
    const resumeApiResult = resume.modules.get(apiFilename);
    const descriptorName = resumeResult?.resumeExports?.descriptors;

    if (!serverResult || !resumeResult || !serverApiResult || !resumeApiResult || !descriptorName)
      throw new Error("The ordinary Query pair omitted an emitted page, API, or resume module");

    const serverModuleDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-query-server-" + nonce + "-"),
    );
    const receiverModuleDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-query-receiver-" + nonce + "-"),
    );

    generatedModuleDirectories.push(serverModuleDirectory, receiverModuleDirectory);
    const serverApiPath = join(serverModuleDirectory, apiFilename);
    const receiverApiPath = join(receiverModuleDirectory, apiFilename);
    const serverPagePath = join(serverModuleDirectory, filename + ".mjs");
    const receiverPagePath = join(receiverModuleDirectory, filename + ".mjs");

    await writeFile(serverApiPath, serverApiResult.code);
    await writeFile(receiverApiPath, resumeApiResult.code);
    await writeFile(serverPagePath, serverResult.code);
    await writeFile(receiverPagePath, resumeResult.code);
    serverQueryApi = (await import(pathToFileURL(serverApiPath).href)) as QueryApiModule;
    receiverQueryApi = (await import(pathToFileURL(receiverApiPath).href)) as QueryApiModule;

    if (serverQueryApi.graph === receiverQueryApi.graph)
      throw new Error("The generated server and receiver API modules reused one Graph");

    const generatedServer = (await import(pathToFileURL(serverPagePath).href)) as {
      default: Component<{ queryKey: string }>;
      CancelApp: Component<Record<string, never>>;
      componentRuns: number;
      metadataEvents: string[];
    };
    const generatedResume = (await import(pathToFileURL(receiverPagePath).href)) as Record<
      string,
      unknown
    > & {
      componentRuns: number;
      metadataEvents: string[];
    };
    const descriptorValue = generatedResume[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The ordinary generated resume descriptor export is not an array");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];
    let queryOperandReads = 0;
    const props = Object.create(null, {
      queryKey: {
        enumerable: true,
        get() {
          queryOperandReads++;

          return "query-ready";
        },
      },
    }) as { queryKey: string };
    const dataBinding = () => ({
      application: createDataApplication(),
      security: () => ({ kind: "none" as const }),
    });
    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      maxBoundaryCount: nativeProgressivePolicyV1.maxBoundaryCount,
      dataBinding: dataBinding(),
      render(serverSession) {
        return renderServerComponent(serverSession, generatedServer.default, props);
      },
    });

    expect(generatedServer.componentRuns).toBe(1);
    expect(generatedServer.metadataEvents).toStrictEqual(["metadata:initial"]);
    expect(queryOperandReads).toBe(1);
    expect(serverQueryApi.queryOperandInputs).toStrictEqual(["query-ready"]);
    expect(receiverQueryApi.queryOperandInputs).toStrictEqual([]);
    expect(serverQueryApi.queryKeyInputs).toStrictEqual(["query-ready"]);
    expect(receiverQueryApi.queryKeyInputs).toStrictEqual([]);
    expect(serverQueryApi.queryFetchInputs).toContain("query-ready");
    expect(serverQueryApi.querySettlements).toContain("query-ready:fulfilled");

    const keyInputsAtCapture = [...receiverQueryApi.queryKeyInputs];
    const keyInputsAfterNativeClaim = [...keyInputsAtCapture, "query-ready"];
    const operandInputsAtCapture = [...receiverQueryApi.queryOperandInputs];
    const fetchInputsAtCapture = [...receiverQueryApi.queryFetchInputs];
    const queryOperandReadsAtCapture = queryOperandReads;
    const successOperation = serverQueryApi.queryOperations.find(
      (operation) => operation.input === "query-ready",
    );

    if (!successOperation)
      throw new Error("The real Query fetch did not retain its returned operation Promise");

    await successOperation.operation;

    const window = new Window();

    windows.push(window);
    window.document.write(rendered.html);

    const document = window.document;
    const target = document.documentElement;

    if (!target) throw new Error("The buffered Query document has no HTML root");

    const carrierTemplate = document.createElement("template");

    carrierTemplate.innerHTML = rendered.resumeCarrier;

    const encodedSnapshot = carrierTemplate.content.querySelector(
      "script[data-hesperia-resume]",
    )?.textContent;

    if (!encodedSnapshot) throw new Error("The buffered Query response has no resume image");

    const snapshot = JSON.parse(encodedSnapshot) as Parameters<typeof resumeServerTree>[1];

    expect(snapshot.identity).toBe(rendered.identity);

    const requiredTransfer = snapshot.graph.requiredTransfer as
      | {
          readonly image?: {
            readonly graphs?: readonly unknown[];
            readonly stores?: readonly {
              readonly slot?: unknown;
              readonly kind?: unknown;
              readonly graph?: unknown;
              readonly bound?: unknown;
            }[];
            readonly callers?: readonly {
              readonly slot?: unknown;
              readonly store?: unknown;
            }[];
          };
          readonly queries?: readonly {
            readonly ownerId?: unknown;
            readonly useId?: unknown;
            readonly componentId?: unknown;
            readonly graph?: unknown;
            readonly storeSlot?: unknown;
            readonly callerSlot?: unknown;
            readonly role?: unknown;
            readonly phase?: unknown;
          }[];
        }
      | undefined;

    if (
      !requiredTransfer?.image ||
      !Array.isArray(requiredTransfer.image.graphs) ||
      !Array.isArray(requiredTransfer.image.stores) ||
      !Array.isArray(requiredTransfer.image.callers) ||
      !Array.isArray(requiredTransfer.queries)
    )
      throw new Error("The ordinary capture omitted its real Query-to-Native correspondence");

    const queryRows = requiredTransfer.queries.filter((row) => row.useId === queryUse.id);

    expect(queryRows.length).toBeGreaterThan(0);

    if (queryRows.length === 0)
      throw new Error("The Native capture has no row for the checked awaited Query use");

    const decodedRecords = inspectCaptureRecords(snapshot);

    if (!Array.isArray(decodedRecords))
      throw new Error("The response graph did not decode to actual component records");

    type DecodedComponentRecord = {
      readonly componentId?: unknown;
      readonly owner?: unknown;
      readonly captures?: readonly unknown[];
    };
    type DecodedCapture = Record<string, unknown>;
    const appRecords = decodedRecords.filter(
      (record): record is DecodedComponentRecord =>
        typeof record === "object" &&
        record !== null &&
        (record as DecodedComponentRecord).componentId === appPlan.id,
    );
    const appCaptures = appRecords.flatMap((record) => record.captures ?? []);
    const awaitedCaptures = appCaptures.filter(
      (capture): capture is DecodedCapture =>
        typeof capture === "object" &&
        capture !== null &&
        (capture as DecodedCapture).sourceUseAlias === "awaited" &&
        (capture as DecodedCapture).sourceUseId === queryUse.id &&
        (capture as DecodedCapture).sourceComponentId === appPlan.id,
    );

    expect(awaitedCaptures.length).toBe(1);
    const [awaitedCapture] = awaitedCaptures;

    if (!awaitedCapture)
      throw new Error("The actual App capture omitted its awaited Query alias coordinates");

    if (
      typeof awaitedCapture.id !== "string" ||
      !awaitedCapture.id ||
      typeof awaitedCapture.bindingId !== "string" ||
      !awaitedCapture.bindingId
    )
      throw new Error("The awaited Query has no lexical capture and binding identity");

    const consumerRecords = appRecords.filter(
      (record) => record.owner === awaitedCapture.sourceConsumerOwnerId,
    );

    expect(consumerRecords.length).toBe(1);

    const consumerCaptures = consumerRecords[0]?.captures ?? [];

    expect(consumerCaptures.includes(awaitedCapture)).toBe(true);

    const queryBindings: DecodedCapture[] = [];

    for (const capture of consumerCaptures) {
      if (
        typeof capture !== "object" ||
        capture === null ||
        (capture as DecodedCapture).id !== "hesperia:metadata-calls"
      )
        continue;

      const calls = (capture as DecodedCapture).value;

      if (!Array.isArray(calls)) throw new Error("The App metadata calls have no rows");

      for (const call of calls as DecodedCapture[]) {
        if (!Array.isArray(call.bindings)) throw new Error("A metadata call has no bindings");

        for (const binding of call.bindings as DecodedCapture[])
          if (
            binding.bindingId === awaitedCapture.bindingId ||
            binding.captureId === awaitedCapture.id
          )
            queryBindings.push(binding);
      }
    }

    expect(queryBindings.length).toBe(1);
    expect(queryBindings[0]?.bindingId === awaitedCapture.bindingId).toBe(true);
    expect(queryBindings[0]?.captureId === awaitedCapture.id).toBe(true);

    expect(awaitedCapture.value).toBeUndefined();
    expect(awaitedCapture.sourceUseId).toBe(queryUse.id);
    expect(awaitedCapture.sourceComponentId).toBe(appPlan.id);
    expect(awaitedCapture.sourceUseAlias).toBe("awaited");
    expect(typeof awaitedCapture.sourceOwnerId).toBe("string");
    expect(queryRows.some((row) => row.ownerId === awaitedCapture.sourceOwnerId)).toBe(true);
    expect(typeof awaitedCapture.sourceConsumerOwnerId).toBe("string");
    expect(appRecords.some((record) => record.owner === awaitedCapture.sourceConsumerOwnerId)).toBe(
      true,
    );

    if (
      typeof awaitedCapture.sourceAliasId !== "number" ||
      !Number.isSafeInteger(awaitedCapture.sourceAliasId) ||
      awaitedCapture.sourceAliasId < 0
    )
      throw new Error("The actual Query await alias has no nonnegative safe runtime ID");

    for (const row of queryRows) {
      expect(row).toMatchObject({
        componentId: appPlan.id,
        phase: "acquired",
        role: "raw",
      });

      if (typeof row.ownerId !== "string" || !row.ownerId)
        throw new Error("The Query source row has no actual emitting Owner");

      if (
        typeof row.graph !== "number" ||
        !Number.isSafeInteger(row.graph) ||
        row.graph < 0 ||
        row.graph >= requiredTransfer.image.graphs.length
      )
        throw new Error("The Query source row has no same-image Graph address");

      let storeSlot: string | undefined;

      if (typeof row.storeSlot === "string") {
        storeSlot = row.storeSlot;
      } else if (typeof row.callerSlot === "string") {
        const caller = requiredTransfer.image.callers.find(
          (candidate) => candidate.slot === row.callerSlot,
        );

        if (typeof caller?.store !== "string")
          throw new Error("The Query caller slot has no actual Native store target");

        storeSlot = caller.store;
      }

      if (!storeSlot)
        throw new Error("The Query source row has no actual Native store or caller slot");

      const store = requiredTransfer.image.stores.find((candidate) => candidate.slot === storeSlot);

      expect(store).toMatchObject({
        kind: "query",
        graph: row.graph,
        bound: false,
      });

      if (!store || store.kind !== "query" || store.graph !== row.graph || store.bound !== false)
        throw new Error("The Query source row does not resolve to its same-image raw store");
    }

    const rawCaller = queryRows.find((row) => typeof row.callerSlot === "string");
    const rawStoreSlot = requiredTransfer.image.callers.find(
      (caller) => caller.slot === rawCaller?.callerSlot,
    )?.store;

    if (!rawCaller || typeof rawStoreSlot !== "string")
      throw new Error("The genuine Query image has no caller for the orphan Watch control");

    const shellPlan = page.renderPlan.components.find((component) => component.name === "Shell");

    if (!shellPlan) throw new Error("The checked page omitted its Shell component");

    const shellOwner = decodedRecords.find(
      (record): record is DecodedComponentRecord =>
        typeof record === "object" &&
        record !== null &&
        (record as DecodedComponentRecord).componentId === shellPlan.id,
    )?.owner;

    if (typeof shellOwner !== "string" || !shellOwner || shellOwner === rawCaller.ownerId)
      throw new Error("The Query refusal needs a distinct document Shell Owner");

    const refusals = [
      {
        transfer: {
          ...requiredTransfer,
          queries: requiredTransfer.queries.map((row) =>
            row === rawCaller ? { ...row, ownerId: shellOwner } : row,
          ),
        },
        message: "An ordinary Query row lost its exact checked image identity",
      },
      {
        transfer: {
          ...requiredTransfer,
          rawWatch: [
            {
              enrollment: 0,
              ownerId: rawCaller.ownerId,
              useId: rawCaller.useId,
              componentId: rawCaller.componentId,
              graph: rawCaller.graph,
              callerSlot: rawCaller.callerSlot,
              boundStoreSlot: rawStoreSlot,
            },
          ],
        },
        message: "A secondary raw Watch roster cannot be adopted",
      },
      {
        transfer: {
          ...requiredTransfer,
          queries: requiredTransfer.queries.map((row) =>
            row === rawCaller ? { ...row, role: "bound" } : row,
          ),
        },
        message: "A bound Query row cannot be adopted",
      },
      {
        transfer: {
          ...requiredTransfer,
          image: {
            ...requiredTransfer.image,
            stores: requiredTransfer.image.stores.map((store) =>
              store.slot === rawStoreSlot ? { ...store, bound: true } : store,
            ),
          },
        },
        message: "A bound Native Store cannot be adopted",
      },
    ];

    const hosts = Object.getOwnPropertyDescriptor(snapshot, "asyncBoundaries")?.value;

    if (!Array.isArray(hosts) || hosts.length !== 1 || hosts[0].selected !== "content")
      throw new Error("The awaited Query needs one captured content branch");

    let hostReads = 0;
    const accessorHost = Object.defineProperty({ ...snapshot }, "asyncBoundaries", {
      get() {
        hostReads++;
        return hosts;
      },
    });
    const wrongBranch = {
      ...snapshot,
      asyncBoundaries: [{ ...hosts[0], selected: "loading" }],
    };

    for (const { record, message } of [
      { record: accessorHost, message: "An ordinary async host list must be own data" },
      {
        record: wrongBranch,
        message: "An ordinary component belongs to an unselected async branch",
      },
    ]) {
      const refusedWindow = new Window();

      windows.push(refusedWindow);
      refusedWindow.document.write(rendered.html);
      const refusedRoot = refusedWindow.document.documentElement;

      if (!refusedRoot) throw new Error("The refused host document has no HTML root");

      await expect(
        resumeServerTree(refusedRoot as unknown as Element, record, descriptors, {
          dataBinding: dataBinding(),
        }).then((application) => {
          applications.push(application);
          return application;
        }),
      ).rejects.toThrow(message);
      expect(hostReads).toBe(0);
      expect(queryOperandReads).toBe(queryOperandReadsAtCapture);
      expect(receiverQueryApi.queryOperandInputs).toStrictEqual(operandInputsAtCapture);
      expect(receiverQueryApi.queryKeyInputs).toStrictEqual(keyInputsAtCapture);
      expect(receiverQueryApi.queryFetchInputs).toStrictEqual(fetchInputsAtCapture);
    }

    for (const { transfer, message } of refusals) {
      const refusedWindow = new Window();

      windows.push(refusedWindow);
      refusedWindow.document.write(rendered.html);
      const refusedRoot = refusedWindow.document.documentElement;

      if (!refusedRoot) throw new Error("The refused Query document has no HTML root");

      const attempt = resumeServerTree(
        refusedRoot as unknown as Element,
        {
          ...snapshot,
          graph: { ...snapshot.graph, requiredTransfer: transfer },
        },
        descriptors,
        { dataBinding: dataBinding() },
      ).then((application) => {
        applications.push(application);
        return application;
      });

      await expect(attempt).rejects.toThrow(message);
      expect(queryOperandReads).toBe(queryOperandReadsAtCapture);
      expect(receiverQueryApi.queryOperandInputs).toStrictEqual(operandInputsAtCapture);
      expect(receiverQueryApi.queryKeyInputs).toStrictEqual(keyInputsAtCapture);
      expect(receiverQueryApi.queryFetchInputs).toStrictEqual(fetchInputsAtCapture);
    }

    const title = document.querySelector("#query-metadata-title");
    const metadata = document.head.querySelector('meta[name="query-metadata"]');
    const literalMeta = document.querySelector("#query-metadata-literal");
    const result = document.querySelector("#query-metadata-result");
    const updateButton = document.querySelector("#query-metadata-update");

    if (!title || !metadata || !literalMeta || !result || !updateButton)
      throw new Error("The buffered Query response omitted its head rows or controls");

    const titleTextAnchor = title.firstChild;

    expect(document.title).toBe("Query query-ready initial");
    expect(titleTextAnchor).not.toBeNull();
    expect(title.textContent).toBe("Query query-ready initial");
    expect(metadata.getAttribute("content")).toBe("query-ready:initial");
    expect(document.head.querySelectorAll('meta[name="query-metadata"]')).toHaveLength(1);
    expect(result.textContent).toBe("query-ready");

    const application = await resumeServerTree(
      target as unknown as Element,
      snapshot,
      descriptors,
      {
        dataBinding: dataBinding(),
      },
    );

    applications.push(application);

    await application.settled();

    expect(document.querySelector("#query-metadata-title")).toBe(title);
    expect(document.head.querySelector('meta[name="query-metadata"]')).toBe(metadata);
    expect(document.querySelector("#query-metadata-literal")).toBe(literalMeta);
    expect(document.querySelector("#query-metadata-result")).toBe(result);
    expect(generatedResume.componentRuns).toBe(0);
    expect(generatedResume.metadataEvents).toStrictEqual([]);
    expect(queryOperandReads).toBe(queryOperandReadsAtCapture);
    expect(receiverQueryApi.queryKeyInputs).toStrictEqual(keyInputsAfterNativeClaim);
    expect(receiverQueryApi.queryOperandInputs).toStrictEqual(operandInputsAtCapture);
    expect(receiverQueryApi.queryFetchInputs).toStrictEqual(fetchInputsAtCapture);
    expect(serverQueryApi.queryOperandInputs).toStrictEqual(["query-ready"]);
    expect(serverQueryApi.queryKeyInputs).toStrictEqual(["query-ready"]);

    (updateButton as unknown as HTMLButtonElement).click();

    await application.settled();

    expect(document.title).toBe("Query query-ready updated");
    expect(title.textContent).toBe("Query query-ready updated");
    expect(title.firstChild).toBe(titleTextAnchor);
    expect(metadata.getAttribute("content")).toBe("query-ready:updated");
    expect(document.head.querySelector('meta[name="query-metadata"]')).toBe(metadata);
    expect(document.head.querySelectorAll('meta[name="query-metadata"]')).toHaveLength(1);
    expect(result.textContent).toBe("query-ready");
    expect(document.querySelector("#query-metadata-result")).toBe(result);
    expect(generatedResume.componentRuns).toBe(0);
    expect(generatedResume.metadataEvents).toStrictEqual(["metadata:updated"]);
    expect(queryOperandReads).toBe(queryOperandReadsAtCapture);
    expect(receiverQueryApi.queryKeyInputs).toStrictEqual(keyInputsAfterNativeClaim);
    expect(receiverQueryApi.queryOperandInputs).toStrictEqual(operandInputsAtCapture);
    expect(receiverQueryApi.queryFetchInputs).toStrictEqual(fetchInputsAtCapture);
    expect(serverQueryApi.queryOperandInputs).toStrictEqual(["query-ready"]);
    expect(serverQueryApi.queryKeyInputs).toStrictEqual(["query-ready"]);

    cancellationController = new AbortController();
    const cancellationReason = new Error("The buffered Query request was aborted");

    cancellationRender = renderBufferedServer({
      identity: renderIdentity + "-cancel",
      format: "document",
      maxBoundaryCount: nativeProgressivePolicyV1.maxBoundaryCount,
      dataBinding: dataBinding(),
      signal: cancellationController.signal,
      render(serverSession) {
        return renderServerComponent(serverSession, generatedServer.CancelApp, {});
      },
    });
    await Promise.race([
      serverQueryApi.cancelFetchStarted,
      cancellationRender.then(() => {
        throw new Error("The cancellation render completed before its Query fetch started");
      }),
    ]);

    const cancellationOperation = serverQueryApi.queryOperations.find(
      (operation) => operation.input === "query-cancel",
    );

    if (!cancellationOperation)
      throw new Error("The held Query fetch did not expose its original returned Promise");

    let cancellationOperationSettled = false;
    const operationSettlement = cancellationOperation.operation.then(
      () => {
        cancellationOperationSettled = true;
      },
      () => {
        cancellationOperationSettled = true;
      },
    );

    cancellationController.abort(cancellationReason);

    await expect(cancellationRender).rejects.toBe(cancellationReason);

    expect(cancellationOperation.signal.aborted).toBe(true);
    expect(serverQueryApi.queryAbortInputs).toContain("query-cancel");
    expect(serverQueryApi.querySettlements).toContain("query-cancel:rejected");
    expect(cancellationOperationSettled).toBe(true);
    await expect(cancellationOperation.operation).rejects.toBe(cancellationOperation.signal.reason);
    await operationSettlement;
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  } finally {
    if (cancellationController && !cancellationController.signal.aborted)
      cancellationController.abort(new Error("The generated Query test is cleaning up"));

    if (cancellationRender) {
      try {
        await cancellationRender;
      } catch {
        // The cancellation path intentionally rejects its buffered producer.
      }
    }

    for (const application of applications.reverse()) {
      try {
        await application.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const window of windows.reverse()) {
      try {
        window.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (session) {
      try {
        await session.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const apiModule of [receiverQueryApi, serverQueryApi]) {
      if (!apiModule) continue;

      try {
        apiModule.graph.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const directory of generatedModuleDirectories.reverse()) {
      try {
        await rm(directory, { recursive: true, force: true });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length > 0)
      throw new AggregateError(
        [primaryError, ...cleanupErrors],
        "Generated Query test failed and cleanup also failed",
        { cause: primaryError },
      );

    throw primaryError;
  }

  if (cleanupErrors.length > 0)
    throw new AggregateError(cleanupErrors, "Generated Query test cleanup failed");
});

test("ordinary generated Query rejects a projected marker before invoking its projector", async () => {
  const nonce = randomUUID();
  const apiFilename = "projected-query-api-" + nonce + ".ts";
  const pageFilename = "app.tsx";
  const renderIdentity = "projected-generated-query-" + nonce;
  const queryExpression = 'projectedApi.message("projected-ready")';
  const apiSource = [
    'import { createGraph, createQuery, defineContract } from "aeolia";',
    'import { markImportedApi } from "hesperia/runtime";',
    "export let projectorCalls = 0;",
    "export const queryKeyInputs: string[] = [];",
    "export const queryFetchInputs: string[] = [];",
    "const message = createQuery({",
    '  name: "projected-query",',
    "  key: (input: string) => {",
    "    queryKeyInputs.push(input);",
    "    return input;",
    "  },",
    "  fetch: (input: string, { abortSignal }) => {",
    "    void abortSignal;",
    "    queryFetchInputs.push(input);",
    "    return Promise.resolve({ message: input });",
    "  },",
    "});",
    'const contract = defineContract({ namespace: "projected-query", operations: { message } });',
    "export const graph = createGraph({ contract });",
    "export const projectedApi = markImportedApi(graph, contract, (bound) => {",
    "  projectorCalls++;",
    "  return bound;",
    "});",
  ].join("\n");
  const source = [
    'import * as client from "hesperia/client";',
    'import { projectedApi } from "./' + apiFilename + '";',
    'import { AsyncBoundary } from "hesperia";',
    "",
    "async function App() {",
    "  const message = await " + queryExpression + ";",
    '  client.metadata(() => ({ title: "Projected " + message().message }));',
    "  return <output>{message().message}</output>;",
    "}",
    "",
    "export default function Shell() {",
    "  return (",
    "    <html>",
    "      <head><title>Projected authored title</title></head>",
    "      <body>",
    "        <AsyncBoundary fallback={<span>Loading</span>}>",
    "          <App />",
    "        </AsyncBoundary>",
    "      </body>",
    "    </html>",
    "  );",
    "}",
  ].join("\n");
  const directory = resolve(import.meta.dir, "../../.hesperia");
  const moduleDirectories: string[] = [];
  const windows: Window[] = [];

  type ProjectedQueryApiModule = {
    readonly graph: { dispose(): void };
    readonly projectorCalls: number;
    readonly queryKeyInputs: string[];
    readonly queryFetchInputs: string[];
  };
  let serverApi: ProjectedQueryApiModule | undefined;
  let receiverApi: ProjectedQueryApiModule | undefined;
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(directory, { recursive: true });
    session = await openCheckingProject(
      [
        { filename: apiFilename, source: apiSource },
        { filename: pageFilename, source },
      ],
      { root: resolve(import.meta.dir, "../.."), documentShell: true },
    );
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, { renderTarget: "server", renderIdentity });
    const resume = emitCheckingSession(session, { renderTarget: "resume", renderIdentity });
    const pair = checkedRenderPair(server, resume);

    if (!pair) throw new Error("The projected Query source has no same-session render pair");

    const page = pair.modules.find((module) => module.filename === pageFilename);
    const appPlan = page?.renderPlan.components.find((component) => component.name === "App");
    const queryStart = source.indexOf(queryExpression);
    const queryUse = authoredSourceUses(
      session,
      pageFilename,
      source,
      appPlan?.continuations.flatMap((continuation) => continuation.sourceUses) ?? [],
    ).find((use) => use.kind === "query" && use.span.start === queryStart);

    expect(queryUse).toMatchObject({ kind: "query", component: appPlan?.id });

    if (!page || !appPlan || !queryUse)
      throw new Error("The projected marker call has no checked Query source use");

    const serverPage = server.modules.get(pageFilename);
    const resumePage = resume.modules.get(pageFilename);
    const serverApiModule = server.modules.get(apiFilename);
    const resumeApiModule = resume.modules.get(apiFilename);
    const descriptorName = resumePage?.resumeExports?.descriptors;

    if (!serverPage || !resumePage || !serverApiModule || !resumeApiModule || !descriptorName)
      throw new Error("The projected Query pair omitted an emitted API or page module");

    const serverDirectory = await mkdtemp(join(directory, "projected-query-server-" + nonce + "-"));

    moduleDirectories.push(serverDirectory);
    const receiverDirectory = await mkdtemp(
      join(directory, "projected-query-receiver-" + nonce + "-"),
    );

    moduleDirectories.push(receiverDirectory);
    const serverApiPath = join(serverDirectory, apiFilename);
    const receiverApiPath = join(receiverDirectory, apiFilename);
    const serverPagePath = join(serverDirectory, pageFilename + ".mjs");
    const receiverPagePath = join(receiverDirectory, pageFilename + ".mjs");

    await writeFile(serverApiPath, serverApiModule.code);
    await writeFile(receiverApiPath, resumeApiModule.code);
    await writeFile(serverPagePath, serverPage.code);
    await writeFile(receiverPagePath, resumePage.code);
    serverApi = (await import(pathToFileURL(serverApiPath).href)) as ProjectedQueryApiModule;
    receiverApi = (await import(pathToFileURL(receiverApiPath).href)) as ProjectedQueryApiModule;

    if (serverApi.graph === receiverApi.graph)
      throw new Error("The projected server and receiver modules reused one Graph");

    const generatedServer = (await import(pathToFileURL(serverPagePath).href)) as {
      default: Component<Record<string, never>>;
    };
    const generatedResume = (await import(pathToFileURL(receiverPagePath).href)) as Record<
      string,
      unknown
    >;
    const descriptorValue = generatedResume[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The projected resume module omitted its descriptors");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];
    const dataBinding = () => ({
      application: createDataApplication(),
      security: () => ({ kind: "none" as const }),
    });
    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      maxBoundaryCount: nativeProgressivePolicyV1.maxBoundaryCount,
      dataBinding: dataBinding(),
      render(serverSession) {
        return renderServerComponent(serverSession, generatedServer.default, {});
      },
    });

    expect(serverApi.projectorCalls).toBeGreaterThan(0);
    expect(serverApi.queryKeyInputs).toStrictEqual(["projected-ready"]);
    const window = new Window();

    windows.push(window);
    window.document.write(rendered.html);
    const template = window.document.createElement("template");

    template.innerHTML = rendered.resumeCarrier;
    const encodedSnapshot = template.content.querySelector(
      "script[data-hesperia-resume]",
    )?.textContent;

    if (!encodedSnapshot) throw new Error("The projected Query response has no resume image");

    const snapshot = JSON.parse(encodedSnapshot) as Parameters<typeof resumeServerTree>[1];
    const transfer = snapshot.graph.requiredTransfer as
      | {
          readonly queries?: readonly {
            readonly useId?: unknown;
            readonly componentId?: unknown;
            readonly ownerId?: unknown;
            readonly phase?: unknown;
            readonly role?: unknown;
          }[];
        }
      | undefined;
    const rows = transfer?.queries?.filter((row) => row.useId === queryUse.id) ?? [];

    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.every(
        (row) =>
          row.componentId === appPlan.id &&
          typeof row.ownerId === "string" &&
          row.phase === "acquired" &&
          row.role === "raw",
      ),
    ).toBe(true);
    expect(receiverApi.projectorCalls).toBe(0);
    let resumeError: unknown;

    try {
      await resumeServerTree(
        window.document.documentElement! as unknown as Element,
        snapshot,
        descriptors,
        {
          dataBinding: dataBinding(),
        },
      );
    } catch (error) {
      resumeError = error;
    }

    expect(resumeError).toBeInstanceOf(Error);
    expect(String(resumeError)).toContain("projector-free issuer capability");
    expect(receiverApi.projectorCalls).toBe(0);
    expect(receiverApi.queryFetchInputs).toStrictEqual([]);
  } finally {
    for (const window of windows.reverse()) window.close();
    if (session) await session.dispose();
    for (const api of [receiverApi, serverApi]) api?.graph.dispose();

    for (const moduleDirectory of moduleDirectories.reverse())
      await rm(moduleDirectory, { recursive: true, force: true });
  }
});

type OrdinaryStructuredQueryInput = {
  id: string;
  nested: { label: string };
};

type OrdinaryStructuredMetadataInput = {
  input: OrdinaryStructuredQueryInput;
  alias: OrdinaryStructuredQueryInput;
  nested: OrdinaryStructuredQueryInput["nested"];
};

type OrdinaryStructuredQueryApiModule = {
  readonly graph: { dispose(): void };
  readonly queryKeyInputs: (OrdinaryStructuredQueryInput | undefined)[];
  readonly queryKeySnapshots: { id: string; label: string }[];
  readonly queryOperandInputs: OrdinaryStructuredQueryInput[];
  readonly queryOptionsReads?: number;
  readonly outsideReads?: number;
  readonly queryFetchInputs: (OrdinaryStructuredQueryInput | undefined)[];
  readonly queryFetchSnapshots: { id: string; label: string }[];
  readonly queryFetchStarted: Promise<void>;
  releaseQueryFetch(): void;
};

type OrdinaryStructuredQueryPageModule = {
  readonly default: Component<{ queryInput: OrdinaryStructuredQueryInput }>;
  readonly componentRuns: number;
  readonly completedQuery?: string;
  readonly metadataEvents: string[];
  readonly metadataInputs: OrdinaryStructuredMetadataInput[];
};

type OrdinaryStructuredQueryRow = {
  readonly useId?: unknown;
  readonly ownerId?: unknown;
  readonly componentId?: unknown;
  readonly graph?: unknown;
  readonly storeSlot?: unknown;
  readonly callerSlot?: unknown;
  readonly phase?: unknown;
  readonly role?: unknown;
  readonly callArguments?: readonly unknown[];
  readonly argumentArity?: unknown;
  readonly inputSupplied?: unknown;
  readonly optionsSupplied?: unknown;
};

function ordinaryStructuredErrorMessages(error: unknown, kind?: string): string[] {
  const messages: string[] = [];
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();

  while (pending.length > 0) {
    const current = pending.pop();

    if (current === undefined || seen.has(current)) continue;
    seen.add(current);

    if (current instanceof Error) {
      if (kind === undefined || ("kind" in current && current.kind === kind))
        messages.push(current.message);

      if (current instanceof AggregateError) pending.push(...current.errors);
      if ("cause" in current) pending.push((current as Error & { cause?: unknown }).cause);
    }
  }

  return messages;
}

async function runOrdinaryStructuredQueryScenario(
  mutateBeforeCapture: boolean,
  options?: { form: "positional" } | { form: "branded"; onCaptureFailure(cause: unknown): void },
  onUnownedCaptureFailure?: (cause: unknown) => void,
) {
  const optionsForm = options?.form;
  const nonce = randomUUID();
  const apiFilename = "ordinary-structured-query-api-" + nonce + ".ts";
  const pageFilename = "app.tsx";
  const renderIdentity = "ordinary-structured-query-" + nonce;
  const apiSource = [
    ...(onUnownedCaptureFailure
      ? [
          'import { signal } from "aeolia";',
          'const outside = signal("foreign");',
          "export let outsideReads = 0;",
          "export function readOutside() {",
          "  const value = outside.get();",
          "  outsideReads++;",
          "  return value;",
          "}",
        ]
      : []),
    'import { createGraph, createQuery, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    ...(optionsForm === undefined
      ? []
      : ['import { registerNativeQueryProfile } from "hesperia/runtime";']),
    "",
    optionsForm === undefined
      ? "export type QueryInput = { id: string; nested: { label: string } };"
      : "export type QueryInput = void;",
    "export const queryKeyInputs: QueryInput[] = [];",
    "export const queryKeySnapshots: { id: string; label: string }[] = [];",
    "export const queryOperandInputs: QueryInput[] = [];",
    "export function recordQueryOperand(input: QueryInput): QueryInput {",
    "  queryOperandInputs.push(input);",
    "  return input;",
    "}",
    ...(optionsForm === undefined
      ? []
      : [
          "export let queryOptionsReads = 0;",
          "export function recordQueryOptions() {",
          "  queryOptionsReads++;",
          "  return { revalidateAfterMs: 600_000 };",
          "}",
        ]),
    "export const queryFetchInputs: QueryInput[] = [];",
    "export const queryFetchSnapshots: { id: string; label: string }[] = [];",
    "let resolveQueryFetchStarted!: () => void;",
    "export const queryFetchStarted = new Promise<void>((resolve) => {",
    "  resolveQueryFetchStarted = resolve;",
    "});",
    "let resolveQueryOperation!: (value: { message: string }) => void;",
    "export function releaseQueryFetch(): void {",
    optionsForm === undefined
      ? "  resolveQueryOperation({ message: queryFetchInputs[0]!.id });"
      : '  resolveQueryOperation({ message: "options-ready" });',
    "}",
    optionsForm === undefined
      ? "const message = createQuery({"
      : "const message = registerNativeQueryProfile(createQuery<void, { message: string }, string>({",
    '  name: "ordinary-structured-query",',
    "  key: (input: QueryInput) => {",
    "    queryKeyInputs.push(input);",
    ...(optionsForm === undefined
      ? [
          "    queryKeySnapshots.push({ id: input.id, label: input.nested.label });",
          "    return input.id;",
        ]
      : ['    return "options-ready";']),
    "  },",
    "  fetch: (input: QueryInput, { abortSignal }) => {",
    "    void abortSignal;",
    "    queryFetchInputs.push(input);",
    ...(optionsForm === undefined
      ? ["    queryFetchSnapshots.push({ id: input.id, label: input.nested.label });"]
      : []),
    "    return new Promise<{ message: string }>((resolve) => {",
    "      resolveQueryOperation = resolve;",
    "      resolveQueryFetchStarted();",
    "    });",
    "  },",
    optionsForm === undefined ? "});" : "}), {});",
    'const contract = defineContract({ namespace: "ordinary-structured-query", operations: { message } });',
    "export const graph = createGraph({ contract });",
    "export const api = withAeolia(graph, contract);",
  ].join("\n");
  const queryExpression =
    optionsForm === "positional"
      ? "api.message(undefined, recordQueryOptions())"
      : optionsForm === "branded"
        ? "api.message(queryOptions(recordQueryOptions()))"
        : "api.message(recordQueryOperand(input))";
  const operand = optionsForm === undefined ? "recordQueryOperand" : "recordQueryOptions";
  const source = [
    'import * as client from "hesperia/client";',
    "import { api, " + operand + ' } from "./' + apiFilename + '";',
    ...(onUnownedCaptureFailure ? ['import { readOutside } from "./' + apiFilename + '";'] : []),
    ...(optionsForm === "branded" ? ['import { queryOptions } from "hesperia/aeolia";'] : []),
    'import { AsyncBoundary } from "hesperia";',
    'import type { Component } from "hesperia";',
    "",
    "export let componentRuns = 0;",
    ...(optionsForm === undefined ? [] : ["export let completedQuery: string | undefined;"]),
    "export let metadataEvents: string[] = [];",
    "export let metadataInputs: { input: { id: string; nested: { label: string } }; alias: { id: string; nested: { label: string } }; nested: { label: string } }[] = [];",
    "",
    "async function App(props: Component.Props<{ queryInput: { id: string; nested: { label: string } } }>) {",
    "  componentRuns++;",
    '  const revision = client.state("initial");',
    "  const input = props.queryInput();",
    "  const inputAlias = input;",
    "  const nestedAlias = input.nested;",
    "  const message = await " + queryExpression + ";",
    ...(optionsForm === undefined ? [] : ["  completedQuery = message().message;"]),
    "  client.metadata(() => {",
    "    metadataInputs.push({ input, alias: inputAlias, nested: nestedAlias });",
    ...(onUnownedCaptureFailure ? ["    readOutside();"] : []),
    '    metadataEvents.push("metadata:" + revision());',
    "    return {",
    '      title: "Query " + message().message + " " + inputAlias.id + " " + revision(),',
    '      meta: [{ name: "ordinary-structured-query", content: inputAlias.id + ":" + revision() }],',
    "    };",
    "  });",
    "  return <>",
    '        <button id="ordinary-structured-query-update" on:click={() => revision.set("updated")}>Update</button>',
    '        <output id="ordinary-structured-query-result">{message().message}</output>',
    "  </>;",
    "}",
    "",
    "export default function Shell(props: Component.Props<{ queryInput: { id: string; nested: { label: string } } }>) {",
    "  return (",
    "    <html>",
    "      <head><title>Authored structured query title</title></head>",
    "      <body>",
    "        <AsyncBoundary fallback={<span>Loading</span>}>",
    "          <App queryInput={props.queryInput()} />",
    "        </AsyncBoundary>",
    "      </body>",
    "    </html>",
    "  );",
    "}",
  ].join("\n");
  const apiFixtureDirectory = resolve(import.meta.dir, "../../.hesperia");
  const generatedModuleDirectories: string[] = [];
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let serverQueryApi: OrdinaryStructuredQueryApiModule | undefined;
  let receiverQueryApi: OrdinaryStructuredQueryApiModule | undefined;
  let application: Awaited<ReturnType<typeof resumeServerTree>> | undefined;
  let window: Window | undefined;
  let renderPromise: ReturnType<typeof renderBufferedServer> | undefined;
  let fetchStarted = false;
  let fetchReleased = false;

  try {
    await mkdir(apiFixtureDirectory, { recursive: true });
    session = await openCheckingProject(
      [
        { filename: apiFilename, source: apiSource },
        { filename: pageFilename, source },
      ],
      { root: resolve(import.meta.dir, "../.."), documentShell: true },
    );
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity,
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity,
    });
    const pair = checkedRenderPair(server, resume);

    if (!pair)
      throw new Error("The checked structured Query source did not produce a server/resume pair");

    const page = pair.modules.find((module) => module.filename === pageFilename);
    const appPlan = page?.renderPlan.components.find((component) => component.name === "App");
    const queryStart = source.indexOf(queryExpression);

    if (!page || !appPlan || queryStart < 0)
      throw new Error("The paired render plan omitted the structured awaited Query component");

    const queryUse = authoredSourceUses(
      session,
      pageFilename,
      source,
      appPlan.continuations.flatMap((continuation) => continuation.sourceUses),
    ).find((use) => use.kind === "query" && use.span.start === queryStart);

    expect(queryUse).toMatchObject({ kind: "query", component: appPlan.id });

    if (!queryUse || "resolution" in queryUse)
      throw new Error("The structured awaited Query has no exact checked source-use identity");

    const serverPageResult = server.modules.get(pageFilename);
    const resumePageResult = resume.modules.get(pageFilename);
    const serverApiResult = server.modules.get(apiFilename);
    const resumeApiResult = resume.modules.get(apiFilename);
    const descriptorName = resumePageResult?.resumeExports?.descriptors;

    if (
      !serverPageResult ||
      !resumePageResult ||
      !serverApiResult ||
      !resumeApiResult ||
      !descriptorName
    )
      throw new Error("The structured Query pair omitted an emitted API, page, or resume module");

    const serverDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-structured-query-server-" + nonce + "-"),
    );
    const receiverDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-structured-query-receiver-" + nonce + "-"),
    );

    generatedModuleDirectories.push(serverDirectory, receiverDirectory);
    const serverApiPath = join(serverDirectory, apiFilename);
    const receiverApiPath = join(receiverDirectory, apiFilename);
    const serverPagePath = join(serverDirectory, pageFilename + ".mjs");
    const receiverPagePath = join(receiverDirectory, pageFilename + ".mjs");

    await writeFile(serverApiPath, serverApiResult.code);
    await writeFile(receiverApiPath, resumeApiResult.code);
    await writeFile(serverPagePath, serverPageResult.code);
    await writeFile(receiverPagePath, resumePageResult.code);

    const serverApi = (await import(
      pathToFileURL(serverApiPath).href
    )) as OrdinaryStructuredQueryApiModule;
    const receiverApi = (await import(
      pathToFileURL(receiverApiPath).href
    )) as OrdinaryStructuredQueryApiModule;

    serverQueryApi = serverApi;
    receiverQueryApi = receiverApi;

    if (serverApi.graph === receiverApi.graph)
      throw new Error("The generated structured server and receiver API modules reused one Graph");

    const generatedServer = (await import(
      pathToFileURL(serverPagePath).href
    )) as OrdinaryStructuredQueryPageModule;
    const generatedResume = (await import(
      pathToFileURL(receiverPagePath).href
    )) as OrdinaryStructuredQueryPageModule;
    const descriptorValue = (generatedResume as unknown as Record<string, unknown>)[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The structured generated resume descriptor export is not an array");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];
    const initialInputId = optionsForm
      ? "options-prop"
      : mutateBeforeCapture
        ? "before"
        : "structured-ready";
    const authoredInput: OrdinaryStructuredQueryInput = {
      id: initialInputId,
      nested: { label: "shared" },
    };
    let propsInputReads = 0;
    const props = Object.create(null, {
      queryInput: {
        enumerable: true,
        get() {
          propsInputReads++;

          return authoredInput;
        },
      },
    }) as { queryInput: OrdinaryStructuredQueryInput };
    const dataBinding = () => ({
      application: createDataApplication(),
      security: () => ({ kind: "none" as const }),
    });

    renderPromise = renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      maxBoundaryCount: nativeProgressivePolicyV1.maxBoundaryCount,
      dataBinding: dataBinding(),
      render(serverSession) {
        return renderServerComponent(serverSession, generatedServer.default, props);
      },
    });
    await Promise.race([
      serverApi.queryFetchStarted,
      renderPromise.then(() => {
        throw new Error("The structured Query render completed before its fetch started");
      }),
    ]);
    fetchStarted = true;

    if (mutateBeforeCapture) authoredInput.id = "after";

    serverApi.releaseQueryFetch();
    fetchReleased = true;

    if (onUnownedCaptureFailure) {
      await renderPromise.catch((reason: unknown) => {
        expect(serverApi.outsideReads).toBeGreaterThan(0);
        expect(serverApi.queryFetchInputs.length).toBe(1);
        expect(generatedResume.componentRuns).toBe(0);
        expect(receiverApi.outsideReads).toBe(0);
        expect(receiverApi.queryFetchInputs.length).toBe(0);
        onUnownedCaptureFailure(reason);

        throw reason;
      });

      throw new Error("The unowned signal unexpectedly produced a resume image");
    }

    const rendered =
      options?.form === "branded"
        ? await renderPromise.catch((reason: unknown) => {
            expect(generatedServer.completedQuery).toBe("options-ready");
            expect(serverApi.queryOptionsReads).toBe(1);
            expect(serverApi.queryKeyInputs).toStrictEqual([undefined]);
            expect(serverApi.queryFetchInputs).toStrictEqual([undefined]);
            expect(generatedResume.componentRuns).toBe(0);
            expect(receiverApi.queryOptionsReads).toBe(0);
            expect(receiverApi.queryFetchInputs).toStrictEqual([]);
            options.onCaptureFailure(reason);

            throw reason;
          })
        : await renderPromise;

    if (optionsForm === "branded")
      throw new Error("The branded Query unexpectedly produced a resume image");

    window = new Window();
    window.document.write(rendered.html);

    const target = window.document.documentElement;

    if (!target) throw new Error("The buffered structured Query document has no HTML root");

    const carrierTemplate = window.document.createElement("template");

    carrierTemplate.innerHTML = rendered.resumeCarrier;
    const encodedSnapshot = carrierTemplate.content.querySelector(
      "script[data-hesperia-resume]",
    )?.textContent;

    if (!encodedSnapshot)
      throw new Error("The buffered structured Query response has no resume image");

    const snapshot = JSON.parse(encodedSnapshot) as Parameters<typeof resumeServerTree>[1];
    const transfer = snapshot.graph.requiredTransfer as
      | {
          readonly image?: {
            readonly graphs?: readonly unknown[];
            readonly stores?: readonly {
              readonly slot?: unknown;
              readonly kind?: unknown;
              readonly graph?: unknown;
              readonly bound?: unknown;
              readonly key?: unknown;
            }[];
            readonly callers?: readonly {
              readonly slot?: unknown;
              readonly store?: unknown;
              readonly window?: unknown;
            }[];
          };
          readonly queries?: readonly OrdinaryStructuredQueryRow[];
        }
      | undefined;

    if (
      !transfer?.image ||
      !Array.isArray(transfer.image.graphs) ||
      !Array.isArray(transfer.image.stores) ||
      !Array.isArray(transfer.image.callers) ||
      !Array.isArray(transfer.queries)
    )
      throw new Error("The structured response omitted its real Query-to-Native correspondence");

    const queryRows = transfer.queries.filter((row) => row.useId === queryUse.id);

    if (queryRows.length === 0)
      throw new Error("The structured Native capture has no row for the checked awaited Query use");

    const argumentRows = queryRows.filter((row) => Array.isArray(row.callArguments));

    if (argumentRows.length !== 1)
      throw new Error("The structured Query use has no unique actual call-argument row");

    const argumentRow = argumentRows[0]!;

    if (
      argumentRow.useId !== queryUse.id ||
      argumentRow.componentId !== appPlan.id ||
      typeof argumentRow.ownerId !== "string" ||
      !argumentRow.ownerId ||
      argumentRow.phase !== "acquired" ||
      argumentRow.role !== "raw" ||
      !Array.isArray(argumentRow.callArguments) ||
      argumentRow.callArguments.length !== (optionsForm === "positional" ? 2 : 1) ||
      argumentRow.argumentArity !== (optionsForm === "positional" ? 2 : 1) ||
      argumentRow.inputSupplied !== true ||
      argumentRow.optionsSupplied !== (optionsForm === "positional")
    )
      throw new Error("The structured Query argument row lost its authentic original tuple");

    for (const row of queryRows) {
      if (
        row.componentId !== appPlan.id ||
        row.phase !== "acquired" ||
        row.role !== "raw" ||
        typeof row.graph !== "number" ||
        !Number.isSafeInteger(row.graph) ||
        row.graph < 0 ||
        row.graph >= transfer.image.graphs.length
      )
        throw new Error(
          "The structured Query row lost its checked call tuple or Native coordinates",
        );

      let storeSlot: string | undefined;

      if (typeof row.storeSlot === "string") {
        storeSlot = row.storeSlot;
      } else if (typeof row.callerSlot === "string") {
        const caller = transfer.image.callers.find(
          (candidate) => candidate.slot === row.callerSlot,
        );

        if (typeof caller?.store !== "string")
          throw new Error("The structured Query caller slot has no Native store target");

        storeSlot = caller.store;
      }

      if (!storeSlot)
        throw new Error("The structured Query row has no actual Native store or caller slot");

      const store = transfer.image.stores.find((candidate) => candidate.slot === storeSlot);

      if (
        !store ||
        store.kind !== "query" ||
        store.graph !== row.graph ||
        store.bound !== false ||
        store.key !== (optionsForm ? "options-ready" : initialInputId)
      )
        throw new Error("The structured Query row does not resolve to its same-image raw store");
    }

    if (optionsForm === "positional") {
      const [input, settings] = argumentRow.callArguments;

      expect(input).toStrictEqual({ type: "undefined" });

      if (!settings || settings.type !== "reference" || !Number.isSafeInteger(settings.value))
        throw new Error("The ordinary Query lost its original positional options reference");

      expect(snapshot.graph.objects[settings.value]).toMatchObject({
        type: "object",
        properties: [{ key: "revalidateAfterMs", value: 600_000 }],
      });

      const callers = transfer.image.callers.filter((entry) =>
        queryRows.some(
          (row) => row.callerSlot === entry.slot && row.ownerId === argumentRow.ownerId,
        ),
      );

      expect(callers).toHaveLength(1);
      expect(callers[0]?.window).toStrictEqual({ kind: "finite", milliseconds: 600_000 });
    }

    let resumeError: unknown;

    if (mutateBeforeCapture) {
      try {
        application = await resumeServerTree(target as unknown as Element, snapshot, descriptors, {
          dataBinding: dataBinding(),
        });
      } catch (error) {
        resumeError = error;
      }
    } else {
      application = await resumeServerTree(target as unknown as Element, snapshot, descriptors, {
        dataBinding: dataBinding(),
      });
      await application.settled();

      const updateButton = window.document.querySelector(
        "#ordinary-structured-query-update",
      ) as HTMLButtonElement | null;

      if (!updateButton)
        throw new Error("The structured Query response omitted its metadata update control");

      updateButton.click();
      await application.settled();
    }

    return {
      authoredInput,
      initialInputId,
      propsInputReads,
      queryRows,
      serverApi,
      receiverApi,
      serverPage: generatedServer,
      receiverPage: generatedResume,
      ...(optionsForm === "positional"
        ? {
            receivedQuery: window.document.querySelector("#ordinary-structured-query-result")
              ?.textContent,
            updatedTitle: window.document.title,
          }
        : {}),
      resumeError,
    };
  } finally {
    if (renderPromise && fetchStarted && !fetchReleased && serverQueryApi) {
      serverQueryApi.releaseQueryFetch();

      try {
        await renderPromise;
      } catch {}
    }

    if (application) await application.dispose();
    window?.close();
    if (session) await session.dispose();
    receiverQueryApi?.graph.dispose();
    serverQueryApi?.graph.dispose();

    for (const directory of generatedModuleDirectories.reverse())
      await rm(directory, { recursive: true, force: true });
  }
}

test("ordinary generated Query metadata refuses a signal without an issued source", async () => {
  const failures: unknown[] = [];
  let refusal: unknown;

  try {
    await runOrdinaryStructuredQueryScenario(false, undefined, (error) => failures.push(error));
  } catch (error) {
    refusal = error;
  }

  expect(failures.length).toBe(1);
  expect(refusal === failures[0]).toBe(true);

  const messages = ordinaryStructuredErrorMessages(refusal, "resume-source");

  const receiptFault =
    "A reached native source has no actual first-party constructor or Data receipt";

  expect(
    messages.some((message) => message === receiptFault || message === receiptFault + " (state)"),
  ).toBe(true);
});

test("ordinary generated Query preserves shared structured argument aliases in one arena", async () => {
  const result = await runOrdinaryStructuredQueryScenario(false);
  const receiverInput = result.receiverApi.queryKeyInputs[0];
  const receiverMetadataInput = result.receiverPage.metadataInputs[0];

  expect(result.serverPage.componentRuns).toBe(1);
  expect(result.receiverPage.componentRuns).toBe(0);
  expect(result.propsInputReads).toBe(1);
  expect(result.serverApi.queryOperandInputs).toHaveLength(1);
  expect(result.serverApi.queryOperandInputs[0]).toBe(result.authoredInput);
  expect(result.serverApi.queryKeyInputs).toHaveLength(1);
  expect(result.serverApi.queryKeyInputs[0]).toBe(result.authoredInput);
  expect(result.serverApi.queryKeySnapshots).toStrictEqual([
    { id: "structured-ready", label: "shared" },
  ]);
  expect(result.serverApi.queryFetchInputs).toHaveLength(1);
  expect(result.serverApi.queryFetchInputs[0]).toBe(result.authoredInput);
  expect(result.serverApi.queryFetchSnapshots).toStrictEqual([
    { id: "structured-ready", label: "shared" },
  ]);
  expect(result.receiverApi.queryOperandInputs).toStrictEqual([]);
  expect(result.receiverApi.queryFetchInputs).toStrictEqual([]);
  expect(result.receiverApi.queryKeyInputs).toHaveLength(1);
  expect(result.receiverApi.queryKeySnapshots).toStrictEqual([
    { id: "structured-ready", label: "shared" },
  ]);
  expect(receiverInput).toEqual(result.authoredInput);
  expect(receiverInput).not.toBe(result.authoredInput);
  expect(result.serverPage.metadataInputs).toHaveLength(1);
  expect(result.serverPage.metadataInputs[0]?.input).toBe(result.authoredInput);
  expect(result.serverPage.metadataInputs[0]?.alias).toBe(result.authoredInput);
  expect(result.receiverPage.metadataInputs).toHaveLength(1);
  expect(receiverMetadataInput?.input).toBe(receiverMetadataInput?.alias);
  expect(receiverMetadataInput?.input).toBe(receiverInput);
  expect(receiverMetadataInput?.nested).toBe(receiverInput?.nested);
  expect(receiverMetadataInput?.input.nested).toBe(receiverInput?.nested);
  expect(result.receiverPage.metadataEvents).toStrictEqual(["metadata:updated"]);
  expect(result.receiverApi.queryKeyInputs).toHaveLength(1);
  expect(result.queryRows.length).toBeGreaterThan(0);
  expect(result.resumeError).toBeUndefined();
});

test("ordinary generated Query rejects a retained argument mutated away from its Native key", async () => {
  const result = await runOrdinaryStructuredQueryScenario(true);
  const receiverInput = result.receiverApi.queryKeyInputs[0];

  expect(result.authoredInput.id).toBe("after");
  expect(result.propsInputReads).toBe(1);
  expect(result.serverApi.queryOperandInputs).toHaveLength(1);
  expect(result.serverApi.queryOperandInputs[0]).toBe(result.authoredInput);
  expect(result.serverApi.queryKeySnapshots).toStrictEqual([{ id: "before", label: "shared" }]);
  expect(result.serverApi.queryFetchSnapshots).toStrictEqual([{ id: "before", label: "shared" }]);
  expect(result.receiverApi.queryOperandInputs).toStrictEqual([]);
  expect(result.receiverApi.queryFetchInputs).toStrictEqual([]);
  expect(result.receiverApi.queryKeyInputs).toHaveLength(1);
  expect(receiverInput?.id).toBe("after");
  expect(result.receiverApi.queryKeySnapshots).toStrictEqual([{ id: "after", label: "shared" }]);
  expect(result.serverPage.componentRuns).toBe(1);
  expect(result.receiverPage.componentRuns).toBe(0);
  expect(result.serverPage.metadataInputs).toHaveLength(1);
  expect(result.serverPage.metadataInputs[0]?.input).toBe(result.authoredInput);
  expect(result.receiverPage.metadataInputs).toStrictEqual([]);
  expect(result.queryRows.length).toBeGreaterThan(0);
  expect(result.resumeError).toBeInstanceOf(TypeError);
  expect(ordinaryStructuredErrorMessages(result.resumeError)).toStrictEqual([
    "Required Store slot has no genuine matching claim",
  ]);
});

test("ordinary generated Query replays positional options without reevaluating the operand", async () => {
  const result = await runOrdinaryStructuredQueryScenario(false, { form: "positional" });

  expect(result.serverPage.completedQuery).toBe("options-ready");
  expect(result.serverApi.queryOptionsReads).toBe(1);
  expect(result.serverApi.queryKeyInputs).toStrictEqual([undefined]);
  expect(result.serverApi.queryFetchInputs).toStrictEqual([undefined]);
  expect(result.receiverApi.queryOptionsReads).toBe(0);
  expect(result.receiverApi.queryKeyInputs).toStrictEqual([undefined]);
  expect(result.receiverApi.queryFetchInputs).toStrictEqual([]);
  expect(result.receiverPage.componentRuns).toBe(0);
  expect(result.receivedQuery).toBe("options-ready");
  expect(result.receiverPage.metadataEvents).toStrictEqual(["metadata:updated"]);
  expect(result.updatedTitle).toBe("Query options-ready options-prop updated");
});

test("ordinary generated Query refuses branded options during capture", async () => {
  const failures: unknown[] = [];
  let captureError: unknown;

  try {
    await runOrdinaryStructuredQueryScenario(false, {
      form: "branded",
      onCaptureFailure: (error) => failures.push(error),
    });
  } catch (error) {
    captureError = error;
  }

  expect(failures).toHaveLength(1);
  expect(captureError).toBe(failures[0]);
  expect(ordinaryStructuredErrorMessages(captureError, "resume-transfer")).toContain(
    "Required resume data contains a symbol property",
  );
});

function inspectCaptureRecords(snapshot: Parameters<typeof resumeServerTree>[1]): unknown {
  const { graph, identity } = snapshot;

  preflightOrdinaryServerResumeGraph(graph, identity);

  if (
    !graph.objects.some(
      (entry) => entry.type === "native-reference" || entry.type === "render-reference",
    )
  )
    return decodeResumeGraph(graph);

  expect(() => decodeResumeGraph(graph)).toThrow(
    "Rendered resume data requires an active response claim",
  );

  const records = new Map<number, object>();

  function read(value: ResumeValue): unknown {
    if (value === null || typeof value !== "object") return value;
    if (value.type === "undefined") return undefined;

    if (value.type !== "reference")
      throw new Error("Expected an ordinary capture field or a record reference");

    const index = value.value;
    const existing = records.get(index);

    if (existing) return existing;

    const entry = graph.objects[index];

    if (!entry || (entry.type !== "object" && entry.type !== "array"))
      throw new Error("Capture inspection cannot resolve a rendered or non-record value");

    const record: object = entry.type === "array" ? [] : Object.create(null);

    if (entry.type === "array") Object.defineProperty(record, "length", { value: entry.length });

    records.set(index, record);

    for (const property of entry.properties)
      Object.defineProperty(record, property.key, {
        enumerable: property.enumerable,
        get: () => read(property.value),
      });

    return record;
  }

  return read(graph.root);
}

test("ordinary generated metadata restores two Feed calls sharing one positioned Store", async () => {
  await runOrdinaryGeneratedFeedMetadataOwner("accepted");
});

test("ordinary generated metadata reports a rejected Feed acknowledgement to both Owners when the first observer throws", async () => {
  await runOrdinaryGeneratedFeedMetadataOwner("refused");
});

async function runOrdinaryGeneratedFeedMetadataOwner(
  outcome: "accepted" | "refused",
): Promise<void> {
  const refused = outcome === "refused";
  const nonce = randomUUID();
  const apiFilename = "ordinary-feed-api-" + nonce + ".ts";
  const filename = "app.tsx";
  const renderIdentity = "ordinary-generated-feed-metadata-" + nonce;
  const apiSource = [
    'import { createGraph, createPositionedStream, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    "",
    "export const feedOperandInputs: string[] = [];",
    "export const feedKeyInputs: string[] = [];",
    "export const feedOpenInputs: string[] = [];",
    "export const feedFirstPullInputs: string[] = [];",
    "let resolveFirstPull!: () => void;",
    "export const firstPullStarted = new Promise<void>((resolve) => {",
    "  resolveFirstPull = resolve;",
    "});",
    "let resolveFirstEvent!: (event: { position: number; value: { value: string } }) => void;",
    "const firstEvent = new Promise<{ position: number; value: { value: string } }>((resolve) => {",
    "  resolveFirstEvent = resolve;",
    "});",
    "let firstEventReleased = false;",
    "export function releaseFirstEvent(): void {",
    "  if (firstEventReleased) return;",
    "  firstEventReleased = true;",
    '  resolveFirstEvent({ position: 1, value: { value: "landed" } });',
    "}",
    "let resolveFeedTail!: () => void;",
    "const feedTail = new Promise<void>((resolve) => {",
    "  resolveFeedTail = resolve;",
    "});",
    "let feedTailReleased = false;",
    "export function releaseFeedTail(): void {",
    "  if (feedTailReleased) return;",
    "  feedTailReleased = true;",
    "  resolveFeedTail();",
    "}",
    "export const readerRequests: { input: string; after: number }[] = [];",
    "export const readerAcks: number[] = [];",
    "export const readerReleases: string[] = [];",
    "export const readerUses: { phase: string; reader: object }[] = [];",
    "export const feedOpenAfter: number[] = [];",
    "let signalReaderRequested!: () => void;",
    "export const readerRequested = new Promise<void>((resolve) => { signalReaderRequested = resolve; });",
    "let allowReader!: () => void;",
    "const readerGate = new Promise<void>((resolve) => { allowReader = resolve; });",
    "export function releaseReaderGate(): void { allowReader(); }",
    "let signalReaderRelease!: () => void;",
    "export const readerReleaseStarted = new Promise<void>((resolve) => { signalReaderRelease = resolve; });",
    "let allowReaderRelease!: () => void;",
    "const readerReleaseGate = new Promise<void>((resolve) => { allowReaderRelease = resolve; });",
    "export function releaseReaderReleaseGate(): void { allowReaderRelease(); }",
    "let resolveSecondEvent!: (event: { position: number; value: { value: string } }) => void;",
    "const secondEvent = new Promise<{ position: number; value: { value: string } }>((resolve) => { resolveSecondEvent = resolve; });",
    'export function releaseSecondEvent(): void { resolveSecondEvent({ position: 2, value: { value: "next" } }); }',
    "let signalRepeat!: () => void;",
    "const repeat = new Promise<void>((resolve) => { signalRepeat = resolve; });",
    "export function releaseRepeat(): void { signalRepeat(); }",
    'export const deliveryFailure = new Error("Third position refused by provider");',
    "let releaseFourth!: () => void;",
    "const fourth = new Promise<void>((resolve) => { releaseFourth = resolve; });",
    "export function requestFourth(): void { releaseFourth(); }",
    "let seenFourth!: (flag: boolean) => void;",
    "export const fourthProgress = new Promise<boolean>((resolve) => { seenFourth = resolve; });",
    "let signalRepeatAck!: () => void;",
    "export const repeatAcknowledged = new Promise<void>((resolve) => { signalRepeatAck = resolve; });",
    "let signalSecondAck!: () => void;",
    "export const secondAcknowledged = new Promise<void>((resolve) => { signalSecondAck = resolve; });",
    "export function recordFeedOperand(channel: string): string {",
    "  feedOperandInputs.push(channel);",
    "  return channel;",
    "}",

    "type FeedReader = { input: string; after: number; lifetime: AbortController };",
    "const events = createPositionedStream<string, { value: string }, string, number, FeedReader>({",
    '  name: "ordinary-metadata-feed",',
    "  key: (channel: string) => {",
    "    feedKeyInputs.push(channel);",
    "    return channel;",
    "  },",
    "  source: {",
    "    open(channel: string, options) {",
    "      feedOpenInputs.push(channel);",
    "      const after = options.after ?? 0;",
    "      feedOpenAfter.push(after);",
    "      return (async function* () {",
    "        if (after === 0) {",
    "          feedFirstPullInputs.push(channel);",
    "          resolveFirstPull();",
    "          yield await firstEvent;",
    "        } else if (after === 1 && options.reader) {",
    '          readerUses.push({ phase: "open", reader: options.reader });',
    "          const frame = await secondEvent;",
    "          yield frame;",
    "          await repeat;",
    "          if (!options.abortSignal.aborted) yield { position: 3, value: frame.value };",
    ...(refused
      ? [
          "          if (!options.abortSignal.aborted) await Promise.race([fourth, new Promise<void>((resolve) => options.abortSignal.addEventListener('abort', () => resolve(), { once: true }))]);",
          "          if (!options.abortSignal.aborted) {",
          "            yield { position: 4, value: { value: 'late' } };",
          "            seenFourth(true);",
          "          } else seenFourth(false);",
        ]
      : []),
    "        } else {",
    '          throw new Error("Unexpected positioned Feed open boundary");',
    "        }",
    "        if (!options.abortSignal.aborted)",
    '          await Promise.race([feedTail, new Promise<void>((resolve) => options.abortSignal.addEventListener("abort", () => resolve(), { once: true }))]);',
    "      })();",
    "    },",
    "    async acquireReader({ input, signal, checkpoint }) {",
    "      const after = checkpoint.boundary.after;",
    "      let revoked = signal.aborted;",
    "      const onAbort = () => { revoked = true; };",
    '      signal.addEventListener("abort", onAbort, { once: true });',
    "      readerRequests.push({ input, after });",
    "      signalReaderRequested();",
    "      await readerGate;",
    '      signal.removeEventListener("abort", onAbort);',
    "      const lifetime = new AbortController();",
    "      if (revoked) lifetime.abort(signal.reason);",
    "      const reader = { input, after, lifetime };",
    '      readerUses.push({ phase: "acquire", reader });',
    "      return { reader };",
    "    },",
    '    readerLifetime: (_input, reader, _after) => { readerUses.push({ phase: "lifetime", reader }); return { signal: reader.lifetime.signal }; },',
    "    validateReader: (input, reader, after, _checkpoint, _seed) => reader.input === input && reader.after === after && !reader.lifetime.signal.aborted,",
    "    isReaderCurrent: (input, reader, after, _seed) => reader.input === input && reader.after === after && !reader.lifetime.signal.aborted,",
    "    acknowledge: (_input, reader, receipt) => {",
    '      readerUses.push({ phase: "ack", reader });',
    "      readerAcks.push(receipt.position);",
    "      if (receipt.position === 2) signalSecondAck();",
    refused
      ? "      if (receipt.position === 3) { signalRepeatAck(); throw deliveryFailure; }"
      : "      if (receipt.position === 3) signalRepeatAck();",
    "    },",
    '    releaseReader: (input, reader) => { readerUses.push({ phase: "release", reader }); reader.lifetime.abort(); readerReleases.push(input); signalReaderRelease(); return readerReleaseGate; },',
    "  },",
    "});",
    'const contract = defineContract({ namespace: "ordinary-metadata-feed", operations: { events } });',
    "export const reported: unknown[] = [];",
    refused
      ? "export const graph = createGraph({ contract, onUnobservedFault: error => { reported.push(error); } });"
      : "export const graph = createGraph({ contract });",
    "export const api = withAeolia(graph, contract);",
  ].join("\n");
  const feedExpression = "api.events(recordFeedOperand(props.channel()))";
  const apiImports = "api, recordFeedOperand";
  const pageLines = [
    'import * as client from "hesperia/client";',
    "import { " + apiImports + ' } from "./' + apiFilename + '";',
    'import type { Component } from "hesperia";',
    "",
    "export let componentRuns = 0;",
    "export let metadataEvents: string[] = [];",
    "",
    "export default function App(props: Component.Props<{ channel: string }>) {",
    "  componentRuns++;",
    "  const feed = " + feedExpression + ";",
    "  const otherFeed = " + feedExpression + ";",
    '  const firstProjection = feed.project({ kind: "reduce", initial: "", step: (value, event) => value + "[" + event.value + "]" });',
    '  const secondProjection = otherFeed.project({ kind: "reduce", initial: "", step: (value, event) => value + "{" + event.value + "}" });',
    "  client.metadata(() => {",
    '    const value = feed.value()?.value ?? "empty";',
    '    metadataEvents.push("metadata:" + value);',
    "    return {",
    '      title: "Feed " + value,',
    '      meta: [{ name: "feed-metadata", content: value }, { name: "first-projection", content: firstProjection.value() }, { name: "second-projection", content: secondProjection.value() }],',
    "    };",
    "  });",
    "  return (",
    "    <html>",
    "      <head>",
    '        <title id="feed-metadata-title">Authored feed title</title>',
    '        <meta id="feed-metadata-literal" name="feed-metadata-literal" content="keep" />',
    "      </head>",
    "      <body>",
    '        <output id="feed-value">{feed.value()?.value ?? "empty"}</output>',
    ...(refused
      ? [
          '        <output id="first-state">{feed.status()}</output>',
          '        <output id="second-state">{otherFeed.status()}</output>',
          '        <output id="first-projection-state">{firstProjection.status()}</output>',
          '        <output id="second-projection-state">{secondProjection.status()}</output>',
        ]
      : []),
    '        <output id="first-projection">{firstProjection.value()}</output>',
    '        <output id="second-projection">{secondProjection.value()}</output>',
    ...(refused ? ['        <Another channel="room" />'] : []),

    "      </body>",
    "    </html>",
    "  );",
    "}",
    ...(refused
      ? [
          "function Another(props: Component.Props<{ channel: string }>) {",
          "  componentRuns++;",
          "  const thirdFeed = " + feedExpression + ";",
          '  return <section><output id="child-value">{thirdFeed.value()?.value ?? "empty"}</output><output id="child-state">{thirdFeed.status()}</output></section>;',
          "}",
        ]
      : []),
  ];
  const pageSource = pageLines.join("\n");
  const session = await openCheckingProject(
    [
      { filename: apiFilename, source: apiSource },
      { filename, source: pageSource },
    ],
    { root: resolve(import.meta.dir, "../.."), documentShell: true },
  );
  const apiFixtureDirectory = resolve(import.meta.dir, "../../.hesperia");
  const generatedModuleDirectories: string[] = [];
  const windows: Window[] = [];
  const applications: Awaited<ReturnType<typeof resumeServerTree>>[] = [];

  type FeedApiModule = {
    readonly graph: { dispose(): void };
    readonly feedOperandInputs: string[];
    readonly feedKeyInputs: string[];
    readonly feedOpenInputs: string[];
    readonly feedFirstPullInputs: string[];
    readonly feedOpenAfter: number[];
    readonly readerRequests: { input: string; after: number }[];
    readonly readerAcks: number[];
    readonly readerReleases: string[];
    readonly readerUses: { phase: string; reader: object }[];
    readonly readerRequested: Promise<void>;
    readonly readerReleaseStarted: Promise<void>;
    readonly secondAcknowledged: Promise<void>;
    readonly fourthProgress: Promise<boolean>;
    requestFourth(): void;
    readonly deliveryFailure: Error;
    readonly reported: unknown[];
    readonly repeatAcknowledged: Promise<void>;
    readonly firstPullStarted: Promise<void>;
    releaseReaderGate(): void;
    releaseReaderReleaseGate(): void;
    releaseSecondEvent(): void;
    releaseRepeat(): void;
    releaseFirstEvent(): void;
    releaseFeedTail(): void;
  };
  let serverApi: FeedApiModule | undefined;
  let receiverApi: FeedApiModule | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;
  const cleanupErrors: unknown[] = [];

  type RenderOutcome =
    | {
        readonly kind: "rendered";
        readonly value: Awaited<ReturnType<typeof renderBufferedServer>>;
      }
    | { readonly kind: "failed"; readonly error: unknown };
  let renderOutcomePromise: Promise<RenderOutcome> | undefined;
  let renderOutcomeConsumed = false;

  type ResumeOutcome =
    | { readonly kind: "resumed"; readonly value: Awaited<ReturnType<typeof resumeServerTree>> }
    | { readonly kind: "failed"; readonly error: unknown }
    | { readonly kind: "late-disposed" }
    | { readonly kind: "late-disposal-failed"; readonly error: unknown };
  let resumeOutcomePromise: Promise<ResumeOutcome> | undefined;
  let resumeOutcomeConsumed = false;
  let renderAbortController: AbortController | undefined;
  let publicRenderSettled = false;
  let publicResumeSettled = false;
  let cleanupStarted = false;
  let cleanupAbortReason: Error | undefined;
  const withFeedDeadline = async <T>(promise: Promise<T>, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(label + " timed out")), 10_000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity,
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity,
    });
    const pair = checkedRenderPair(server, resume);

    if (!pair)
      throw new Error("The checked positioned Feed source did not produce a server/resume pair");

    const page = pair.modules.find((module) => module.filename === filename);
    const appPlan = page?.renderPlan.components.find((component) => component.name === "App");
    const feedStart = pageSource.indexOf(feedExpression);

    if (!page || !appPlan || feedStart < 0)
      throw new Error("The paired render plan omitted the base Feed component");

    const checkedUses = authoredSourceUses(
      session,
      filename,
      pageSource,
      appPlan.continuations.flatMap((continuation) => continuation.sourceUses),
    );
    const feedUse = checkedUses.find((use) => use.kind === "feed" && use.span.start === feedStart);

    expect(feedUse).toMatchObject({ kind: "feed", component: appPlan.id });

    if (!feedUse) throw new Error("The base Feed call has no checked source-use identity");

    const otherFeedStart = pageSource.indexOf(feedExpression, feedStart + feedExpression.length);
    const firstProjectionStart = pageSource.indexOf("feed.project({ kind:");
    const secondProjectionStart = pageSource.indexOf("otherFeed.project({ kind:");
    const otherFeedUse = checkedUses.find(
      (use) => use.kind === "feed" && use.span.start === otherFeedStart,
    );
    const firstProjectionUse = checkedUses.find(
      (use) => use.kind === "feed" && use.span.start === firstProjectionStart,
    );
    const secondProjectionUse = checkedUses.find(
      (use) => use.kind === "feed" && use.span.start === secondProjectionStart,
    );

    if (
      otherFeedStart < 0 ||
      firstProjectionStart < 0 ||
      secondProjectionStart < 0 ||
      !otherFeedUse ||
      !firstProjectionUse ||
      !secondProjectionUse
    )
      throw new Error("The generated two-group Feed scenario lost a checked source use");

    expect(
      new Set([feedUse.id, otherFeedUse.id, firstProjectionUse.id, secondProjectionUse.id]).size,
    ).toBe(4);

    const serverPageResult = server.modules.get(filename);
    const resumePageResult = resume.modules.get(filename);
    const serverApiResult = server.modules.get(apiFilename);
    const resumeApiResult = resume.modules.get(apiFilename);
    const descriptorName = resumePageResult?.resumeExports?.descriptors;

    if (
      !serverPageResult ||
      !resumePageResult ||
      !serverApiResult ||
      !resumeApiResult ||
      !descriptorName
    )
      throw new Error("The generated Feed pair omitted a page, API, or resume descriptor");

    await mkdir(apiFixtureDirectory, { recursive: true });
    const serverModuleDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-feed-server-" + nonce + "-"),
    );
    const receiverModuleDirectory = await mkdtemp(
      join(apiFixtureDirectory, "ordinary-feed-receiver-" + nonce + "-"),
    );

    generatedModuleDirectories.push(serverModuleDirectory, receiverModuleDirectory);
    const serverApiPath = join(serverModuleDirectory, apiFilename);
    const receiverApiPath = join(receiverModuleDirectory, apiFilename);
    const serverPagePath = join(serverModuleDirectory, filename + ".mjs");
    const receiverPagePath = join(receiverModuleDirectory, filename + ".mjs");

    await writeFile(serverApiPath, serverApiResult.code);
    await writeFile(receiverApiPath, resumeApiResult.code);
    await writeFile(serverPagePath, serverPageResult.code);
    await writeFile(receiverPagePath, resumePageResult.code);
    serverApi = (await import(pathToFileURL(serverApiPath).href)) as FeedApiModule;
    receiverApi = (await import(pathToFileURL(receiverApiPath).href)) as FeedApiModule;

    if (serverApi.graph === receiverApi.graph)
      throw new Error("The generated server and receiver Feed modules reused one Graph");

    const generatedServer = (await import(pathToFileURL(serverPagePath).href)) as {
      default: Component<{ channel: string }>;
      componentRuns: number;
      metadataEvents: string[];
    };
    const generatedResume = (await import(pathToFileURL(receiverPagePath).href)) as Record<
      string,
      unknown
    > & {
      componentRuns: number;
      metadataEvents: string[];
    };
    const descriptorValue = generatedResume[descriptorName];

    if (!Array.isArray(descriptorValue))
      throw new Error("The generated Feed resume descriptor export is not an array");

    const descriptors = descriptorValue as ComponentResumeDescriptor[];
    let channelReads = 0;
    const props = Object.create(null, {
      channel: {
        enumerable: true,
        get() {
          channelReads++;
          return "room";
        },
      },
    }) as { channel: string };
    const dataBinding = () => ({
      application: createDataApplication(),
      security: () => ({ kind: "none" as const }),
    });

    renderAbortController = new AbortController();
    const firstPullSignal = serverApi.firstPullStarted.then(() => "first-pull" as const);
    const pendingRender = renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      dataBinding: dataBinding(),
      signal: renderAbortController.signal,
      render(serverSession) {
        return renderServerComponent(serverSession, generatedServer.default, props);
      },
    }).then(
      (value) => {
        publicRenderSettled = true;
        return { kind: "rendered" as const, value };
      },
      (error: unknown) => {
        publicRenderSettled = true;
        return { kind: "failed" as const, error };
      },
    );

    renderOutcomePromise = pendingRender;

    const firstProgress = await withFeedDeadline(
      Promise.race([firstPullSignal, pendingRender.then(() => "render-finished" as const)]),
      "Generated Feed first pull",
    );

    expect(firstProgress).toBe("first-pull");
    expect(publicRenderSettled).toBe(false);
    expect(generatedServer.metadataEvents).toStrictEqual([]);
    expect(serverApi.feedOpenInputs).toStrictEqual(["room"]);
    expect(serverApi.feedFirstPullInputs).toStrictEqual(["room"]);
    expect(serverApi.feedKeyInputs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(serverApi.feedKeyInputs)).toStrictEqual(new Set(["room"]));
    serverApi.releaseFirstEvent();

    const renderOutcome = await withFeedDeadline(pendingRender, "Generated Feed render");

    renderOutcomeConsumed = true;
    if (renderOutcome.kind === "failed") throw renderOutcome.error;
    const rendered = renderOutcome.value;

    const expectedInputs = refused ? ["room", "room", "room"] : ["room", "room"];

    expect(generatedServer.componentRuns).toBe(refused ? 2 : 1);
    expect(channelReads).toBe(1);
    expect(serverApi.feedOperandInputs).toStrictEqual(expectedInputs);
    expect(generatedServer.metadataEvents).toContain("metadata:landed");
    expect(generatedServer.metadataEvents).not.toContain("metadata:empty");
    expect(receiverApi.feedOperandInputs).toStrictEqual([]);
    expect(receiverApi.feedOpenInputs).toStrictEqual([]);

    const window = new Window();

    windows.push(window);
    window.document.write(rendered.html);
    const document = window.document;
    const target = document.documentElement;

    if (!target) throw new Error("The buffered Feed document has no HTML root");

    const carrierTemplate = document.createElement("template");

    carrierTemplate.innerHTML = rendered.resumeCarrier;
    const encodedSnapshot = carrierTemplate.content.querySelector(
      "script[data-hesperia-resume]",
    )?.textContent;

    if (!encodedSnapshot) throw new Error("The buffered Feed response has no resume image");

    const snapshot = JSON.parse(encodedSnapshot) as Parameters<typeof resumeServerTree>[1];

    expect(snapshot.identity).toBe(rendered.identity);

    type FeedTransferRow = {
      readonly ownerId?: unknown;
      readonly useId?: unknown;
      readonly componentId?: unknown;
      readonly graph?: unknown;
      readonly group?: unknown;
      readonly storeSlot?: unknown;
      readonly projection?: unknown;
      readonly baseUseId?: unknown;
      readonly primary?: unknown;
      readonly callArguments?: readonly unknown[];
      readonly argumentArity?: unknown;
      readonly inputSupplied?: unknown;
      readonly optionsSupplied?: unknown;
    };
    const requiredTransfer = snapshot.graph.requiredTransfer as
      | {
          readonly image?: {
            readonly graphs?: readonly unknown[];
            readonly stores?: readonly {
              readonly slot?: unknown;
              readonly kind?: unknown;
              readonly graph?: unknown;
            }[];
          };
          readonly feeds?: readonly FeedTransferRow[];
        }
      | undefined;

    if (
      !requiredTransfer?.image ||
      !Array.isArray(requiredTransfer.image.graphs) ||
      !Array.isArray(requiredTransfer.image.stores) ||
      !Array.isArray(requiredTransfer.feeds)
    )
      throw new Error("The generated Feed capture omitted its actual Native source rows");

    const appRecordsValue = inspectCaptureRecords(snapshot);

    if (!Array.isArray(appRecordsValue))
      throw new Error("The Feed response graph did not decode to actual component records");

    type DecodedFeedRecord = {
      readonly owner?: unknown;
      readonly componentId?: unknown;
      readonly captures?: readonly Record<string, unknown>[];
    };
    const appRecords = appRecordsValue.filter(
      (record): record is DecodedFeedRecord =>
        typeof record === "object" &&
        record !== null &&
        (record as DecodedFeedRecord).componentId === appPlan.id,
    );
    const appRecord = appRecords[0];

    if (!appRecord || typeof appRecord.owner !== "string" || !Array.isArray(appRecord.captures))
      throw new Error("The actual Feed App capture has no decoded Owner record");

    const feedRows = requiredTransfer.feeds.filter((row) => row.useId === feedUse.id);
    const otherFeedRows = requiredTransfer.feeds.filter((row) => row.useId === otherFeedUse.id);
    const firstProjectionRows = requiredTransfer.feeds.filter(
      (row) => row.useId === firstProjectionUse.id,
    );
    const secondProjectionRows = requiredTransfer.feeds.filter(
      (row) => row.useId === secondProjectionUse.id,
    );

    if (
      feedRows.length !== 1 ||
      otherFeedRows.length !== 1 ||
      firstProjectionRows.length !== 1 ||
      secondProjectionRows.length !== 1
    )
      throw new Error("The Native image lost an actual two-group Feed source row");

    const baseFeedRow = feedRows[0]!;
    const otherBaseFeedRow = otherFeedRows[0]!;
    const firstProjectionRow = firstProjectionRows[0]!;
    const secondProjectionRow = secondProjectionRows[0]!;

    expect(baseFeedRow.ownerId).toBe(appRecord.owner);
    expect(baseFeedRow.componentId).toBe(appPlan.id);
    expect(baseFeedRow.projection).toBeUndefined();
    expect(baseFeedRow.argumentArity).toBe(1);
    expect(baseFeedRow.inputSupplied).toBe(true);
    expect(baseFeedRow.optionsSupplied).toBe(false);
    expect(baseFeedRow.callArguments).toStrictEqual(["room"]);
    expect(typeof baseFeedRow.group).toBe("string");
    expect(typeof baseFeedRow.storeSlot).toBe("string");

    const baseGroupRows = requiredTransfer.feeds.filter((row) => row.group === baseFeedRow.group);

    expect(otherBaseFeedRow.group).toBe(baseFeedRow.group);
    expect(otherBaseFeedRow.storeSlot).toBe(baseFeedRow.storeSlot);
    expect(otherBaseFeedRow.projection).toBeUndefined();
    expect(otherBaseFeedRow.callArguments).toStrictEqual(["room"]);
    expect(firstProjectionRow.group).toBe(baseFeedRow.group);
    expect(secondProjectionRow.group).toBe(baseFeedRow.group);
    expect(firstProjectionRow.storeSlot).toBe(baseFeedRow.storeSlot);
    expect(secondProjectionRow.storeSlot).toBe(baseFeedRow.storeSlot);
    expect(firstProjectionRow.baseUseId).toBe(feedUse.id);
    expect(secondProjectionRow.baseUseId).toBe(otherFeedUse.id);
    expect(typeof firstProjectionRow.projection).toBe("number");
    expect(typeof secondProjectionRow.projection).toBe("number");
    expect(firstProjectionRow.projection).not.toBe(secondProjectionRow.projection);
    expect(baseGroupRows.filter((row) => row.primary === true)).toHaveLength(1);
    expect(baseGroupRows).toHaveLength(refused ? 5 : 4);

    if (refused) {
      const childPlan = page?.renderPlan.components.find(
        (component) => component.name === "Another",
      );

      if (!childPlan) throw new Error("The second Feed Owner has no component plan");

      const childRecords = appRecordsValue.filter(
        (item): item is DecodedFeedRecord =>
          typeof item === "object" &&
          item !== null &&
          (item as DecodedFeedRecord).componentId === childPlan.id,
      );

      expect(childRecords).toHaveLength(1);
      const childOwner = childRecords[0]?.owner;

      if (typeof childOwner !== "string" || childOwner === appRecord.owner)
        throw new Error("The child Feed lost its independent Owner");

      const childRows = requiredTransfer.feeds.filter((row) => row.ownerId === childOwner);

      expect(childRows).toHaveLength(1);
      const childRow = childRows[0];

      if (!childRow) throw new Error("The child Feed has no transfer row");

      expect(childRow.componentId).toBe(childPlan.id);
      expect(childRow.group).toBe(baseFeedRow.group);
      expect(childRow.storeSlot).toBe(baseFeedRow.storeSlot);
      expect(childRow.projection).toBeUndefined();
      expect(childRow.callArguments).toStrictEqual(["room"]);
      expect(new Set([childRow.useId, baseFeedRow.useId, otherBaseFeedRow.useId]).size).toBe(3);
      expect(new Set(baseGroupRows.map((row) => row.ownerId)).size).toBe(2);
    }

    if (
      typeof baseFeedRow.graph !== "number" ||
      !Number.isSafeInteger(baseFeedRow.graph) ||
      baseFeedRow.graph < 0 ||
      baseFeedRow.graph >= requiredTransfer.image.graphs.length
    )
      throw new Error("The base Feed row has no same-image Graph address");

    const nativeStore = requiredTransfer.image.stores.find(
      (store) => store.slot === baseFeedRow.storeSlot,
    );

    expect(nativeStore).toMatchObject({ kind: "stream", graph: baseFeedRow.graph });

    if (!nativeStore || nativeStore.kind !== "stream" || nativeStore.graph !== baseFeedRow.graph)
      throw new Error("The primary Feed row does not resolve to its same-Graph Native Store");

    const feedCapture = appRecord.captures.find(
      (capture) =>
        capture.sourceUseAlias === "base-feed" &&
        capture.sourceUseId === feedUse.id &&
        capture.sourceComponentId === appPlan.id,
    );

    if (!feedCapture)
      throw new Error("The actual App capture omitted its base Feed alias coordinates");

    expect(feedCapture.value).toBeUndefined();
    expect(feedCapture.sourceKind).toBe("feed");
    expect(feedCapture.sourceOwnerId).toBe(appRecord.owner);
    expect(feedCapture.sourceConsumerOwnerId).toBe(appRecord.owner);

    const sourceCallsCapture = appRecord.captures.find(
      (capture) => capture.id === "hesperia:source-calls",
    );
    const sourceEventsCapture = appRecord.captures.find(
      (capture) => capture.id === "hesperia:source-events",
    );
    const metadataCallsCapture = appRecord.captures.find(
      (capture) => capture.id === "hesperia:metadata-calls",
    );

    if (
      !sourceCallsCapture ||
      !Array.isArray(sourceCallsCapture.value) ||
      !sourceEventsCapture ||
      !Array.isArray(sourceEventsCapture.value) ||
      !metadataCallsCapture ||
      !Array.isArray(metadataCallsCapture.value)
    )
      throw new Error("The actual Feed response omitted ordered Feed/metadata capture rows");

    const feedEvent = (sourceCallsCapture.value as readonly unknown[]).find(
      (row): row is Record<string, unknown> => {
        if (typeof row !== "object" || row === null || Array.isArray(row)) return false;

        const event = row as Record<string, unknown>;

        return (
          event.kind === "feed" && event.ownerId === appRecord.owner && event.useId === feedUse.id
        );
      },
    );

    if (!feedEvent) throw new Error("The checked base Feed has no actual source-call event row");

    expect(feedEvent.componentId).toBe(appPlan.id);
    expect(feedEvent.argumentCount).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(feedEvent, "nativeSlot")).toBe(false);

    const metadataRow = (metadataCallsCapture.value as readonly unknown[]).find(
      (row): row is Record<string, unknown> => {
        if (typeof row !== "object" || row === null || Array.isArray(row)) return false;

        const metadata = row as Record<string, unknown>;
        const bindings = metadata.bindings;

        return (
          Array.isArray(bindings) &&
          bindings.some(
            (binding: unknown) =>
              typeof binding === "object" &&
              binding !== null &&
              (binding as Record<string, unknown>).bindingId === feedCapture.bindingId,
          )
        );
      },
    );

    if (!metadataRow)
      throw new Error("The performed metadata registration omitted its Feed binding row");

    const metadataBinding = (metadataRow.bindings as Record<string, unknown>[]).find(
      (binding) => binding.bindingId === feedCapture.bindingId,
    );

    expect(metadataBinding).toMatchObject({
      sourceUseAlias: "base-feed",
      sourceUseId: feedUse.id,
      sourceComponentId: appPlan.id,
      sourceOwnerId: appRecord.owner,
      sourceConsumerOwnerId: appRecord.owner,
    });

    const eventIndex = sourceEventsCapture.value.indexOf(feedEvent);
    const metadataEventIndex = sourceEventsCapture.value.indexOf(metadataRow);

    expect(eventIndex).toBeGreaterThanOrEqual(0);
    expect(metadataEventIndex).toBeGreaterThan(eventIndex);

    const title = document.querySelector("#feed-metadata-title");
    const value = document.querySelector("#feed-value");

    if (!title || !value)
      throw new Error("The buffered Feed document omitted its component output or title");

    expect(document.title).toBe("Feed landed");
    expect(title.textContent).toBe("Feed landed");
    expect(value.textContent).toBe("empty");
    expect(document.querySelector('meta[name="feed-metadata"]')?.getAttribute("content")).toBe(
      "landed",
    );

    const firstProjection = document.querySelector("#first-projection");
    const secondProjection = document.querySelector("#second-projection");

    if (!firstProjection || !secondProjection)
      throw new Error("The generated document omitted the two projection outputs");

    expect(document.querySelector('meta[name="first-projection"]')?.getAttribute("content")).toBe(
      "[landed]",
    );
    expect(document.querySelector('meta[name="second-projection"]')?.getAttribute("content")).toBe(
      "{landed}",
    );

    const titleBeforeResume = document.title;
    const titleTextBeforeResume = title.textContent;
    const valueBeforeResume = value.textContent;
    const beforeChild = document.getElementById("child-value");

    if (refused) expect(beforeChild?.textContent).toBe("empty");
    else expect(beforeChild).toBeNull();

    const firstBeforeResume = firstProjection.textContent;
    const secondBeforeResume = secondProjection.textContent;

    const deliveryErrors: unknown[] = [];
    const reportingError = new Error("Owner observer failed");

    resumeOutcomePromise = resumeServerTree(target as unknown as Element, snapshot, descriptors, {
      ...(refused
        ? {
            onError: (error: unknown) => {
              deliveryErrors.push(error);

              if (deliveryErrors.length === 1) throw reportingError;
            },
          }
        : {}),
      dataBinding: dataBinding(),
    }).then(
      async (application) => {
        publicResumeSettled = true;

        if (cleanupStarted) {
          try {
            await application.dispose();
            return { kind: "late-disposed" as const };
          } catch (error) {
            return { kind: "late-disposal-failed" as const, error };
          }
        }

        applications.push(application);
        return { kind: "resumed" as const, value: application };
      },
      (error: unknown) => {
        publicResumeSettled = true;
        return { kind: "failed" as const, error };
      },
    );
    const resumeProgress = await withFeedDeadline(
      Promise.race([
        receiverApi.readerRequested.then(() => "reader-requested" as const),
        resumeOutcomePromise.then(() => "resume-finished" as const),
      ]),
      "Receiver reader request",
    );

    expect(resumeProgress).toBe("reader-requested");
    expect(publicResumeSettled).toBe(false);
    expect(receiverApi.readerRequests).toStrictEqual([{ input: "room", after: 1 }]);
    expect(receiverApi.feedOpenInputs).toStrictEqual([]);
    receiverApi.releaseReaderGate();
    const resumeOutcome = await withFeedDeadline(resumeOutcomePromise, "Generated Feed resume");

    resumeOutcomeConsumed = true;

    if (resumeOutcome.kind === "failed" || resumeOutcome.kind === "late-disposal-failed")
      throw resumeOutcome.error;

    if (resumeOutcome.kind !== "resumed")
      throw new Error("The generated Feed resume finished after cleanup began");

    const application = resumeOutcome.value;

    await withFeedDeadline(application.settled(), "Generated Feed scheduler settlement");

    expect(document.title).toBe(titleBeforeResume);
    expect(title.textContent).toBe(titleTextBeforeResume);
    expect(value.textContent).toBe(valueBeforeResume);
    expect(firstProjection.textContent).toBe(firstBeforeResume);
    expect(secondProjection.textContent).toBe(secondBeforeResume);
    expect(generatedResume.componentRuns).toBe(0);
    expect(generatedResume.metadataEvents).toStrictEqual([]);
    expect(channelReads).toBe(1);
    expect(serverApi.feedOperandInputs).toStrictEqual(expectedInputs);
    expect(receiverApi.feedOperandInputs).toStrictEqual([]);
    expect(receiverApi.feedOpenInputs).toStrictEqual(["room"]);
    expect(receiverApi.feedOpenAfter).toStrictEqual([1]);

    const childValue = document.getElementById("child-value");
    const childState = document.getElementById("child-state");

    if (refused) {
      expect(childValue).toBe(beforeChild);
      expect(childValue?.textContent).toBe(valueBeforeResume);
    }

    receiverApi.releaseSecondEvent();
    await withFeedDeadline(receiverApi.secondAcknowledged, "Positioned Feed acknowledgement");
    await withFeedDeadline(application.settled(), "Generated Feed scheduler settlement");
    expect(firstProjection.textContent).toBe("[landed][next]");
    expect(secondProjection.textContent).toBe("{landed}{next}");
    expect(receiverApi.readerAcks).toStrictEqual([2]);
    expect(value.textContent).toBe("next");

    // The same object at the next position must advance both folds once.
    if (refused) expect(childValue?.textContent).toBe("next");

    receiverApi.releaseRepeat();
    await withFeedDeadline(receiverApi.repeatAcknowledged, "Equal Feed event acknowledgement");
    await withFeedDeadline(application.settled(), "Equal Feed event settlement");

    expect(document.querySelector("#feed-value")).toBe(value);
    expect(value.textContent).toBe("next");
    expect(document.querySelector("#first-projection")).toBe(firstProjection);
    expect(document.querySelector("#second-projection")).toBe(secondProjection);
    expect(firstProjection.textContent).toBe("[landed][next][next]");
    expect(secondProjection.textContent).toBe("{landed}{next}{next}");

    if (refused) {
      if (!childState || !childValue)
        throw new Error("The second Owner lost its mounted Feed nodes");

      const states = () =>
        [
          "first-state",
          "second-state",
          "first-projection-state",
          "second-projection-state",
          "child-state",
        ].map((id) => document.getElementById(id)?.textContent);
      const failedStates = Array<string>(5).fill("failed");

      expect(states()).toStrictEqual(failedStates);
      receiverApi.requestFourth();
      const progress = await withFeedDeadline(
        Promise.race([
          receiverApi.fourthProgress,
          receiverApi.readerReleaseStarted.then(() => "release" as const),
        ]),
        "Fourth frame or provider retirement",
      );

      expect(progress).not.toBe(true);
      await withFeedDeadline(application.settled(), "After rejected acknowledgement");
      expect(states()).toStrictEqual(failedStates);
      expect(document.getElementById("child-value")).toBe(childValue);
      expect(document.getElementById("child-state")).toBe(childState);
      expect(childValue.textContent).toBe("next");
      expect(document.getElementById("feed-value")).toBe(value);
      expect(document.getElementById("first-projection")).toBe(firstProjection);
      expect(document.getElementById("second-projection")).toBe(secondProjection);
      expect(value.textContent).toBe("next");
      expect(firstProjection.textContent).toBe("[landed][next][next]");
      expect(secondProjection.textContent).toBe("{landed}{next}{next}");
    }

    expect(receiverApi.readerAcks).toStrictEqual([2, 3]);
    expect(receiverApi.readerRequests).toStrictEqual([{ input: "room", after: 1 }]);
    expect(receiverApi.feedOpenAfter).toStrictEqual([1]);
    expect(generatedResume.componentRuns).toBe(0);
    expect(receiverApi.feedOperandInputs).toStrictEqual([]);

    let disposalSettled = false;
    const disposal = application.dispose().then(
      () => {
        disposalSettled = true;
        return { kind: "disposed" as const };
      },
      (error: unknown) => {
        disposalSettled = true;
        return { kind: "failed" as const, error };
      },
    );
    const disposalProgress = await withFeedDeadline(
      Promise.race([
        receiverApi.readerReleaseStarted.then(() => "reader-release" as const),
        disposal.then(() => "disposal-finished" as const),
      ]),
      "Positioned Feed reader release",
    );

    expect(disposalProgress).toBe("reader-release");
    expect(receiverApi.readerReleases).toStrictEqual(["room"]);
    expect(disposalSettled).toBe(false);
    receiverApi.releaseReaderReleaseGate();
    const disposalOutcome = await withFeedDeadline(disposal, "Positioned Feed disposal");

    if (disposalOutcome.kind === "failed") throw disposalOutcome.error;
    const issuedReader = receiverApi.readerUses.find((use) => use.phase === "acquire")?.reader;

    if (!issuedReader) throw new Error("The provider did not record its issued reader");

    for (const phase of ["lifetime", "open", "ack", "release"])
      expect(
        receiverApi.readerUses.some((use) => use.phase === phase && use.reader === issuedReader),
      ).toBe(true);

    expect(receiverApi.readerUses.every((use) => use.reader === issuedReader)).toBe(true);
    expect(receiverApi.readerAcks).toStrictEqual([2, 3]);
    expect(receiverApi.readerReleases).toStrictEqual(["room"]);
    expect(receiverApi.readerUses.filter((entry) => entry.phase === "release")).toHaveLength(1);
    expect(receiverApi.feedOpenAfter).toStrictEqual([1]);

    if (refused) {
      expect(deliveryErrors).toHaveLength(2);
      expect(deliveryErrors[0]).toBe(receiverApi.deliveryFailure);
      expect(deliveryErrors[1]).toBe(receiverApi.deliveryFailure);
      expect(receiverApi.reported).toHaveLength(1);
      expect(receiverApi.reported[0]).toBe(reportingError);
    }

    applications.splice(applications.indexOf(application), 1);
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  } finally {
    cleanupStarted = true;

    if (!publicRenderSettled && renderAbortController) {
      cleanupAbortReason = new Error("The generated Feed render stopped during test cleanup");
      renderAbortController.abort(cleanupAbortReason);
    }

    for (const apiModule of [receiverApi, serverApi]) {
      if (!apiModule) continue;

      try {
        apiModule.releaseFirstEvent();
        apiModule.releaseSecondEvent();
        apiModule.releaseRepeat();
        apiModule.requestFourth();
        apiModule.releaseReaderGate();
        apiModule.releaseReaderReleaseGate();
        apiModule.releaseFeedTail();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (renderOutcomePromise) {
      try {
        const outcome = await withFeedDeadline(
          renderOutcomePromise,
          "Generated Feed render cleanup",
        );

        if (
          !renderOutcomeConsumed &&
          outcome.kind === "failed" &&
          !(cleanupAbortReason !== undefined && outcome.error === cleanupAbortReason)
        )
          cleanupErrors.push(outcome.error);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (resumeOutcomePromise) {
      try {
        const outcome = await withFeedDeadline(
          resumeOutcomePromise,
          "Generated Feed resume cleanup",
        );

        if (
          !resumeOutcomeConsumed &&
          (outcome.kind === "failed" || outcome.kind === "late-disposal-failed")
        )
          cleanupErrors.push(outcome.error);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const application of applications.reverse()) {
      try {
        await withFeedDeadline(application.dispose(), "Generated Feed application cleanup");
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const window of windows.reverse()) {
      try {
        window.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    try {
      await session.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    for (const apiModule of [receiverApi, serverApi]) {
      if (!apiModule) continue;

      try {
        apiModule.graph.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    for (const directory of generatedModuleDirectories.reverse()) {
      try {
        await rm(directory, { recursive: true, force: true });
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length > 0)
      throw new AggregateError(cleanupErrors, "Generated Feed scenario cleanup failed", {
        cause: primaryError,
      });

    throw primaryError;
  }

  if (cleanupErrors.length > 0)
    throw new AggregateError(cleanupErrors, "Generated Feed scenario cleanup failed");
}

test("checked imported Channel calls exclude ordinary streams and typed lookalikes", async () => {
  const apiFilename = "checked-channel-api.ts";
  const pageFilename = "checked-channel-page.tsx";
  const apiSource = [
    'import { createGraph, createStream, defineContract } from "aeolia";',
    'import { withAeolia } from "hesperia/aeolia";',
    'import { createGrpcTransport, nativeGrpcChannel } from "@hesperia/grpc/native";',
    'import { ServiceAll } from "./tests/native/fixtures/grpc/service-all_pb.ts";',
    'const transport = createGrpcTransport({ baseUrl: "http://127.0.0.1" });',
    "const settings = { transport, key: (opening: string) => opening };",
    "const room = nativeGrpcChannel(ServiceAll.method.bidi, settings);",
    "const sales = nativeGrpcChannel(ServiceAll.method.bidi, settings);",
    'const ordinary = createStream({ name: "ordinary", key: (key: string) => key, async *open(key) { yield key; } });',
    'const contract = defineContract({ namespace: "checked-channel", operations: { room, sales, ordinary } });',
    "export const api = withAeolia(createGraph({ contract }), contract);",
  ].join("\n");
  const pageSource = [
    'import { api } from "./checked-channel-api";',
    "export function App() {",
    '  const channel = api.room("one");',
    '  const second = api.sales("one");',
    '  const ordinary = api.ordinary("two");',
    "  const fake: typeof api = { ...api };",
    '  const lookalike = fake.room("three");',
    "  void ordinary; void lookalike;",
    "  return <button on:click={() => { channel.close(); second.close(); }}>{channel.status()} / {second.status()}</button>;",
    "}",
  ].join("\n");
  const session = await openCheckingProject(
    [
      { filename: apiFilename, source: apiSource },
      { filename: pageFilename, source: pageSource },
    ],
    { root: resolve(import.meta.dir, "../..") },
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);
    const calls = session.analyses.get(pageFilename)?.operationCalls?.bySpan;

    expect(calls).toBeDefined();
    const recognized = Object.values(calls ?? {})
      .filter((call) => call.kind === "channel")
      .map((call) => pageSource.slice(call.span.start, call.span.end));

    expect(recognized).toStrictEqual(['api.room("one")', 'api.sales("one")']);

    const server = emitCheckingSession(session, {
      renderTarget: "server",
      renderIdentity: "checked-channel-source",
    });
    const resume = emitCheckingSession(session, {
      renderTarget: "resume",
      renderIdentity: "checked-channel-source",
    });
    const page = checkedRenderPair(server, resume)?.modules.find(
      (module) => module.filename === pageFilename,
    );

    if (!page) throw new Error("Missing Channel render pair from the original checking session");

    const uses = authoredSourceUses(session, pageFilename, pageSource, page.renderPlan.sourceUses);

    expect(
      uses.map((use) => [use.kind, pageSource.slice(use.span.start, use.span.end)]),
    ).toStrictEqual([
      ["channel", 'api.room("one")'],
      ["channel", 'api.sales("one")'],
    ]);
    const app = page.renderPlan.components.find((component) => component.name === "App");
    const captures = app?.continuations.flatMap((entry) => entry.captures) ?? [];

    expect(uses[0]!.id).not.toBe(uses[1]!.id);

    for (const [name, index] of [
      ["channel", 0],
      ["second", 1],
    ] as const) {
      const selected = captures.find((capture) => capture.name === name);

      expect(selected).toMatchObject({
        sourceUseAlias: "channel",
        sourceUseId: uses[index]!.id,
        sourceComponentId: app!.id,
      });
    }
  } finally {
    await session.dispose();
  }
});

test("a buffered document resumes two dormant Channel bindings at one key through Connect", async () => {
  await checkBufferedChannels({ preconnect: false, serverState: "empty" });
});

test("a page adopts the existing Support Channel and leaves it live after unmount", async () => {
  await checkBufferedChannels({ preconnect: true, serverState: "empty" });
});

test("an empty receiver adopts the request's committed Support value before its own first frame", async () => {
  await checkBufferedChannels({ preconnect: false, serverState: "live" });
});

test("an already active empty Support call keeps its absence over a committed server value", async () => {
  await checkBufferedChannels({ preconnect: true, serverState: "live" });
});

test("a dormant Page transfers the last Support value after the original call finishes", async () => {
  await checkBufferedChannels({ preconnect: false, serverState: "completed" });
});

test("an active empty Support call keeps its absence after the server call finishes", async () => {
  await checkBufferedChannels({ preconnect: true, serverState: "completed" });
});

test("two checked Support uses share one saved Store and one call alongside Sales", async () => {
  await checkBufferedChannels({ preconnect: false, serverState: "completed", alias: true });
});

test("a rejected Channel text publication restores the original node and releases its click handler", async () => {
  await checkBufferedChannels({ preconnect: true, serverState: "empty", rejectPublication: true });
});

test("the resumed Sales terminal starts the call before its first message", async () => {
  await checkBufferedChannels({
    preconnect: false,
    serverState: "empty",
    observeSales: true,
  });
});

async function checkBufferedChannels({
  preconnect,
  serverState,
  rejectPublication = false,
  alias = false,
  observeSales = false,
}: {
  rejectPublication?: boolean;
  alias?: boolean;
  observeSales?: boolean;
  preconnect: boolean;
  serverState: "empty" | "live" | "completed";
}) {
  const { subscribe } = await import("aeolia");
  const hasServerValue = serverState !== "empty";
  const serverInput = serverState === "completed" ? "public-b" : "held-opening";
  const supportInput = hasServerValue ? "isolated" : "held";

  type LocalView = import("hesperia/aeolia").StandaloneChannel<{ value: number }, unknown, void>;
  type ChannelApi = {
    readonly graph: { readonly id: LocalView["graph"]; retire(): Promise<void> };
    connectSupport(
      application: ReturnType<typeof createDataApplication>,
      lifetime: AbortSignal,
      input: string,
      scope?: Parameters<typeof renderServerComponent>[0]["owner"]["context"]["requestApiScope"],
    ): LocalView;
    supportMessage(value: string): unknown;
    readonly sessionManager: { abort(): void; state(): string };
    readonly operands: string[];
    readonly keys: string[];
    readonly openings: string[];
    readonly dispatches: number[];
    readonly sent: PromiseWithResolvers<number | undefined>;
    readonly completed: PromiseWithResolvers<number>;
    readonly observedSale: PromiseWithResolvers<number>;
  };

  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const peerUrl = new URL("../native/fixtures/grpc-channel-server.fixture.mjs", import.meta.url);
  const { startGrpcChannelServerFixture } = (await import(peerUrl.href)) as {
    startGrpcChannelServerFixture(): Promise<{
      baseUrl: string;
      observations: { calls: { label: string; path: string }[]; serverErrors: string[] };
      waitForEvent(event: string, label: string): Promise<{ requestFrames?: string[] }>;
      releaseTerminal(label: string): void;
      writeHeldResponse(): void;
      close(): Promise<void>;
    }>;
  };
  const peer = await startGrpcChannelServerFixture();
  const baseUrl = peer.baseUrl;
  const apiSource = `import { create } from "@bufbuild/protobuf";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { createGraph, defineContract } from "aeolia";
import { bindChannel, withAeolia } from "hesperia/aeolia";
import type { DataApplication } from "hesperia";
import { createGrpcTransport, nativeGrpcChannel } from "@hesperia/grpc/native";
import { ServiceAll } from "../../tests/native/fixtures/grpc/service-all_pb.ts";

export const keys: string[] = [];
export const operands: string[] = [];
export const openings: string[] = [];
export const dispatches: number[] = [];
export const sent = Promise.withResolvers<number | undefined>();
export const completed = Promise.withResolvers<number>();
export const observedSale = Promise.withResolvers<number>();
void observedSale.promise.catch(() => undefined);
void sent.promise.catch(() => undefined);
void completed.promise.catch(() => undefined);

export function opening(label: string): string {
  operands.push(label);
  return label;
}

export function supportMessage(value: string) {
  return create(ServiceAll.method.bidi.input, { value });
}

export function salesMessage(value: string) {
  return create(ServiceAll.method.clientStream.input, { value });
}

const baseUrl = ${JSON.stringify(baseUrl)};
export const sessionManager = new Http2SessionManager(baseUrl);
const transport = createGrpcTransport({ baseUrl, sessionManager });

function settings(member: string) {
  return {
    transport,
    key(input: string) {
      keys.push(member + "/" + input);
      return "room/7";
    },
    nativeOptions(input: string) {
      openings.push(member + "/" + input);
      return { headers: { "x-fixture-case": input } };
    },
  };
}

const support = nativeGrpcChannel(ServiceAll.method.bidi, settings("support"));
const sales = nativeGrpcChannel(ServiceAll.method.clientStream, settings("sales"));
const contract = defineContract({ namespace: "channel-resume", operations: { support, sales } });

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);

export function connectSupport(
  application: DataApplication,
  lifetime: AbortSignal,
  input: string,
  scope?: { select(source: typeof graph, declaration: typeof contract): { graph: typeof graph } },
) {
  const target = scope ? scope.select(graph, contract).graph : graph;

  if (scope && target === graph) throw new Error("Missing the request-local Graph");
  return bindChannel(target, contract, support, input, {
    application,
    security: {kind: "none"},
    lifetime,
  });
}`;
  const supportCall = `api.support(opening(${JSON.stringify(supportInput)}))`;
  const observeButton = observeSales
    ? `<button id="observe" on:click={() => {
          void sales.then((reply) => observedSale.resolve(reply.value), observedSale.reject);
        }}>Observe</button>`
    : "";
  const pageSource = `import {
  api,
  completed,
  dispatches,
  observedSale,
  opening,
  salesMessage,
  sent,
  supportMessage,
} from "./channel-api.ts";
import { createObserver, Signal } from "aeolia";

export let runs = 0;

export default function App() {
  runs++;
  const support = ${supportCall};
  const sales = api.sales(opening("success"));
${alias ? `  const second = ${supportCall};` : ""}

  return (
    <html>
      <head><title>Channel resume</title></head>
      <body>
        <output id="support">{observeSupport(support.value()?.value ?? "empty")}</output>
${alias ? '        <output id="second">{second.value()?.value ?? "empty"}</output>' : ""}
        <output id="ordinary-sibling">{ordinaryLabel()}</output>
        <output id="untracked">{untrackedLabel(support)}</output>
        <output id="nested">{nestedLabel(support)}</output>
        <button id="send" on:click={() => {
          dispatches.push(dispatches.length + 1);
          const beforeSend = support.value()?.value;
          void support.send(supportMessage("A")).then(() => support.finish()).then(
            () => sent.resolve(beforeSend),
            sent.reject,
          );
          void sales.send(salesMessage("B")).then(() => sales.finish()).then(() => sales).then(
            (reply) => completed.resolve(reply.value),
            (cause) => completed.reject(cause),
          );
        }}>Send</button>
        ${observeButton}
      </body>
    </html>
  );
}

export const supportTrace = { samples: [] as string[], truncated: false };
export let siblingReads = 0;
export const excludedReads = { untracked: [] as string[], nested: [] as string[] };

type SupportReader = { value(): { value: number } | undefined };

function untrackedLabel(view: SupportReader): string {
  const label = Signal.subtle.untrack(() => String(view.value()?.value ?? "empty"));
  excludedReads.untracked.push(label);
  return label;
}

function nestedLabel(view: SupportReader): string {
  const observer = createObserver({ notify() {} });

  try {
    const label = observer.track(() => String(view.value()?.value ?? "empty"));
    excludedReads.nested.push(label);
    return label;
  } finally {
    observer.dispose();
  }
}

function ordinaryLabel(): string {
  siblingReads++;
  return "ordinary";
}

function observeSupport(value: number | "empty"): number | "empty" {
  if (supportTrace.samples.length < 4)
    supportTrace.samples.push(value === "empty" || value === 7 || value === 8 ? String(value) : "other");
  else supportTrace.truncated = true;

  return value;
}`;
  const apiFilename = "channel-api.ts";
  const filename = "app.tsx";
  const renderIdentity = "channel-page-" + randomUUID();
  const dataBinding = () => ({
    application: createDataApplication(),
    security: () => ({ kind: "none" as const }),
  });
  const directories: string[] = [];
  const windows: Window[] = [];
  const modules = new Set<ChannelApi>();
  const applications = new Set<Awaited<ReturnType<typeof resumeServerTree>>>();
  const delayed: Promise<void>[] = [];
  let production: Promise<unknown> | undefined;
  const errors: unknown[] = [];
  const lifetime = new AbortController();
  let local: LocalView | undefined;
  let stop: (() => void) | undefined;
  const firstValue = Promise.withResolvers<void>();
  const afterUnmount = Promise.withResolvers<void>();
  let reportPreconnectFailure: (() => void) | undefined;
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  const supportSample = (value: unknown) =>
    value === undefined || value === "empty"
      ? "empty"
      : value === 7 || value === "7"
        ? "7"
        : value === 8 || value === "8"
          ? "8"
          : "other";

  async function directory() {
    const path = await mkdtemp(join(parent, "channel-page-"));

    directories.push(path);

    return path;
  }

  async function loadApi(path: string, code: string) {
    const file = join(path, apiFilename);

    await writeFile(file, code);
    const loaded = (await import(pathToFileURL(file).href)) as ChannelApi;

    modules.add(loaded);

    return loaded;
  }

  function retain(work: Promise<void>) {
    void work.catch(() => undefined);
    delayed.push(work);
  }

  async function within<T>(value: Promise<T>, action: string, onTimeout?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([
        value,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            onTimeout?.();
            reject(new Error(action + " timed out"));
          }, 10_000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function retire(close: () => Promise<void> | void, action: string) {
    const work = Promise.resolve().then(close);

    return within(work, action, () => retain(work));
  }

  function expectCalls() {
    const calls = peer.observations.calls.map(({ label, path }) => [label, path]);

    expect(calls).toHaveLength(hasServerValue ? 3 : 2);
    if (hasServerValue) expect(calls).toContainEqual([serverInput, "/spec.ServiceAll/Bidi"]);
    expect(calls).toContainEqual([supportInput, "/spec.ServiceAll/Bidi"]);
    expect(calls).toContainEqual(["success", "/spec.ServiceAll/ClientStream"]);
  }

  try {
    const root = await directory();

    session = await openCheckingProject(
      [
        { filename: apiFilename, source: apiSource },
        { filename, source: pageSource },
      ],
      { root, documentShell: true },
    );
    expect(session.result.diagnostics).toStrictEqual([]);
    const server = emitCheckingSession(session, { renderTarget: "server", renderIdentity });
    const resume = emitCheckingSession(session, { renderTarget: "resume", renderIdentity });

    expect(server.checking.diagnostics).toStrictEqual([]);
    expect(resume.checking.diagnostics).toStrictEqual([]);
    const pair = checkedRenderPair(server, resume);
    const plan = pair?.modules.find((module) => module.filename === filename)?.renderPlan;
    const serverApi = server.modules.get(apiFilename);
    const serverPage = server.modules.get(filename);
    const resumeApi = resume.modules.get(apiFilename);
    const resumePage = resume.modules.get(filename);
    const descriptor = resumePage?.resumeExports?.descriptors;

    if (!plan || !serverApi || !serverPage || !resumeApi || !resumePage || !descriptor)
      throw new Error("Missing a checked Channel module or its resume descriptors");

    const uses = authoredSourceUses(session, filename, pageSource, plan.sourceUses).filter(
      (use) => use.kind === "channel",
    );

    expect(uses.map(({ span }) => pageSource.slice(span.start, span.end))).toStrictEqual([
      supportCall,
      'api.sales(opening("success"))',
      ...(alias ? [supportCall] : []),
    ]);
    const sender = await loadApi(root, serverApi.code);
    const page = join(root, "page.mjs");

    await writeFile(page, serverPage.code);
    const original = (await import(pathToFileURL(page).href)) as {
      default: Component<Record<string, never>>;
      runs: number;
    };
    const serverBinding = dataBinding();
    const signal = AbortSignal.timeout(10_000);
    const renderSeeded = async (lifetime: Parameters<typeof renderServerComponent>[0]) => {
      const scope = lifetime.owner.context.requestApiScope;

      if (!scope) throw new Error("No request API scope before rendering");
      // The earlier call uses a different opening with the same Support binding and key.
      const seed = sender.connectSupport(
        serverBinding.application,
        lifetime.owner.signal,
        serverInput,
        scope,
      );

      if (serverState === "completed") {
        await seed.send(sender.supportMessage("C"));
        await seed.finish();
        const request = await peer.waitForEvent("request-ended", serverInput);

        expect(request.requestFrames).toEqual(["00000000030a0143"]);
        peer.releaseTerminal(serverInput);
        // Await the successful RPC and scoped detachment before the Page acquires this key.
        await seed;
        expect(seed.status.get()).toBe("closed");
      } else {
        const committed = Promise.withResolvers<void>();
        const onAbort = () => committed.reject(signal.reason);
        const stopSeed = subscribe(seed.value, (item) => {
          if (item?.value === 7) committed.resolve();
        });

        try {
          signal.throwIfAborted();
          signal.addEventListener("abort", onAbort, { once: true });
          if (seed.value.get()?.value === 7) committed.resolve();
          await committed.promise;
          signal.throwIfAborted();
        } finally {
          signal.removeEventListener("abort", onAbort);
          stopSeed();
        }
      }

      signal.throwIfAborted();
      expect(seed.available.get()).toBe(true);
      expect(seed.value.get()?.value).toBe(7);

      return renderServerComponent(lifetime, original.default, {});
    };
    const rendered = await renderBufferedServer({
      identity: renderIdentity,
      format: "document",
      signal,
      dataBinding: serverBinding,
      render(lifetime) {
        if (!hasServerValue) return renderServerComponent(lifetime, original.default, {});
        const work = renderSeeded(lifetime);

        production = work;
        return work;
      },
    });

    expect(original.runs).toBe(1);
    expect(sender.operands).toEqual([supportInput, "success", ...(alias ? [supportInput] : [])]);
    const serverKeys = hasServerValue ? ["support/" + serverInput] : [];
    const serverCalls = hasServerValue ? [serverInput] : [];

    expect(sender.keys).toEqual([
      ...serverKeys,
      "support/" + supportInput,
      "sales/success",
      ...(alias ? ["support/" + supportInput] : []),
    ]);
    expect(sender.openings).toEqual(serverKeys);
    expect(peer.observations.calls.map(({ label }) => label)).toEqual(serverCalls);
    if (hasServerValue) await peer.waitForEvent("request-closed", serverInput);

    const failures = {
      owner: "A Channel has no unique local component and use",
      component: "A Channel has no unique local component and use",
      duplicate: "A Channel address has two native Store slots",
      swapped: "The original Channel Graph or member changed",
    };
    const cases: (keyof typeof failures | "disposeDormant" | "valid")[] =
      preconnect || hasServerValue || observeSales
        ? ["valid"]
        : ["owner", "component", "duplicate", "swapped", "disposeDormant", "valid"];

    for (const scenario of cases) {
      const path = await directory();
      const receiver = await loadApi(path, resumeApi.code);

      expect(receiver.graph).not.toBe(sender.graph);
      expect(receiver.openings).toEqual([]);
      expect(receiver.operands).toEqual([]);
      expect(receiver.keys).toEqual([]);
      const modulePath = join(path, "page.mjs");

      await writeFile(modulePath, resumePage.code);
      const generated = await import(pathToFileURL(modulePath).href);
      const descriptors: ComponentResumeDescriptor[] = generated[descriptor];

      expect(Array.isArray(descriptors)).toBe(true);
      const window = new Window();

      windows.push(window);
      const { document } = window;

      document.write(rendered.html);
      const element = document.documentElement;
      const output = document.querySelector("#support");
      const button = document.querySelector("button");

      if (!element || !output || !button)
        throw new Error("Missing server-rendered Channel controls");

      // A fresh dormant view has no session. Only the binding still holds the prior value.
      const initial = serverState === "live" ? "7" : "empty";

      expect(output.textContent).toBe(initial);
      const secondOutput = document.querySelector("#second");

      if (alias) {
        if (!secondOutput) throw new Error("Missing the second Support reader");
        expect(secondOutput.textContent).toBe(initial);
      }

      const sibling = document.querySelector("#ordinary-sibling");

      if (!sibling) throw new Error("Missing the ordinary sibling");
      const supportNodes = Array.from(output.childNodes).filter((node) => node.nodeType === 3);
      const siblingNodes = Array.from(sibling.childNodes).filter((node) => node.nodeType === 3);

      expect(supportNodes).toHaveLength(1);
      expect(siblingNodes).toHaveLength(1);
      const text = supportNodes[0]!;
      const other = siblingNodes[0]!;

      expect(text.textContent).toBe(initial);
      expect(other.textContent).toBe("ordinary");
      other.textContent = "local edit";
      const excluded = (["untracked", "nested"] as const).map((id) => {
        const element = document.querySelector("#" + id);

        if (!element) throw new Error("Missing " + id + " Support reader");
        const nodes = Array.from(element.childNodes).filter((child) => child.nodeType === 3);

        expect(nodes).toHaveLength(1);
        const node = nodes[0]!;

        expect(node.textContent).toBe(initial);
        node.textContent = "local " + id;
        return { id, element, node };
      });
      const assertExcluded = (expected: string) => {
        for (const { id, element, node } of excluded) {
          expect(generated.excludedReads[id]).toEqual([expected]);
          expect(document.querySelector("#" + id)).toBe(element);
          expect(node.parentNode).toBe(element);
          expect(node.textContent).toBe("local " + id);
          expect(element.textContent).toBe("local " + id);
        }
      };
      const assertSibling = () => {
        expect(document.querySelector("#ordinary-sibling")).toBe(sibling);
        expect(other.parentNode).toBe(sibling);
        expect(other.textContent).toBe("local edit");
        expect(sibling.textContent).toBe("local edit");
      };
      const carrier = document.createElement("template");

      carrier.innerHTML = rendered.resumeCarrier;
      const data = carrier.content.querySelector("script[data-hesperia-resume]")?.textContent;

      if (!data) throw new Error("Missing the serialized Channel handoff");

      const snapshot = JSON.parse(data) as Parameters<typeof resumeServerTree>[1];
      const transfer = snapshot.graph.requiredTransfer as {
        channels: {
          ownerId: string;
          componentId: string;
          memberName: string;
          storeSlot: string;
          useId: string;
          opening: string;
        }[];
        image: {
          version: number;
          scopedStreams: {
            slot: string;
            graph: number;
            address: { key: string; reference: string };
            hasValue: boolean;
            age?: number;
          }[];
        };
      };

      expect(snapshot.identity).toBe(rendered.identity);
      expect(transfer.image.version).toBe(3);
      expect(transfer.channels).toHaveLength(uses.length);
      expect(transfer.image.scopedStreams).toHaveLength(2);
      const support = transfer.channels.find((row) => row.memberName === "support");
      const sales = transfer.channels.find((row) => row.memberName === "sales");

      if (!support || !sales)
        throw new Error("The capture collapsed two distinct Channel bindings");

      expect([support.opening, sales.opening]).toEqual([supportInput, "success"]);
      expect([support.useId, sales.useId]).toEqual(uses.slice(0, 2).map((use) => use.id));
      expect(support.storeSlot).not.toBe(sales.storeSlot);

      if (alias) {
        const second = transfer.channels.find((row) => row.useId === uses[2]?.id);

        expect(uses[2]?.id).not.toBe(support.useId);
        expect(second?.memberName).toBe("support");
        expect(second?.opening).toBe(supportInput);
        expect(second?.storeSlot).toBe(support.storeSlot);
      }

      const references = new Set<string>();

      for (const row of transfer.image.scopedStreams) {
        expect(row.graph).toBe(0);
        expect(row.address.key).toBe("room/7");
        const present = hasServerValue && row.slot === support.storeSlot;

        expect(row.hasValue).toBe(present);
        expect(Object.hasOwn(row, "value")).toBe(present);

        if (present) {
          expect(Number.isFinite(row.age)).toBe(true);
          expect(row.age).toBeGreaterThanOrEqual(0);
        }

        references.add(row.address.reference);
      }

      expect(references.size).toBe(2);
      expect(transfer.image.scopedStreams.map(({ slot }) => slot).sort()).toEqual(
        [support.storeSlot, sales.storeSlot].sort(),
      );

      if (scenario === "owner") support.ownerId += "/unknown";
      if (scenario === "component") support.componentId += "/foreign";

      if (scenario === "duplicate") {
        const [first, second] = transfer.image.scopedStreams;

        if (!first || !second) throw new Error("Missing the two Channel Store slots");

        second.address = { ...first.address };
      }

      if (scenario === "swapped")
        [support.storeSlot, sales.storeSlot] = [sales.storeSlot, support.storeSlot];

      const binding = dataBinding();
      const supportNotifications: string[] = [];
      let supportNotificationsTruncated = false;
      let observingFirstResume = false;

      if (preconnect) {
        local = receiver.connectSupport(binding.application, lifetime.signal, supportInput);
        expect(local.graph).toBe(receiver.graph.id);
        expect<string>(local.key).toBe("room/7");

        stop = subscribe(local.value, (item) => {
          if (observingFirstResume) {
            if (supportNotifications.length < 4)
              supportNotifications.push(supportSample(item?.value));
            else supportNotificationsTruncated = true;
          }

          if (item?.value === 7) firstValue.resolve();
          if (item?.value === 8) afterUnmount.resolve();
        });

        if (hasServerValue) {
          await peer.waitForEvent("request-started", supportInput);
          expect(local.available.get()).toBe(false);
          expect(local.value.get()).toBeUndefined();
        } else {
          await within(firstValue.promise, "Receiving Support before adoption");
          expect(local.available.get()).toBe(true);
          expect(local.value.get()?.value).toBe(7);
        }

        expect(output.textContent).toBe(initial);
        expect(receiver.keys).toEqual(["support/" + supportInput]);
        expect(receiver.openings).toEqual(["support/" + supportInput]);
        expect(peer.observations.calls.map(({ label }) => label)).toEqual([
          ...serverCalls,
          supportInput,
        ]);
      }

      let resumeStage: "adopting" | "settling" | "checking" = "adopting";

      if (preconnect && local) {
        const originalView = local;
        const trace = generated.supportTrace as
          | { readonly samples: readonly string[]; readonly truncated: boolean }
          | undefined;

        observingFirstResume = true;
        reportPreconnectFailure = () => {
          const unavailable = "unavailable";
          let receiverAvailable: "yes" | "no" | "unavailable" = unavailable;
          let receiverValue: ReturnType<typeof supportSample> | "unavailable" = unavailable;

          try {
            receiverAvailable = originalView.available.peek() ? "yes" : "no";
            receiverValue = supportSample(originalView.value.peek()?.value);
          } catch {
            // Keep the delivery marker available after its reader retires.
          }

          const payload = JSON.stringify({
            serverBase: hasServerValue ? "committed" : "absent",
            stage: resumeStage,
            initial: supportSample(initial),
            readerSamples: trace?.samples.slice(0, 4).map(supportSample) ?? [],
            readerTruncated: trace?.truncated === true,
            readerUnavailable: trace === undefined,
            subscriptionSamples: supportNotifications,
            subscriptionTruncated: supportNotificationsTruncated,
            receiverAvailable,
            receiverValue,
            dom: supportSample(output.textContent),
            sameOutput: document.querySelector("#support") === output ? "yes" : "no",
          });
          const marker = "HESPERIA_SUPPORT_RESUME_V1 " + payload + "\n";

          if (marker.length <= 512) process.stderr.write(marker);
        };
      }

      const adopt = () => {
        const adoption = resumeServerTree(element as unknown as Element, snapshot, descriptors, {
          dataBinding: binding,
        });

        return within(adoption, "Adopting the Channel page", () => {
          retain(adoption.then((app) => app.dispose()));
        }).then((application) => {
          applications.add(application);
          return application;
        });
      };

      if (rejectPublication) {
        if (!local || scenario !== "valid" || serverState !== "empty")
          throw new Error("Missing live Support");

        const failure = new Error("Interrupted Channel text publication");
        const events: string[] = [];
        const listeners: unknown[] = [];
        const captures: boolean[] = [];
        const left = text.previousSibling;
        const right = text.nextSibling;
        let prototype: object | null = Object.getPrototypeOf(text);

        while (prototype && !Object.hasOwn(prototype, "data"))
          prototype = Object.getPrototypeOf(prototype);

        const descriptor = prototype
          ? Object.getOwnPropertyDescriptor(prototype, "data")
          : undefined;
        const get = descriptor?.get;
        const set = descriptor?.set;

        if (!get || !set || Object.hasOwn(text, "data"))
          throw new Error("Expected the original CharacterData accessor");

        const methods = ["addEventListener", "removeEventListener"] as const;

        for (const method of methods)
          if (Object.hasOwn(button, method)) throw new Error("Expected inherited event methods");

        try {
          for (const method of methods) {
            const delegate = button[method];

            Object.defineProperty(button, method, {
              configurable: true,
              value(this: object, ...args: unknown[]) {
                const result = Reflect.apply(delegate, this, args);

                if (this === button && args[0] === "click") {
                  const options = args[2];

                  captures.push(
                    typeof options === "object" && options !== null && "capture" in options
                      ? Boolean(options.capture)
                      : options === true,
                  );
                  listeners.push(args[1]);
                  events.push(method);
                }

                return result;
              },
            });
          }

          let interrupted = false;

          Object.defineProperty(text, "data", {
            ...descriptor,
            configurable: true,
            set(this: object, value: string) {
              Reflect.apply(set, this, [value]);
              const actual = Reflect.apply(get, this, []);

              events.push("text:" + actual);

              if (!interrupted && this === text && actual === "7") {
                interrupted = true;
                throw failure;
              }
            },
          });

          await expect(adopt()).rejects.toBe(failure);
        } finally {
          Reflect.deleteProperty(text, "data");
          for (const method of methods) Reflect.deleteProperty(button, method);
        }

        expect(events).toEqual(["addEventListener", "text:7", "text:empty", "removeEventListener"]);
        expect(captures).toEqual([false, false]);
        expect(typeof listeners[0]).toBe("function");
        expect(listeners[1]).toBe(listeners[0]);
        expect(supportNotifications).toEqual([]);
        observingFirstResume = false;
        const assertRestored = () => {
          expect(document.querySelector("#support")).toBe(output);
          expect(text.parentNode).toBe(output);
          expect(text.previousSibling).toBe(left);
          expect(text.nextSibling).toBe(right);
          expect(text.textContent).toBe(initial);
          expect(output.textContent).toBe(initial);
          expect(document.querySelector("button")).toBe(button);
          expect(generated.supportTrace.samples).toEqual(["7"]);
          expect(generated.supportTrace.truncated).toBe(false);
          expect(generated.siblingReads).toBe(1);
          expect(generated.runs).toBe(0);
          assertSibling();
          assertExcluded("7");
        };

        assertRestored();
        expect(local.value.get()?.value).toBe(7);
        button.click();
        expect(receiver.dispatches).toEqual([]);
        peer.writeHeldResponse();
        await within(afterUnmount.promise, "Receiving Support after rejected publication");
        expect(local.value.get()?.value).toBe(8);
        assertRestored();
        expect(receiver.keys).toEqual(["support/" + supportInput]);
        expect(receiver.openings).toEqual(["support/" + supportInput]);
        expect(receiver.operands).toEqual([]);
        expect(peer.observations.calls.map(({ label }) => label)).toEqual([supportInput]);
        expect(peer.observations.serverErrors).toEqual([]);
        reportPreconnectFailure = undefined;
        continue;
      }

      if (scenario !== "valid" && scenario !== "disposeDormant") {
        if (Object.hasOwn(button, "addEventListener"))
          throw new Error("Expected inherited event methods");

        const addListener = button.addEventListener;
        const handlers: unknown[] = [];

        try {
          Object.defineProperty(button, "addEventListener", {
            configurable: true,
            value(this: object, ...args: unknown[]) {
              if (args[0] === "click") handlers.push(args[1]);

              return Reflect.apply(addListener, this, args);
            },
          });

          await expect(adopt()).rejects.toThrow(failures[scenario]);
        } finally {
          Reflect.deleteProperty(button, "addEventListener");
        }

        expect(handlers).toEqual([]);
        button.click();
        expect(receiver.dispatches).toEqual([]);
        expect(document.querySelector("button")).toBe(button);
        expect(document.querySelector("#support")).toBe(output);
        expect(text.parentNode).toBe(output);
        expect(text.textContent).toBe(initial);
        expect(output.textContent).toBe(initial);
        expect(generated.runs).toBe(0);
        expect(generated.supportTrace.samples).toEqual([]);
        expect(generated.siblingReads).toBe(0);
        expect(generated.excludedReads).toEqual({ untracked: [], nested: [] });
        assertSibling();
        expect(receiver.operands).toEqual([]);
        expect(receiver.keys).toEqual([]);
        expect(receiver.openings).toEqual([]);
        expect(peer.observations.calls).toEqual([]);
        continue;
      }

      const application = await adopt();

      resumeStage = "settling";
      await within(application.settled(), "Settling the resumed application");
      resumeStage = "checking";
      expect(document.querySelector("#support")).toBe(output);
      expect(document.querySelector("button")).toBe(button);
      expect(generated.runs).toBe(0);
      expect(receiver.operands).toEqual([]);
      expect(receiver.keys).toEqual(preconnect ? ["support/" + supportInput] : []);
      expect(receiver.openings).toEqual(preconnect ? ["support/" + supportInput] : []);
      expect(peer.observations.calls.map(({ label }) => label)).toEqual(
        preconnect ? [...serverCalls, supportInput] : serverCalls,
      );

      if (secondOutput) {
        expect(document.querySelector("#second")).toBe(secondOutput);
        expect(secondOutput.textContent).toBe("7");
      }

      if (hasServerValue) {
        expect(output.textContent).toBe(preconnect ? "empty" : "7");

        if (local) {
          expect(local.available.get()).toBe(false);
          expect(local.value.get()).toBeUndefined();
          expect(supportNotifications).toEqual([]);
        }
      } else if (preconnect) expect(output.textContent).toBe("7");

      assertSibling();
      expect(generated.siblingReads).toBe(1);

      if (preconnect) {
        const expected = hasServerValue ? "empty" : "7";

        assertExcluded(expected);

        expect(text.parentNode).toBe(output);
        expect(text.textContent).toBe(expected);
        expect(generated.supportTrace.samples).toEqual([expected]);
        expect(generated.supportTrace.truncated).toBe(false);
      }

      observingFirstResume = false;
      reportPreconnectFailure = undefined;

      if (scenario === "disposeDormant") {
        await retire(() => application.dispose(), "Disposing before Channel dispatch");
        applications.delete(application);
        button.click();
        expect(receiver.dispatches).toEqual([]);
        await retire(() => receiver.graph.retire(), "Retiring the unused receiver");
        expect(receiver.keys).toEqual([]);
        expect(receiver.operands).toEqual([]);
        expect(receiver.openings).toEqual([]);
        expect(peer.observations.calls).toEqual([]);
        expect(peer.observations.serverErrors).toEqual([]);
        receiver.sessionManager.abort();
        expect(receiver.sessionManager.state()).toBe("closed");
        modules.delete(receiver);
        continue;
      }

      if (observeSales) {
        const observe = document.querySelector("#observe");

        if (!(observe instanceof window.HTMLButtonElement)) throw new Error("Missing Sales demand");

        observe.click();
        await within(peer.waitForEvent("request-started", "success"), "Opening Sales before send");
        expect(receiver.openings).toEqual(["sales/success"]);
        expect(peer.observations.calls.map(({ label }) => label)).toEqual(["success"]);
      }

      button.click();
      expect(receiver.dispatches).toEqual([1]);

      const [heldRequest, successfulRequest, beforeSend] = await Promise.all([
        peer.waitForEvent("request-ended", supportInput),
        peer.waitForEvent("request-ended", "success"),
        within(receiver.sent.promise, "Sending the held call"),
      ]);

      expectCalls();
      expect(heldRequest.requestFrames).toEqual(["00000000030a0141"]);
      expect(successfulRequest.requestFrames).toEqual(["00000000030a0142"]);
      expect([...receiver.openings].sort()).toEqual(["sales/success", "support/" + supportInput]);
      if (hasServerValue) expect(beforeSend).toBe(preconnect ? undefined : 7);

      const waitForValue = async (value: string) => {
        const received = Promise.withResolvers<void>();
        const ready = () =>
          output.textContent === value && (!secondOutput || secondOutput.textContent === value);
        const observer = new window.MutationObserver(() => {
          if (ready()) received.resolve();
        });

        try {
          const options = { characterData: true, childList: true, subtree: true };

          observer.observe(output, options);
          if (secondOutput) observer.observe(secondOutput, options);

          if (ready()) received.resolve();

          await within(received.promise, "Receiving " + value);
        } finally {
          observer.disconnect();
        }

        expect(document.querySelector("#support")).toBe(output);
        expect(output.textContent).toBe(value);

        if (secondOutput) {
          expect(document.querySelector("#second")).toBe(secondOutput);
          expect(secondOutput.textContent).toBe(value);
        }
      };

      if (hasServerValue && preconnect) {
        expect(output.textContent).toBe("empty");
        expect(local?.available.get()).toBe(false);
      } else await waitForValue("7");

      peer.releaseTerminal("success");
      expect(await within(receiver.completed.promise, "Finishing sales")).toBe(7);

      if (observeSales) {
        const observed = await within(receiver.observedSale.promise, "Observing the sales result");

        expect(observed).toBe(7);
      }

      await peer.waitForEvent("request-closed", "success");
      expectCalls();

      if (hasServerValue) {
        peer.releaseTerminal(supportInput);
        await waitForValue("8");
        if (local) expect(local.value.get()?.value).toBe(8);
      } else if (!preconnect) {
        peer.writeHeldResponse();
        await waitForValue("8");
      }

      expect(receiver.keys).toEqual(preconnect ? ["support/" + supportInput] : []);
      expect(receiver.operands).toEqual([]);
      if (preconnect) assertExcluded(hasServerValue ? "empty" : "7");
      applications.delete(application);
      await retire(() => application.dispose(), "Disposing the resumed application");

      if (local) {
        if (!hasServerValue) {
          expect(local.value.get()?.value).toBe(7);
          peer.writeHeldResponse();
          await within(afterUnmount.promise, "Receiving Support after page disposal");
        }

        expect(local.available.get()).toBe(true);
        expect(local.value.get()?.value).toBe(8);
        stop?.();
        stop = undefined;
        local.close();
        local = undefined;
        lifetime.abort();
      }

      await peer.waitForEvent("request-closed", supportInput);
      expectCalls();
      expect([...receiver.openings].sort()).toEqual(["sales/success", "support/" + supportInput]);
      expect(peer.observations.serverErrors).toEqual([]);
    }
  } catch (cause) {
    errors.push(cause);

    try {
      reportPreconnectFailure?.();
    } catch {
      // Preserve the original adoption failure and cleanup.
    }
  }

  async function cleanup(action: () => Promise<void> | void) {
    try {
      await retire(action, "Cleaning up the Channel handoff");
    } catch (cause) {
      errors.push(cause);
    }
  }

  // Hosting races the producer against the request signal. Join it before closing the peer.
  if (production) {
    await cleanup(async () => {
      try {
        await production;
      } catch (cause) {
        if (!errors.includes(cause)) throw cause;
      }
    });
  }

  for (const app of applications) await cleanup(() => app.dispose());

  await cleanup(() => stop?.());
  await cleanup(() => local?.close());
  await cleanup(() => lifetime.abort());

  for (const { graph } of modules) await cleanup(() => graph.retire());

  for (const { sessionManager } of modules) {
    await cleanup(() => {
      sessionManager.abort();
      expect(sessionManager.state()).toBe("closed");
    });
  }

  await cleanup(() => peer.close());

  for (const window of windows) await cleanup(() => window.happyDOM.close());

  await cleanup(() => session?.dispose());

  // The peer may have unblocked an earlier disposal after its deadline.
  let joined = !delayed.length;

  if (!joined) {
    try {
      const results = await within(Promise.allSettled(delayed), "Joining delayed Channel cleanup");

      joined = true;

      for (const result of results) {
        if (result.status === "rejected") errors.push(result.reason);
      }
    } catch (cause) {
      errors.push(cause);
    }
  }

  if (joined) {
    for (const path of directories) await cleanup(() => rm(path, { recursive: true }));
  }

  if (errors.length === 1) throw errors[0];

  if (errors.length) throw new AggregateError(errors, "Channel handoff and cleanup failed");
}
