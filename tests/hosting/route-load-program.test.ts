import { describe, expect, test } from "bun:test";
import type { Route } from "hesperia/routing";
import {
  executeMatchedRouteLoadProgram,
  executeMatchedStaticLoadProgram,
  type MatchedRouteLoadActionV1,
} from "../../packages/hosting/src/route-load-program.ts";

function context(signal = new AbortController().signal): Route.LoadContext {
  return {
    request: new Request("https://example.test/app/item?q=1", { signal }),
    canonicalMount: "/app",
    routeId: "page:item",
    params: { item: "one" },
    querySearch: "?q=1",
  };
}

test("requestless static loaders retain the started value after generation abort", async () => {
  const controller = new AbortController();
  const reason = new Error("generation cancelled");
  const pending = Promise.withResolvers<unknown>();
  const value = { message: "retained" };
  const received: Route.StaticLoadContext[] = [];
  const validated: unknown[] = [];
  let callbackThisWasUndefined = false;
  let laterCalls = 0;
  const staticContext: Omit<Route.StaticLoadContext, "tags"> = {
    request: undefined,
    canonicalMount: "/app",
    routeId: "page:item",
    params: { item: "one" },
    inputs: { locale: "en" },
  };

  const execution = executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "layout:root",
          load: function (this: unknown, actual) {
            callbackThisWasUndefined = this === undefined;
            received.push(actual);
            return pending.promise;
          },
        },
        {
          producingRouteId: "page:item",
          load: () => {
            laterCalls += 1;
            return "must not run";
          },
        },
      ],
    },
    staticContext,
    controller.signal,
    (result) => validated.push(result),
    () => {},
  );

  expect(received).toHaveLength(1);
  expect(received[0]?.routeId).toBe(staticContext.routeId);
  expect(callbackThisWasUndefined).toBe(true);
  expect(received[0]?.request).toBeUndefined();
  expect(received[0]?.inputs).toEqual({ locale: "en" });
  controller.abort(reason);
  pending.resolve(value);

  const outcome = await execution;

  expect(outcome.kind).toBe("aborted");
  if (outcome.kind !== "aborted") throw new Error("Expected an aborted generation");
  expect(outcome.reason).toBe(reason);
  expect(outcome.values).toHaveLength(1);
  expect(outcome.values[0]?.producingRouteId).toBe("layout:root");
  expect(outcome.values[0]?.value).toBe(value);
  expect(validated).toEqual([value]);
  expect(laterCalls).toBe(0);
});

test("static loader tags retain separate contributions and capture validated values", async () => {
  const controller = new AbortController();
  const staticContext: Omit<Route.StaticLoadContext, "tags"> = {
    request: undefined,
    canonicalMount: "/app",
    routeId: "page:item",
    params: { item: "one" },
    inputs: {},
  };
  const input = ["parent", "parent"];
  let saved: Route.StaticLoadTags | undefined;
  let childSnapshot: readonly string[] | undefined;
  const result = executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: ["literal"],
      actions: [
        {
          producingRouteId: "layout:root",
          load: ({ tags }) => {
            saved = tags;
            tags.set(input);
            input[0] = "changed after set";
            expect(() => tags.set(["wrong", ""])).toThrow();
            tags.update((current) => {
              expect(current).toEqual(["parent"]);
              expect(Object.isFrozen(current)).toBe(true);
              return [...current, "shared"];
            });
            return "root";
          },
        },
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            tags.update((current) => {
              childSnapshot = current;
              return ["shared", "child"];
            });
            await Promise.resolve();
            return tags.result("child", ["shared", "child"]);
          },
        },
      ],
    },
    staticContext,
    controller.signal,
    () => {},
    () => {},
  );

  expect(() => saved!.set(["late"])).toThrow();
  const outcome = await result;

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected completed static loaders");
  expect(childSnapshot).toEqual([]);
  expect(outcome.dynamicTags).toEqual(["parent", "shared", "child"]);
  expect(Object.isFrozen(outcome.dynamicTags)).toBe(true);
  expect(outcome.values.map(({ value }) => value)).toEqual(["root", "child"]);
});

test("static loader tag writes are revoked during an updater that cancels its Owner", async () => {
  const controller = new AbortController();
  const reason = new Error("superseded");
  let saved: Route.StaticLoadTags | undefined;
  let laterCalls = 0;
  const result = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "layout:root",
          load: ({ tags }) => {
            saved = tags;
            tags.set(["prior"]);
            expect(() =>
              tags.update(() => {
                controller.abort(reason);
                return ["must-not-publish"];
              }),
            ).toThrow();
            return "retained";
          },
        },
        { producingRouteId: "page:item", load: () => ++laterCalls },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    controller.signal,
    () => {},
    () => {},
  );

  expect(result.kind).toBe("aborted");
  if (result.kind !== "aborted") throw new Error("Expected supersession");
  expect(result.reason).toBe(reason);
  expect("dynamicTags" in result).toBe(false);
  expect(laterCalls).toBe(0);
  expect(() => saved!.set(["late"])).toThrow();
});

test("static loader tags close when an async loader returns, before detached microtasks", async () => {
  let lateWriteFailure: unknown;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            tags.set(["during"]);
            await Promise.resolve();
            queueMicrotask(() => {
              try {
                tags.set(["after-return"]);
              } catch (reason) {
                lateWriteFailure = reason;
              }
            });
            return "complete";
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected completed static loader");
  expect(lateWriteFailure).toBeInstanceOf(Error);
  expect(outcome.dynamicTags).toEqual(["during"]);
});

test("a synchronous loader returning a promise closes its tag handle at return", async () => {
  const pending = Promise.withResolvers<string>();
  let saved: Route.StaticLoadTags | undefined;
  const execution = executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: ({ tags }) => {
            saved = tags;
            tags.set(["during"]);
            return pending.promise;
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(() => saved!.set(["after-return"])).toThrow();
  pending.resolve("complete");
  const outcome = await execution;

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected completed static loader");
  expect(outcome.dynamicTags).toEqual(["during"]);
  expect(outcome.values[0]?.value).toBe("complete");
});

test("a terminal static loader preserves its contributions without running later loaders", async () => {
  const response = new Response("stop");
  let saved: Route.StaticLoadTags | undefined;
  let laterCalls = 0;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: ["fixed"],
      actions: [
        {
          producingRouteId: "layout:root",
          load: ({ tags }) => {
            tags.set(["root"]);
            return "first";
          },
        },
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            saved = tags;
            await Promise.resolve();
            expect(() => tags.set(["late"])).toThrow();
            expect(() => tags.update(() => ["late"])).toThrow();
            return tags.result(response, ["terminal"]);
          },
        },
        { producingRouteId: "unreachable", load: () => ++laterCalls },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("response");
  if (outcome.kind !== "response") throw new Error("Expected terminal response");
  expect(outcome.response).toBe(response);
  expect(outcome.producingRouteId).toBe("page:item");
  expect(outcome.dynamicTags).toEqual(["root", "terminal"]);
  expect(laterCalls).toBe(0);
  expect(() => saved!.update((current) => current)).toThrow();
});

test("a rejected static loader retains the original failure and does not complete its tags", async () => {
  const reason = new Error("loader failed");
  let saved: Route.StaticLoadTags | undefined;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            saved = tags;
            tags.set(["not-published"]);
            await Promise.resolve();
            throw reason;
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("failure");
  if (outcome.kind !== "failure") throw new Error("Expected loader failure");
  expect(outcome.cause).toBe(reason);
  expect("dynamicTags" in outcome).toBe(false);
  expect(() => saved!.set(["late"])).toThrow();
});

test("returned tags replace only their own contribution and may clear it", async () => {
  const finalTags = ["shared", "root final", "shared"];
  let saved: Route.StaticLoadTags | undefined;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: ["literal"],
      actions: [
        {
          producingRouteId: "layout:root",
          load: ({ tags }) => {
            saved = tags;
            tags.set(["root"]);
            expect(() => tags.result("invalid", ["valid", ""])).toThrow(TypeError);
            const result = tags.result("root value", finalTags);

            finalTags[0] = "changed after capture";
            return result;
          },
        },
        {
          producingRouteId: "layout:section",
          load: ({ tags }) => {
            tags.set(["section"]);
            const result = tags.result("section value", []);

            tags.update((current) => {
              expect(current).toEqual(["section"]);
              return [...current, "still not final"];
            });
            return result;
          },
        },
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            await Promise.resolve();
            expect(() => tags.set(["late"])).toThrow();
            expect(() => tags.update(() => ["late"])).toThrow();
            return tags.result("page value", ["page"]);
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected completed static loaders");
  expect(outcome.values.map(({ value }) => value)).toEqual([
    "root value",
    "section value",
    "page value",
  ]);
  expect(outcome.dynamicTags).toEqual(["shared", "root final", "page"]);
  expect(() => saved!.result("expired", [])).toThrow();
});

test("unreturned and foreign results cannot publish another invocation's tags", async () => {
  let foreign: unknown;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "layout:root",
          load: ({ tags }) => {
            tags.set(["root"]);
            foreign = tags.result("unused", ["foreign"]);
            return "ordinary";
          },
        },
        { producingRouteId: "page:item", load: () => foreign },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("failure");
  if (outcome.kind !== "failure") throw new Error("Expected foreign result rejection");
  expect(outcome.cause).toBeInstanceOf(TypeError);
  expect(outcome.producingRouteId).toBe("page:item");
  expect(outcome.values[0]?.value).toBe("ordinary");
  expect("dynamicTags" in outcome).toBe(false);
});

test("a terminal result retains its captured tags after cancellation", async () => {
  const controller = new AbortController();
  const response = new Response("stop");
  let laterCalls = 0;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: async ({ tags }) => {
            await Promise.resolve();
            const result = tags.result(response, ["terminal"]);

            controller.abort(new Error("cancelled after result"));
            return result;
          },
        },
        { producingRouteId: "unreachable", load: () => ++laterCalls },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    controller.signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("response");
  if (outcome.kind !== "response") throw new Error("Expected terminal response");
  expect(outcome.response).toBe(response);
  expect(outcome.dynamicTags).toEqual(["terminal"]);
  expect(laterCalls).toBe(0);
});

test("cancellation during final tag capture prevents publication", async () => {
  const controller = new AbortController();
  const reason = new Error("superseded during capture");
  const finalTags = ["late"];

  Object.defineProperty(finalTags, 0, {
    get() {
      controller.abort(reason);
      return "late";
    },
  });

  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: ({ tags }) => {
            tags.set(["prior"]);
            expect(() => tags.result("not published", finalTags)).toThrow();
            return "retained";
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    controller.signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("aborted");
  if (outcome.kind !== "aborted") throw new Error("Expected cancelled generation");
  expect(outcome.reason).toBe(reason);
  expect("dynamicTags" in outcome).toBe(false);
});

test("ordinary result-shaped values remain opaque to static tag handling", async () => {
  let reads = 0;
  const value = {
    get value() {
      reads += 1;
      throw new Error("unexpected value read");
    },
    get tags() {
      reads += 1;
      throw new Error("unexpected tags read");
    },
    finalTags: ["not a contribution"],
  };
  const validated: unknown[] = [];
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [{ producingRouteId: "page:item", load: () => value }],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    (result) => validated.push(result),
    () => {},
  );

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected ordinary value");
  expect(outcome.values[0]?.value).toBe(value);
  expect(validated[0]).toBe(value);
  expect(outcome.dynamicTags).toEqual([]);
  expect(reads).toBe(0);
});

test("thenable access and invocation cannot write through a returned loader's handle", async () => {
  let reads = 0;
  let calls = 0;
  const outcome = await executeMatchedStaticLoadProgram(
    {
      version: 1,
      literalTags: [],
      actions: [
        {
          producingRouteId: "page:item",
          load: ({ tags }) => {
            tags.set(["during"]);
            return {
              // oxlint-disable-next-line unicorn/no-thenable -- Reading the loader's then getter must observe a closed handle.
              get then() {
                reads += 1;
                expect(() => tags.set(["getter"])).toThrow();
                return (resolve: (value: string) => void) => {
                  calls += 1;
                  expect(() => tags.update(() => ["method"])).toThrow();
                  resolve("complete");
                };
              },
            };
          },
        },
      ],
    },
    { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
    new AbortController().signal,
    () => {},
    () => {},
  );

  expect(outcome.kind).toBe("values");
  if (outcome.kind !== "values") throw new Error("Expected completed thenable");
  expect(outcome.values[0]?.value).toBe("complete");
  expect(outcome.dynamicTags).toEqual(["during"]);
  expect(reads).toBe(1);
  expect(calls).toBe(1);
});

test.each(["call", "then getter", "then method"] as const)(
  "a throwing static %s preserves its cause and closes both tag operations",
  async (phase) => {
    const cause = new Error(phase);
    let saved: Route.StaticLoadTags | undefined;
    const outcome = await executeMatchedStaticLoadProgram(
      {
        version: 1,
        literalTags: [],
        actions: [
          {
            producingRouteId: "page:item",
            load: ({ tags }) => {
              saved = tags;
              tags.set(["temporary"]);

              if (phase === "call") throw cause;

              return {
                // oxlint-disable-next-line unicorn/no-thenable -- Distinguish a throwing getter from a throwing then method.
                get then() {
                  if (phase === "then getter") throw cause;

                  return () => {
                    throw cause;
                  };
                },
              };
            },
          },
        ],
      },
      { request: undefined, canonicalMount: "/", routeId: "page:item", params: {}, inputs: {} },
      new AbortController().signal,
      () => {},
      () => {},
    );

    expect(outcome.kind).toBe("failure");
    if (outcome.kind !== "failure") throw new Error("Expected original exception");
    expect(outcome.cause).toBe(cause);
    expect("dynamicTags" in outcome).toBe(false);
    expect(() => saved!.set(["late"])).toThrow();
    expect(() => saved!.result("late", [])).toThrow();
  },
);

describe("executeMatchedRouteLoadProgram", () => {
  test("awaits route callbacks in order with the same context and preserves their values", async () => {
    const loadContext = context();
    const objectValue = { owner: "root" };
    const trace: string[] = [];
    const seenContexts: Route.LoadContext[] = [];
    const validatedValues: unknown[] = [];
    let callbackThis: unknown = "not called";
    let rootSettled = false;
    let pageSawRootSettled = false;
    let resolveRoot!: (value: unknown) => void;
    const pendingRoot = new Promise<unknown>((resolve) => {
      resolveRoot = resolve;
    });
    const rootLoad: Route.Load = function (this: unknown, receivedContext) {
      // oxlint-disable-next-line typescript/no-this-alias -- The actual callback receiver is the public invocation contract under test.
      callbackThis = this;
      trace.push("root:start");
      seenContexts.push(receivedContext);
      return pendingRoot.then((value) => {
        rootSettled = true;
        trace.push("root:settled");
        return value;
      });
    };
    const middleLoad: Route.Load = (receivedContext) => {
      trace.push("middle:start");
      seenContexts.push(receivedContext);
      return undefined;
    };
    const pageLoad: Route.Load = async (receivedContext) => {
      trace.push("page:start");
      pageSawRootSettled = rootSettled;
      seenContexts.push(receivedContext);
      return 42;
    };

    const execution = executeMatchedRouteLoadProgram(
      {
        version: 1,
        actions: [
          { producingRouteId: "layout:root", load: rootLoad },
          { producingRouteId: "layout:middle", load: middleLoad },
          { producingRouteId: "page:item", load: pageLoad },
        ],
      },
      loadContext,
      (value) => {
        if (value === objectValue) {
          trace.push("root:validated");
        } else if (value === undefined) {
          trace.push("middle:validated");
        } else {
          trace.push("page:validated");
        }

        validatedValues.push(value);
      },
    );

    expect(trace).toEqual(["root:start"]);
    resolveRoot(objectValue);
    const outcome = await execution;

    expect(outcome.kind).toBe("values");
    if (outcome.kind !== "values") throw new Error("Expected ordinary loader values");
    expect(trace).toEqual([
      "root:start",
      "root:settled",
      "root:validated",
      "middle:start",
      "middle:validated",
      "page:start",
      "page:validated",
    ]);
    expect(pageSawRootSettled).toBe(true);
    expect(seenContexts).toEqual([loadContext, loadContext, loadContext]);
    expect(seenContexts[0]).toBe(loadContext);
    expect(seenContexts[1]).toBe(loadContext);
    expect(seenContexts[2]).toBe(loadContext);
    expect(seenContexts[0]?.request).toBe(loadContext.request);
    expect(validatedValues).toHaveLength(3);
    expect(validatedValues[0]).toBe(objectValue);
    expect(validatedValues[1]).toBeUndefined();
    expect(validatedValues[2]).toBe(42);
    expect(callbackThis).toBeUndefined();
    expect(outcome.values.map(({ producingRouteId }) => producingRouteId)).toEqual([
      "layout:root",
      "layout:middle",
      "page:item",
    ]);
    expect(outcome.values[0]?.value).toBe(objectValue);
    expect(outcome.values[1]?.value).toBeUndefined();
    expect(outcome.values[2]?.value).toBe(42);
    expect(Object.isFrozen(outcome)).toBe(true);
    expect(Object.isFrozen(outcome.values)).toBe(true);
    expect(Object.isFrozen(outcome.values[0])).toBe(true);
    expect(Object.isFrozen(objectValue)).toBe(false);
  });

  test("attributes a transfer validation failure and stops before the next loader", async () => {
    const loadContext = context();
    const priorValue = { from: "layout:root" };
    const invalidValue = { from: "layout:section" };
    const transferFailure = new TypeError("route value cannot transfer");
    const validatedValues: unknown[] = [];
    let laterCalls = 0;
    const outcome = await executeMatchedRouteLoadProgram(
      {
        version: 1,
        actions: [
          { producingRouteId: "layout:root", load: () => priorValue },
          { producingRouteId: "layout:section", load: () => invalidValue },
          {
            producingRouteId: "page:item",
            load: () => {
              laterCalls += 1;
              return "must not run";
            },
          },
        ],
      },
      loadContext,
      (value) => {
        validatedValues.push(value);

        if (value === invalidValue) throw transferFailure;
      },
    );

    expect(outcome.kind).toBe("failure");
    if (outcome.kind !== "failure") throw new Error("Expected a result transfer failure");
    expect(outcome.cause).toBe(transferFailure);
    expect(outcome.producingRouteId).toBe("layout:section");
    expect(outcome.values).toHaveLength(1);
    expect(outcome.values[0]?.producingRouteId).toBe("layout:root");
    expect(outcome.values[0]?.value).toBe(priorValue);
    expect(validatedValues).toHaveLength(2);
    expect(validatedValues[0]).toBe(priorValue);
    expect(validatedValues[1]).toBe(invalidValue);
    expect(laterCalls).toBe(0);
  });

  test("reports pre-abort before invoking any loader", async () => {
    let calls = 0;
    const load: Route.Load = () => {
      calls += 1;
      return "unreachable";
    };
    const programs: readonly (readonly MatchedRouteLoadActionV1[])[] = [
      [],
      [{ producingRouteId: "page:item", load }],
    ];

    for (const actions of programs) {
      const controller = new AbortController();
      const reason = new Error("request cancelled");
      let validationCalls = 0;

      controller.abort(reason);
      calls = 0;
      const outcome = await executeMatchedRouteLoadProgram(
        { version: 1, actions },
        context(controller.signal),
        () => {
          validationCalls += 1;
        },
      );

      expect(outcome.kind).toBe("aborted");
      if (outcome.kind !== "aborted") throw new Error("Expected an aborted request");
      expect(outcome.reason).toBe(reason);
      expect(outcome.values).toEqual([]);
      expect(calls).toBe(0);
      expect(validationCalls).toBe(0);
    }
  });

  test("awaits an in-flight value after abort and retains it without starting the next loader", async () => {
    const controller = new AbortController();
    const reason = new Error("request cancelled");
    const value = { retained: true };
    let resolveLoad!: (value: unknown) => void;
    const pendingValue = new Promise<unknown>((resolve) => {
      resolveLoad = resolve;
    });
    let settled = false;
    let calls = 0;
    const validatedValues: unknown[] = [];
    const firstLoad: Route.Load = () => {
      calls += 1;
      return pendingValue;
    };
    const laterLoad: Route.Load = () => {
      calls += 1;
      return "must not run";
    };
    const execution = executeMatchedRouteLoadProgram(
      {
        version: 1,
        actions: [
          { producingRouteId: "layout:root", load: firstLoad },
          { producingRouteId: "page:item", load: laterLoad },
        ],
      },
      context(controller.signal),
      (receivedValue) => validatedValues.push(receivedValue),
    ).then((outcome) => {
      settled = true;
      return outcome;
    });

    controller.abort(reason);
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveLoad(value);
    const outcome = await execution;

    expect(outcome.kind).toBe("aborted");
    if (outcome.kind !== "aborted") throw new Error("Expected an aborted request");
    expect(outcome.reason).toBe(reason);
    expect(outcome.values).toHaveLength(1);
    expect(outcome.values[0]?.producingRouteId).toBe("layout:root");
    expect(outcome.values[0]?.value).toBe(value);
    expect(validatedValues).toHaveLength(1);
    expect(validatedValues[0]).toBe(value);
    expect(calls).toBe(1);
  });

  test("preserves a loader rejection and earlier route values with or without request abort", async () => {
    for (const abortWhilePending of [false, true]) {
      const controller = new AbortController();
      const reason = new Error("request cancelled");
      const failure = { failure: "original callback rejection" };
      const priorValue = { from: "root" };
      let rejectLoad!: (cause: unknown) => void;
      const pendingFailure = new Promise<unknown>((_resolve, reject) => {
        rejectLoad = reject;
      });
      let beginFailure!: () => void;
      const failureStarted = new Promise<void>((resolve) => {
        beginFailure = resolve;
      });
      let settled = false;
      let laterCalls = 0;
      const validatedValues: unknown[] = [];
      const outcomePromise = executeMatchedRouteLoadProgram(
        {
          version: 1,
          actions: [
            { producingRouteId: "layout:root", load: () => priorValue },
            {
              producingRouteId: "layout:section",
              load: () => {
                beginFailure();
                return pendingFailure;
              },
            },
            {
              producingRouteId: "page:item",
              load: () => {
                laterCalls += 1;
                return "must not run";
              },
            },
          ],
        },
        context(controller.signal),
        (value) => validatedValues.push(value),
      ).then((outcome) => {
        settled = true;
        return outcome;
      });

      await failureStarted;
      expect(settled).toBe(false);
      if (abortWhilePending) controller.abort(reason);
      rejectLoad(failure);
      const outcome = await outcomePromise;

      expect(outcome.kind).toBe("failure");
      if (outcome.kind !== "failure") throw new Error("Expected a loader failure");
      expect(outcome.cause).toBe(failure);
      expect(outcome.producingRouteId).toBe("layout:section");
      expect(outcome.values).toHaveLength(1);
      expect(outcome.values[0]?.value).toBe(priorValue);
      expect(validatedValues).toHaveLength(1);
      expect(validatedValues[0]).toBe(priorValue);
      expect(laterCalls).toBe(0);
    }
  });

  test("returns the original Response and prior values with or without request abort", async () => {
    for (const abortWhilePending of [false, true]) {
      const controller = new AbortController();
      const reason = new Error("request cancelled");
      const priorValue = { retained: true };
      const response = new Response("native response body", {
        status: 207,
        headers: { "x-native-response": "preserved" },
      });
      let resolveLoad!: (value: unknown) => void;
      const pendingResponse = new Promise<unknown>((resolve) => {
        resolveLoad = resolve;
      });
      let beginResponse!: () => void;
      const responseStarted = new Promise<void>((resolve) => {
        beginResponse = resolve;
      });
      let settled = false;
      let laterCalls = 0;
      const validatedValues: unknown[] = [];
      const outcomePromise = executeMatchedRouteLoadProgram(
        {
          version: 1,
          actions: [
            { producingRouteId: "layout:root", load: () => priorValue },
            {
              producingRouteId: "layout:section",
              load: () => {
                beginResponse();
                return pendingResponse;
              },
            },
            {
              producingRouteId: "page:item",
              load: () => {
                laterCalls += 1;
                return "must not run";
              },
            },
          ],
        },
        context(controller.signal),
        (value) => validatedValues.push(value),
      ).then((outcome) => {
        settled = true;
        return outcome;
      });

      await responseStarted;
      expect(settled).toBe(false);
      if (abortWhilePending) controller.abort(reason);
      resolveLoad(response);
      const outcome = await outcomePromise;

      expect(outcome.kind).toBe("response");
      if (outcome.kind !== "response") throw new Error("Expected a native Response");
      expect(outcome.response).toBe(response);
      expect(outcome.producingRouteId).toBe("layout:section");
      expect(outcome.values).toHaveLength(1);
      expect(outcome.values[0]?.value).toBe(priorValue);
      expect(validatedValues).toHaveLength(1);
      expect(validatedValues[0]).toBe(priorValue);
      expect(response.bodyUsed).toBe(false);
      expect(laterCalls).toBe(0);
    }
  });
});
