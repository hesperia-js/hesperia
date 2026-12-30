import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createRuntimeRoot, type Rendered } from "../../packages/hesperia/src/runtime/dom.ts";
import { Owner, RenderFault } from "../../packages/hesperia/src/runtime/owner.ts";
import {
  assertServerProgressiveShell,
  createServerProgressiveController,
  serverProgressiveControllerFor,
} from "../../packages/hesperia/src/runtime/progressive-server.ts";
import {
  acquireProgressiveSource,
  issueProgressiveSource,
} from "../../packages/hesperia/src/runtime/progressive-source.ts";

const policy = Object.freeze({
  version: 1,
  identity: "controller-test",
  revision: 1,
  maxBoundaryCount: 2,
  maxFrameBytes: 1024,
  maxBoundaryBytes: 512,
  maxQueuedBytes: 2048,
  maxQueuedEvents: 2,
  maxRegionNodes: 16,
  maxRegionTextBytes: 256,
});

const outstanding = new Set<() => Promise<void>>();

afterEach(async () => {
  const results = await Promise.allSettled([...outstanding].map((close) => close()));
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );

  if (failures.length) throw new AggregateError(failures, "Progressive fixture cleanup failed");
});

function openBoundary() {
  const window = new Window();
  let root: Owner | undefined;

  const close = async () => {
    outstanding.delete(close);

    try {
      await root?.dispose();
    } finally {
      await window.happyDOM.close();
    }
  };

  outstanding.add(close);

  const { owner, context } = createRuntimeRoot(window.document.body as unknown as Element, {
    development: false,
  });

  root = owner;

  const controller = createServerProgressiveController(
    owner,
    "response",
    policy.maxBoundaryCount,
    policy,
  );
  const range = new Owner(context, owner, "root/results");
  const output: Rendered[] = [];
  const boundary = controller.registerBoundary(range, "results", "results-key", (value) => {
    output[0] = value;
  });

  range.asyncBoundary = boundary.host;

  const loading = new Owner(context, range, "root/results/loading");
  const content = new Owner(context, range, "root/results/content");

  boundary.bindOwners(loading, content);
  boundary.selectLoading("loading");
  controller.setRootOutput(output);

  const shell = controller.sealShell(controller.asyncBoundaryHostRecords(), []);

  return { owner, controller, boundary, content, shell, close };
}

test("equal response names do not make independent shells interchangeable", async () => {
  const first = openBoundary();
  const second = openBoundary();

  try {
    expect(first.shell.responseIdentity).toBe(second.shell.responseIdentity);
    expect(() => assertServerProgressiveShell(first.content, second.shell)).toThrow(
      "no actual response producer provenance",
    );
    expect(() => first.controller.waitForShellSelection(second.shell.boundaries)).toThrow(
      "unknown boundary",
    );
    await first.controller.waitForShellSelection(first.shell.boundaries);
  } finally {
    first.controller.cancel();
    second.controller.cancel();
    await Promise.all([first.close(), second.close()]);
  }
});

test("complete settlement waits for content work before replacing loading output", async () => {
  const session = openBoundary();
  const { controller, boundary, content, shell } = session;
  const work = Promise.withResolvers<void>();

  try {
    assertServerProgressiveShell(content, shell);
    expect(shell.boundaries[0]).toBe(boundary.descriptor);
    expect(shell.asyncBoundaries[0]?.selected).toBe("loading");
    expect(serverProgressiveControllerFor(content)).toBe(controller);

    boundary.host.capture(content, work.promise);

    const completion = controller.settleBoundaries(() => shell.boundaries);

    expect(boundary.complete("ready", [])).toBe(true);
    await Promise.resolve();
    expect(shell.output).toStrictEqual(["loading"]);

    work.resolve();
    await completion;
    await controller.settled;

    expect(shell.output).toStrictEqual(["ready"]);
    expect(controller.settledAsyncBoundaryHosts()).toStrictEqual([
      {
        boundary: boundary.descriptor,
        parentOwnerId: session.owner.identity,
        loadingOwnerId: "root/results/loading",
        contentOwnerId: content.identity,
        selected: "content",
      },
    ]);
    expect(controller.settledBoundaryFailures()).toStrictEqual([]);
    expect(boundary.complete("stale", [])).toBe(false);
    expect(shell.output).toStrictEqual(["ready"]);
  } finally {
    work.resolve();
    await session.close();
  }

  expect(() => serverProgressiveControllerFor(content)).toThrow("no actual server render session");
});

test("a captured content rejection reaches readiness and complete settlement unchanged", async () => {
  const session = openBoundary();
  const { controller, boundary, content, shell } = session;
  const work = Promise.withResolvers<void>();
  const failure = new Error("content rejected");

  try {
    boundary.host.capture(content, work.promise);

    const completion = controller.settleBoundaries(() => shell.boundaries);

    expect(boundary.complete("unpublishable", [])).toBe(true);
    work.reject(failure);
    await expect(completion).rejects.toBe(failure);
    await expect(boundary.ready).rejects.toBe(failure);
    await controller.settled;

    expect(shell.output).toStrictEqual(["loading"]);
    expect(() => controller.settledAsyncBoundaryHosts()).toThrow("successful complete settlement");
  } finally {
    work.resolve();
    await session.close();
  }
});

test("source cancellation joins original work through late content rejection", async () => {
  const session = openBoundary();
  const { controller, boundary, content } = session;
  const work = Promise.withResolvers<void>();

  try {
    const producer = controller.producer;

    if (!producer) throw new Error("Missing progressive producer");

    const source = issueProgressiveSource(producer);
    const use = acquireProgressiveSource(source);
    const reason = new Error("response aborted");

    expect(use.settled).toBe(controller.settled);
    expect(() => acquireProgressiveSource(source)).toThrow("already acquired");
    controller.retainOriginal(content, work.promise);

    let joined = false;

    const observed = use.settled.then(() => {
      joined = true;
    });

    use.cancel(reason);
    use.cancel(new Error("second abort"));
    await Promise.resolve();
    expect(joined).toBe(false);
    let thrown: unknown;

    try {
      controller.sealShell([], []);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(reason);
    expect(boundary.fail(reason)).toStrictEqual({ kind: "already-selected" });

    work.reject(new Error("late rejection"));
    await observed;
    expect(joined).toBe(true);
  } finally {
    work.resolve();
    await session.close();
  }
});

test("a Promise proxy is refused without reading its then property", async () => {
  const session = openBoundary();
  const { controller, boundary, content, shell } = session;
  let thenRead = false;
  const authored = new Proxy(Promise.resolve(), {
    get(target, key, receiver) {
      if (key !== "then") return Reflect.get(target, key, receiver);

      thenRead = true;
      throw new Error("authored then must not be read");
    },
  });

  try {
    controller.retainOriginal(content, authored);

    const results = await Promise.allSettled([boundary.ready, controller.settled]);
    const [ready, settled] = results;

    expect(thenRead).toBe(false);
    expect(ready?.status).toBe("rejected");
    expect(settled?.status).toBe("rejected");

    if (ready?.status !== "rejected" || settled?.status !== "rejected")
      throw new Error("Expected unacknowledged original work");

    expect(ready.reason).toBe(settled.reason);
    expect(settled.reason).toMatchObject({ name: "ServerOriginalWorkUnacknowledgedError" });
    expect(settled.reason.cause).toBeInstanceOf(TypeError);
    expect(shell.output).toStrictEqual(["loading"]);
    expect(() => controller.settledAsyncBoundaryHosts()).toThrow("successful complete settlement");
  } finally {
    controller.cancel();
    await session.close();
  }
});

test("cancelled source joins every original owner work item without publishing late output", async () => {
  const session = openBoundary();
  const { controller, boundary, content, shell } = session;
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const reason = new Error("cancelled response");

  try {
    const producer = controller.producer;

    if (!producer) throw new Error("Missing progressive producer");

    const source = issueProgressiveSource(producer);
    const use = acquireProgressiveSource(source);

    expect(() => controller.retainOriginal(session.owner, first.promise)).toThrow(
      "no actual enclosing server boundary",
    );

    boundary.host.capture(content, first.promise);
    controller.retainOriginal(content, second.promise);

    let joined = false;
    const observed = use.settled.then(
      () => {
        joined = true;
        return { status: "fulfilled" } as const;
      },
      (failure: unknown) => {
        joined = true;
        return { status: "rejected", reason: failure } as const;
      },
    );
    const range = content.parent;

    if (!range) throw new Error("Missing progressive boundary Owner");

    const readiness = Promise.allSettled([boundary.ready]);
    const retirement = Promise.allSettled([range.dispose(reason)]);

    use.cancel(reason);
    expect(boundary.complete("Total 42", [])).toBe(false);
    const [ready] = await readiness;

    if (ready.status !== "rejected") throw new Error("Expected a cancelled boundary");

    expect(ready.reason).toBeInstanceOf(RenderFault);
    expect(ready.reason.kind).toBe("cancelled");
    expect(shell.output).toStrictEqual(["loading"]);

    first.resolve();
    await first.promise.then(() => undefined);
    await Promise.resolve();

    expect(joined).toBe(false);
    expect(shell.output).toStrictEqual(["loading"]);

    second.reject(new Error("late original failure"));
    expect(await observed).toStrictEqual({ status: "fulfilled" });
    expect(await retirement).toStrictEqual([{ status: "fulfilled", value: undefined }]);

    expect(joined).toBe(true);
    expect(shell.output).toStrictEqual(["loading"]);
    let thrown: unknown;

    try {
      controller.sealShell([], []);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(reason);
  } finally {
    first.resolve();
    second.resolve();
    controller.cancel(reason);
    await session.close();
  }
});
