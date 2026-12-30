import { afterEach, expect, test } from "bun:test";
import {
  captureReactiveConstruction,
  computed,
  createGraph,
  createQuery,
  createStore,
  defineContract,
  preparePassiveTransferClaim,
  prepareRequiredTransferAdoption,
  prepareRequiredTransferCapture,
  signal,
  type RequiredTransferCodec,
} from "aeolia";
import {
  asyncBoundary,
  acquireServerRenderSessionLifetime,
  bindImported,
  createNativeOperationPolicy,
  createRecordedAeoliaGraph,
  createRequestApiScope,
  defineComponent,
  markImportedApi,
  Owner,
  registerNativeQueryObservation,
  renderServerComponent,
} from "../../packages/hesperia/src/runtime/index.ts";
import { NativeHttpWorkLedger } from "../../packages/hesperia/src/runtime/native-http-work.ts";
import { runCheckedSourcePlanPreparation } from "../../packages/hesperia/src/runtime/native-owner.ts";
import { readOwnerCleanupDisposition } from "../../packages/hesperia/src/runtime/owner.ts";
import { createDataApplication } from "../../packages/hesperia/src/data/environment.ts";
import {
  acquireProgressiveSource,
  claimProgressiveSource,
  type ClaimedProgressiveSourceV1,
  type ProgressiveEncodingResultV1,
} from "../../packages/hesperia/src/runtime/progressive-source.ts";

const cleanups: (() => void)[] = [];

function retain<T extends { dispose(): void }>(resource: T): T {
  cleanups.push(() => resource.dispose());

  return resource;
}

type RetirementOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

const progressiveTestPolicy = Object.freeze({
  version: 1,
  identity: "hesperia.progressive/native/1",
  revision: 1,
  maxBoundaryCount: 1,
  maxBoundaryBytes: 1024,
  maxQueuedBytes: 2048,
  maxQueuedEvents: 2,
  maxFrameBytes: 2048,
  maxRegionNodes: 1,
  maxRegionTextBytes: 1024,
});

function createServerPreparationFixture(identity: string, prepare: (input: unknown) => unknown) {
  let fetchCalls = 0;
  const definition = createQuery({
    name: `${identity}.query`,
    key: (input: string) => `${identity}/${input}`,
    fetch: async (input: string) => {
      fetchCalls++;

      return input;
    },
  });
  const contract = defineContract({
    namespace: identity,
    operations: { query: definition },
  });
  const sourceGraph = createRecordedAeoliaGraph(createGraph, { contract });
  const lifetime = acquireServerRenderSessionLifetime();
  let sourceGraphDisposed = false;
  const disposeSourceGraph = (): void => {
    if (sourceGraphDisposed) return;

    sourceGraphDisposed = true;
    sourceGraph.dispose();
  };

  try {
    const imported = markImportedApi(
      sourceGraph,
      contract,
      (api) => ({ query: api.query }),
      new Map([[definition, { prepare }]]),
    );
    const session = lifetime.create(identity);

    session.setApiScope(createRequestApiScope(session.owner.signal));

    const api = bindImported(session.owner, imported) as typeof imported;

    return {
      lifetime,
      session,
      query: api.query,
      fetchCalls: () => fetchCalls,
      disposeSourceGraph,
    };
  } catch (reason) {
    void lifetime.retire().catch(() => undefined);
    disposeSourceGraph();

    throw reason;
  }
}

function expectRetirementSucceeded(outcome: RetirementOutcome): void {
  if (outcome.kind === "rejected") throw outcome.reason;

  expect(outcome.kind).toBe("fulfilled");
}

function withTestDeadline<T>(operation: Promise<T>, description: string): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${description} did not settle before the test deadline`)),
      5_000,
    );
  });

  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

function finishTestCleanup(
  primaryFailure: { readonly error: unknown } | undefined,
  cleanupFailures: readonly unknown[],
  description: string,
): void {
  if (cleanupFailures.length > 0) {
    const cleanupFailure =
      cleanupFailures.length === 1
        ? cleanupFailures[0]
        : new AggregateError(cleanupFailures, `${description} cleanup failed`);

    if (primaryFailure) {
      try {
        console.error(
          `${description} cleanup failed after the primary test failure`,
          cleanupFailure,
        );
      } catch {
        // Preserve the primary failure if reporting itself is intercepted.
      }
    } else {
      throw cleanupFailure;
    }
  }

  if (primaryFailure) throw primaryFailure.error;
}

afterEach(() => {
  const errors: unknown[] = [];

  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      cleanup();
    } catch (error) {
      errors.push(error);

      console.error("Server session lifetime fixture cleanup failed", error);
    }
  }

  if (errors.length)
    throw new AggregateError(errors, "Server session lifetime fixture cleanup failed");
});

test("server session lifetimes retire unused records and fence repeated creation before option reads", async () => {
  const closed = retain(acquireServerRenderSessionLifetime());

  await expect(closed.retire()).resolves.toBeUndefined();

  let closedOptionReads = 0;
  const closedOptions = new Proxy(
    {},
    {
      get() {
        closedOptionReads++;

        throw new Error("A closed lifetime must not read session options");
      },
    },
  );

  expect(() => closed.create("closed-lifetime", closedOptions)).toThrow(
    "A server render lifetime permits one construction before close",
  );

  expect(closedOptionReads).toBe(0);

  const used = retain(acquireServerRenderSessionLifetime());

  used.create("one-use-lifetime");

  let reusedOptionReads = 0;
  const reusedOptions = new Proxy(
    {},
    {
      get() {
        reusedOptionReads++;

        throw new Error("A reused lifetime must not read session options");
      },
    },
  );

  expect(() => used.create("second-construction", reusedOptions)).toThrow(
    "A server render lifetime permits one construction before close",
  );

  expect(reusedOptionReads).toBe(0);

  await expect(used.retire()).resolves.toBeUndefined();
});

test("server session retirement waits for every constructed physical Owner to close", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("detached-physical-owner");
  const child = new Owner(session.owner.context, session.owner, "root/detached-physical-owner");
  const childIndex = session.owner.children.indexOf(child);
  const events: string[] = [];
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  try {
    expect(childIndex).toBeGreaterThanOrEqual(0);

    session.owner.children.splice(childIndex, 1);

    retirement = lifetime.retire();
    retirementObservation = retirement.then(
      () => {
        events.push("retired");

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        events.push("retired");

        return { kind: "rejected" as const, reason };
      },
    );

    const closeChild = Promise.resolve().then(() => {
      expect(child.state).toBe("building");

      expect(child.disposeWithErrors(undefined)).toStrictEqual([]);

      events.push("child-closed");
    });
    const [outcome] = await withTestDeadline(
      Promise.all([retirementObservation, closeChild]),
      "constructed physical Owner closure",
    );

    expect(events).toStrictEqual(["child-closed", "retired"]);

    expect(child.state).toBe("destroyed");

    expectRetirementSucceeded(outcome);
  } catch (error) {
    primaryFailure = { error };
  }

  const cleanupFailures: unknown[] = [];

  if (child.state !== "destroyed") {
    try {
      cleanupFailures.push(...child.disposeWithErrors(undefined));
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    retirement ??= lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup physical Owner retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Constructed physical Owner test");
}, 20_000);

test("server session retirement returns the cached promise during reentrant cleanup", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("reentrant-lifetime-close");
  let reentrantRetirement: Promise<void> | undefined;

  session.owner.onCleanup(() => {
    reentrantRetirement = lifetime.retire();
  });

  const retirement = lifetime.retire();

  expect(reentrantRetirement).toBe(retirement);

  expect(lifetime.retire()).toBe(retirement);

  await expect(retirement).resolves.toBeUndefined();
});

test("closing one server session lifetime leaves another session owner usable", async () => {
  const firstLifetime = retain(acquireServerRenderSessionLifetime());
  const first = firstLifetime.create("session-lifetime-first");
  const secondLifetime = retain(acquireServerRenderSessionLifetime());
  const second = secondLifetime.create("session-lifetime-second");

  firstLifetime.dispose();

  expect(first.owner.signal.aborted).toBe(true);

  expect(second.owner.signal.aborted).toBe(false);

  const survivingChild = new Owner(second.owner.context, second.owner, "root/surviving-child");

  expect(second.owner.children).toContain(survivingChild);

  await expect(firstLifetime.retire()).resolves.toBeUndefined();

  await expect(secondLifetime.retire()).resolves.toBeUndefined();
});

test("server session construction preserves the original option getter failure, including undefined", async () => {
  const causes = [undefined, Object.freeze({ message: "project policy getter failed" })] as const;

  for (const cause of causes) {
    const lifetime = retain(acquireServerRenderSessionLifetime());
    let optionReads = 0;
    const options = {
      get projectPolicy(): never {
        optionReads++;

        throw cause;
      },
    };
    const noThrow = Symbol("session construction did not throw");
    let creationFailure: unknown = noThrow;

    try {
      lifetime.create("partial-lifetime", options);
    } catch (error) {
      creationFailure = error;
    }

    expect(optionReads).toBe(1);

    expect(creationFailure).toBe(cause);

    const outcome = await lifetime.retire().then(
      () => ({ kind: "fulfilled" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );

    if (outcome.kind !== "rejected")
      throw new Error("A failed session construction must remain unacknowledged");

    if (!(outcome.error instanceof Error))
      throw new Error("An unacknowledged construction must retain its caller cause");

    expect(outcome.error.message).toBe("Server runtime construction is unacknowledged");

    expect(Object.hasOwn(outcome.error, "cause")).toBe(true);

    expect(outcome.error.cause).toBe(cause);
  }
});

test("server session retirement waits for progressive controller originals after Owner cancellation", async () => {
  const nativePromiseThen = Promise.prototype.then;
  const nativeApply = Reflect.apply;
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const events: string[] = [];
  let resolveContent!: (value: string) => void;
  let contentReleased = false;
  const pendingContent = new Promise<string>((resolve) => {
    resolveContent = resolve;
  });
  const originalSettled = nativeApply(nativePromiseThen, pendingContent, [
    () => {
      events.push("original-settled");

      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      events.push("original-settled");

      return { kind: "rejected" as const, reason };
    },
  ]) as Promise<RetirementOutcome>;
  let controllerSettled: Promise<void> | undefined;
  let controllerObservation: Promise<RetirementOutcome> | undefined;
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  const releaseContent = (value: string): void => {
    if (contentReleased) return;

    contentReleased = true;
    resolveContent(value);
  };

  try {
    const session = lifetime.create("progressive-controller-original", {
      progressive: progressiveTestPolicy,
    });
    const progressive = session.progressive;

    if (!progressive)
      throw new Error("The test session must create its actual progressive controller");

    let contentStarted = false;

    asyncBoundary(
      session.owner,
      "held-progressive-content",
      () => "loading",
      () => {
        contentStarted = true;

        return pendingContent;
      },
    );

    expect(contentStarted).toBe(true);

    controllerSettled = progressive.settled;
    controllerObservation = controllerSettled.then(
      () => {
        events.push("controller-settled");

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        events.push("controller-settled");

        return { kind: "rejected" as const, reason };
      },
    );

    retirement = lifetime.retire();
    retirementObservation = retirement.then(
      () => {
        events.push("retired");

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        events.push("retired");

        return { kind: "rejected" as const, reason };
      },
    );

    expect(session.owner.state).toBe("destroyed");

    releaseContent("released after owner cancellation");

    const [originalOutcome, controllerOutcome, retirementOutcome] = await withTestDeadline(
      Promise.all([originalSettled, controllerObservation, retirementObservation]),
      "progressive controller retirement",
    );

    expect(originalOutcome.kind).toBe("fulfilled");

    expect(controllerOutcome.kind).toBe("fulfilled");

    expectRetirementSucceeded(retirementOutcome);

    expect(events).toStrictEqual(["original-settled", "controller-settled", "retired"]);
  } catch (error) {
    primaryFailure = { error };
  }

  try {
    retirement ??= lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  releaseContent("released during test cleanup");

  try {
    await withTestDeadline(originalSettled, "cleanup progressive original");
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (controllerSettled && !controllerObservation) {
    try {
      controllerObservation = controllerSettled.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (controllerObservation) {
    try {
      await withTestDeadline(controllerObservation, "cleanup progressive controller settlement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup progressive session retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Progressive controller retirement test");
}, 20_000);

for (const encoderRejects of [false, true]) {
  test(`native HTTP use observes late complete-frame encoding after cancellation (rejects=${encoderRejects})`, async () => {
    const lifetime = retain(acquireServerRenderSessionLifetime());
    const ledger = new NativeHttpWorkLedger(
      () => {},
      () => {},
      () => {
        throw new Error("Unexpected response handoff");
      },
      () => {},
    );
    const entry = {};
    const request = new Request("https://example.test/progressive");
    const use = ledger.acquire(entry, request);
    const reason = new Error("late complete-frame encoding failed");
    let resolveEncoder!: (result: ProgressiveEncodingResultV1) => void;
    let rejectEncoder!: (reason: unknown) => void;
    const originalEncoder = new Promise<ProgressiveEncodingResultV1>((resolve, reject) => {
      resolveEncoder = resolve;
      rejectEncoder = reject;
    });
    let started!: () => void;
    const encoderStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let encoderCalls = 0;
    let diagnosticCalls = 0;
    let physicallyRetired = false;

    void use.retired.then(
      () => {
        physicallyRetired = true;
      },
      () => {
        physicallyRetired = true;
      },
    );

    let diagnosticSettled = false;
    let response: Response | undefined;
    let cancellation: Promise<void> | undefined;
    let primaryFailure: { readonly error: unknown } | undefined;
    const cleanupFailures: unknown[] = [];
    const diagnostic = use.lateEncodingSettled.then(
      () => {
        diagnosticCalls++;
        diagnosticSettled = true;
        return { kind: "fulfilled" as const };
      },
      (error: unknown) => {
        diagnosticCalls++;
        diagnosticSettled = true;
        return { kind: "rejected" as const, reason: error };
      },
    );

    try {
      const session = lifetime.create("native-http-late-encoding", {
        progressive: progressiveTestPolicy,
      });
      const progressive = session.progressive;

      if (!progressive) throw new Error("Missing actual progressive controller");
      expect(
        renderServerComponent(
          session,
          defineComponent(() => "shell"),
          {},
        ),
      ).toBe("shell");
      progressive.sealShell();
      expect(ledger.claim(entry, request)).toBe(use);
      expect(use.lateEncodingSettled).not.toBe(use.retired);
      response = use.createProgressiveResponse(progressive.source, {
        ...progressiveTestPolicy,
        initial: {
          kind: "frame",
          bytes: Uint8Array.of(1),
          transaction: { commit() {}, discard() {} },
        },
        encode(event) {
          expect(event.kind).toBe("complete");
          encoderCalls++;
          started();
          return originalEncoder;
        },
      });
      use.observeResponse(Promise.resolve(response));
      const body = use.enrollResponseBody(response);

      if (!body) throw new Error("Missing progressive response body");
      const reader = body.getReader();

      try {
        const shell = await withTestDeadline(reader.read(), "progressive shell");

        expect(shell.done).toBe(false);
        expect(shell.value).toEqual(Uint8Array.of(1));
      } finally {
        reader.releaseLock();
      }

      await withTestDeadline(encoderStarted, "complete-frame encoder start");
      cancellation = use.cancelResponseBody(response, new Error("client cancelled"));
      use.observeDelivery(response, cancellation);
      await Promise.resolve();
      expect(physicallyRetired).toBe(false);
      expect(diagnosticSettled).toBe(false);
      expect(encoderCalls).toBe(1);

      if (encoderRejects) rejectEncoder(reason);
      else resolveEncoder({ kind: "frame", bytes: Uint8Array.of(2) });

      const outcome = await withTestDeadline(diagnostic, "late encoding diagnostic");

      expect(outcome.kind).toBe(encoderRejects ? "rejected" : "fulfilled");

      if (encoderRejects) {
        if (outcome.kind !== "rejected") throw new Error("Expected the original encoding failure");
        expect(outcome.reason).toBe(reason);
      }

      expect(diagnosticCalls).toBe(1);
      await withTestDeadline(cancellation, "native response cancellation");
      await withTestDeadline(use.retired, "physical HTTP retirement");
      await withTestDeadline(lifetime.retire(), "physical session retirement");
    } catch (error) {
      primaryFailure = { error };
    }

    resolveEncoder({ kind: "frame", bytes: Uint8Array.of(2) });

    if (response && !cancellation) {
      try {
        const released = use.cancelResponseBody(response);

        use.observeDelivery(response, released);
        await withTestDeadline(released, "cleanup response cancellation");
      } catch (error) {
        cleanupFailures.push(error);
      }
    } else if (!response) {
      try {
        use.failDispatch(new Error("test cleanup before response"));
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    try {
      await withTestDeadline(use.retired, "cleanup HTTP retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      await withTestDeadline(lifetime.retire(), "cleanup session retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }

    finishTestCleanup(primaryFailure, cleanupFailures, "Late encoder diagnostic test");
  }, 20_000);
}

for (const ownedJoin of ["settled", "lateEncodingSettled"] as const) {
  test(`progressive encoder rejects its direct ${ownedJoin} cycle`, async () => {
    const lifetime = retain(acquireServerRenderSessionLifetime());
    let source: ClaimedProgressiveSourceV1 | undefined;
    let expectedRetirementFailure: { readonly reason: unknown } | undefined;
    let primaryFailure: { readonly error: unknown } | undefined;
    const cleanupFailures: unknown[] = [];

    try {
      const session = lifetime.create(`progressive-encoder-cycle-${ownedJoin}`, {
        progressive: progressiveTestPolicy,
      });
      const progressive = session.progressive;

      if (!progressive) throw new Error("The test session requires its progressive controller");

      const definition = defineComponent(() => "cycle shell");

      expect(renderServerComponent(session, definition, {})).toBe("cycle shell");
      progressive.sealShell();

      let encoderCalls = 0;
      const exactJoin = progressive[ownedJoin];
      const settledOutcome = progressive.settled.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
      const lateOutcome = progressive.lateEncodingSettled.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );

      source = claimProgressiveSource(
        acquireProgressiveSource(progressive.source),
        () => {
          encoderCalls++;

          return exactJoin as unknown as Promise<ProgressiveEncodingResultV1>;
        },
        progressiveTestPolicy,
        {
          kind: "frame",
          bytes: Uint8Array.of(1),
          transaction: { commit() {}, discard() {} },
        },
      );

      const shell = await withTestDeadline(source.iterator.next(), "progressive shell pull");

      expect(shell.done).toBe(false);

      const streamOutcome = source.iterator.next().then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
      const [producer, stream, late] = await withTestDeadline(
        Promise.all([settledOutcome, streamOutcome, lateOutcome]),
        `progressive ${ownedJoin} cycle refusal`,
      );

      if (producer.kind === "rejected") expectedRetirementFailure = { reason: producer.reason };

      expect(encoderCalls).toBe(1);
      expect(producer.kind).toBe("rejected");
      expect(stream.kind).toBe("rejected");
      expect(late.kind).toBe("fulfilled");

      if (producer.kind !== "rejected" || stream.kind !== "rejected")
        throw new Error("The direct encoder cycle must reject producer and byte stream");

      expect(producer.reason).toMatchObject({
        kind: "server-progressive-encoding",
        message: "A progressive encoder cannot wait for its own retirement",
      });
      expect(stream.reason).toBe(producer.reason);
    } catch (error) {
      primaryFailure = { error };
    }

    try {
      source?.cancel();
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      const retirement = await withTestDeadline(
        lifetime.retire().then(
          () => ({ kind: "fulfilled" as const }),
          (reason: unknown) => ({ kind: "rejected" as const, reason }),
        ),
        `cleanup progressive ${ownedJoin} cycle`,
      );

      if (retirement.kind === "rejected") {
        if (!expectedRetirementFailure || retirement.reason !== expectedRetirementFailure.reason)
          throw retirement.reason;

        expect(retirement.reason).toBe(expectedRetirementFailure.reason);
      } else if (expectedRetirementFailure)
        throw new Error("The progressive cycle failure was absent from physical retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }

    if (primaryFailure && cleanupFailures.length)
      throw new AggregateError(
        [primaryFailure.error, ...cleanupFailures],
        "Progressive encoder cycle and cleanup failed",
        { cause: primaryFailure.error },
      );

    finishTestCleanup(primaryFailure, cleanupFailures, "Progressive encoder cycle test");
  }, 20_000);
}

test("server session construction cancels the controller before a reentrant policy failure", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const constructionFailure = Object.freeze({ message: "progressive policy getter failed" });
  const disposalReason = Object.freeze({ message: "reentrant lifetime close" });
  const noThrow = Symbol("session construction did not throw");
  const events: string[] = [];
  let creationFailure: unknown = noThrow;
  let policyReads = 0;
  let disposalFailure: { readonly reason: unknown } | undefined;
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  try {
    try {
      lifetime.create("progressive-controller-partial-construction", {
        progressive: progressiveTestPolicy,
        get projectPolicy(): never {
          policyReads++;

          try {
            lifetime.dispose(disposalReason);
            retirement ??= lifetime.retire();
          } catch (reason) {
            disposalFailure = { reason };
          }

          throw constructionFailure;
        },
      });
    } catch (reason) {
      creationFailure = reason;
    }

    expect(policyReads).toBe(1);

    expect(creationFailure).toBe(constructionFailure);

    expect(disposalFailure).toBeUndefined();

    retirement ??= lifetime.retire();
    retirementObservation = retirement.then(
      () => {
        events.push("retired");

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        events.push("retired");

        return { kind: "rejected" as const, reason };
      },
    );

    // The next Promise reaction marks caller resumption after construction.
    const afterConstruction = Promise.resolve().then(() => {
      events.push("after-construction-turn");
    });
    const [outcome] = await withTestDeadline(
      Promise.all([retirementObservation, afterConstruction]),
      "partial progressive controller construction retirement",
    );

    if (outcome.kind !== "rejected" || !(outcome.reason instanceof Error))
      throw new Error("Partial progressive session construction must remain unacknowledged");

    expect(outcome.reason.message).toBe("Server runtime construction is unacknowledged");

    expect(Object.hasOwn(outcome.reason, "cause")).toBe(true);

    expect(outcome.reason.cause).toBe(constructionFailure);

    expect(events).toStrictEqual(["after-construction-turn", "retired"]);
  } catch (error) {
    primaryFailure = { error };
  }

  const cleanupFailures: unknown[] = [];

  try {
    retirement ??= lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup partial progressive construction");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(
    primaryFailure,
    cleanupFailures,
    "Partial progressive controller construction test",
  );
}, 20_000);

test("server Owner constructor failure stays terminal without requiring a closed partial Owner", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("partial-owner-construction");

  Object.preventExtensions(session.owner.children);

  let child: Owner | undefined;
  const noThrow = Symbol("Owner construction did not throw");
  let constructionFailure: unknown = noThrow;
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  try {
    try {
      child = new Owner(session.owner.context, session.owner, "root/partial-owner");
    } catch (reason) {
      constructionFailure = reason;
    }

    expect(constructionFailure).toBeInstanceOf(TypeError);

    retirement = lifetime.retire();
    retirementObservation = retirement.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    const outcome = await withTestDeadline(
      retirementObservation,
      "partial Owner construction retirement",
    );

    if (outcome.kind !== "rejected" || !(outcome.reason instanceof Error))
      throw new Error("A failed partial Owner construction must remain unacknowledged");

    expect(outcome.reason.message).toBe("Server Owner construction is unacknowledged");

    expect(Object.hasOwn(outcome.reason, "cause")).toBe(true);

    expect(outcome.reason.cause).toBe(constructionFailure);
  } catch (error) {
    primaryFailure = { error };
  }

  const cleanupFailures: unknown[] = [];

  if (child && child.state !== "destroyed") {
    try {
      cleanupFailures.push(...child.disposeWithErrors(undefined));
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    retirement ??= lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup partial Owner retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Partial Owner construction test");
}, 20_000);

test("server session retirement preserves one undefined cleanup cause after logical child removal", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("undefined-cleanup-cause");
  const child = new Owner(session.owner.context, session.owner, "root/undefined-cleanup");

  child.onCleanup(() => {
    throw undefined;
  });

  child.disposeWithErrors(undefined);

  expect(session.owner.children).not.toContain(child);

  const outcome = await lifetime.retire().then(
    () => ({ kind: "fulfilled" as const }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );

  expect(outcome.kind).toBe("rejected");

  if (outcome.kind === "rejected") expect(outcome.error).toBeUndefined();
});

test("server session retirement orders cleanup failures and ignores primitive returns", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("ordered-cleanup-causes", { onError: () => undefined });
  const root = session.owner;
  const first = new Owner(root.context, root, "root/first-cleanup");
  const second = new Owner(root.context, root, "root/second-cleanup");
  const rootFailure = Object.freeze({ message: "root cleanup failed" });
  const firstFailure = Object.freeze({ message: "first owner cleanup failed" });
  const secondFailure = Object.freeze({ message: "second owner cleanup failed" });
  const repeatedFailure = Object.freeze({ message: "repeated cleanup failed" });
  const attempts: string[] = [];

  root.onCleanup(() => {
    attempts.push("root");

    throw rootFailure;
  });

  first.onCleanup(() => {
    attempts.push("first");

    throw firstFailure;
  });

  first.onCleanup(() => {
    attempts.push("first-repeated");

    throw repeatedFailure;
  });

  second.onCleanup(() => {
    attempts.push("second");

    throw secondFailure;
  });

  second.onCleanup(() => {
    attempts.push("second-repeated");

    throw repeatedFailure;
  });

  second.onCleanup(() => {
    attempts.push("second-void");

    return undefined;
  });

  second.onCleanup(() => {
    attempts.push("second-null");

    return null as unknown as void;
  });

  second.disposeWithErrors(undefined);

  first.disposeWithErrors(undefined);

  expect(root.children).toStrictEqual([]);

  const outcome = await lifetime.retire().then(
    () => ({ kind: "fulfilled" as const }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );

  if (outcome.kind !== "rejected" || !(outcome.error instanceof AggregateError))
    throw new Error("Multiple cleanup causes must remain visible on retirement");

  expect(attempts).toStrictEqual([
    "second-null",
    "second-void",
    "second-repeated",
    "second",
    "first-repeated",
    "first",
    "root",
  ]);

  expect(outcome.error.errors).toHaveLength(5);

  expect(outcome.error.errors[0]).toBe(rootFailure);

  expect(outcome.error.errors[1]).toBe(repeatedFailure);

  expect(outcome.error.errors[2]).toBe(firstFailure);

  expect(outcome.error.errors[3]).toBe(repeatedFailure);

  expect(outcome.error.errors[4]).toBe(secondFailure);
});

test("server retirement preserves callback order when cleanup promises reject in reverse", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const { owner } = lifetime.create("reverse-cleanup-settlement");
  const first = Promise.withResolvers<void>();
  const last = Promise.withResolvers<void>();
  const firstFailure = new Error("first cleanup");
  const lastFailure = new Error("last release");
  const calls: string[] = [];

  owner.onCleanup(() => {
    calls.push("second");

    throw undefined;
  });

  owner.onCleanup(() => {
    calls.push("first");

    return first.promise;
  });

  owner.onRelease(() => {
    calls.push("release");

    return last.promise;
  });

  const logical = owner.dispose();
  const physical = lifetime.retire();
  const outcomes = Promise.allSettled([logical, physical]);

  last.reject(lastFailure);
  first.reject(firstFailure);

  expect(calls).toStrictEqual(["first", "second", "release"]);
  expect(owner.dispose()).toBe(logical);
  expect(lifetime.retire()).toBe(physical);

  for (const outcome of await withTestDeadline(outcomes, "ordered cleanup failures")) {
    if (outcome.status !== "rejected" || !(outcome.reason instanceof AggregateError))
      throw new Error("Both the Owner and the server session must retain all three failures");

    expect(outcome.reason.errors).toHaveLength(3);
    expect(outcome.reason.errors[0]).toBe(firstFailure);
    expect(outcome.reason.errors[1]).toBeUndefined();
    expect(outcome.reason.errors[2]).toBe(lastFailure);
  }
});

for (const placement of ["same", "separate"] as const) {
  test(
    "a detached child retains a returned disposal failure once (" + placement + " session)",
    async () => {
      const lifetime = retain(acquireServerRenderSessionLifetime());
      const root = lifetime.create("cleanup-dependency").owner;
      const child = new Owner(root.context, root, "root/borrower");
      const separate =
        placement === "separate" ? retain(acquireServerRenderSessionLifetime()) : undefined;
      const other = separate
        ? separate.create("independent-session").owner
        : new Owner(root.context, root, "root/sibling");
      const failure = new Error("cleanup dependency");
      let attempts = 0;

      other.onCleanup(() => {
        attempts++;

        throw failure;
      });

      child.onCleanup(() => (separate ? separate.retire() : other.dispose()));
      child.onRelease(() => other.dispose());

      const closed = child.dispose();
      const results = await withTestDeadline(
        Promise.allSettled(separate ? [closed, separate.retire()] : [closed]),
        "child retirement and returned disposal",
      );
      const logical = results[0]!;

      if (logical.status !== "rejected" || !(logical.reason instanceof AggregateError))
        throw new Error("The child must retain the dependency failure");

      expect(logical.reason.errors).toHaveLength(1);
      expect(logical.reason.errors[0]).toBe(failure);
      expect(attempts).toBe(1);
      expect(root.children).not.toContain(child);

      if (separate) {
        const original = results[1];

        if (original?.status !== "rejected") throw new Error("The independent session must reject");

        expect(original.reason).toBe(failure);
      }

      // Close the session only after the child's logical retirement has finished.
      await expect(withTestDeadline(lifetime.retire(), "detached cleanup failure")).rejects.toBe(
        failure,
      );
    },
  );
}

test("server retirement joins genuine Owner cleanup Promises after immediate revocation", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const reported: unknown[] = [];
  const session = lifetime.create("async-owner-cleanup-join", {
    onError: (error) => reported.push(error),
  });
  const child = new Owner(session.owner.context, session.owner, "root/async-cleanup");
  const cleanupFailure = Object.freeze({ message: "detached child cleanup failed" });
  let releaseCleanup!: () => void;
  const cleanupGate = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });

  child.onCleanup(async () => {
    await cleanupGate;

    throw cleanupFailure;
  });
  child.disposeWithErrors(undefined);
  session.owner.disposeSync();

  const retirement = lifetime.retire();
  let finished = false;

  void retirement.then(
    () => {
      finished = true;
    },
    () => {
      finished = true;
    },
  );

  expect(session.owner.signal.aborted).toBe(true);
  expect(session.owner.state).toBe("destroyed");
  expect(session.owner.children).not.toContain(child);

  await Promise.resolve();

  expect(finished).toBe(false);

  releaseCleanup();

  await expect(retirement).rejects.toBe(cleanupFailure);
  expect(finished).toBe(true);
  expect(reported).toHaveLength(1);
  expect(reported[0]).toBeInstanceOf(AggregateError);
  expect((reported[0] as AggregateError).errors).toStrictEqual([cleanupFailure]);
});

test("server retirement marks an unobservable cleanup return as incomplete without reading then", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("unobservable-owner-cleanup", { onError: () => undefined });
  let thenReads = 0;
  // oxlint-disable-next-line unicorn/no-thenable -- verify cleanup leaves then unread.
  const unobservable = Object.defineProperty({}, "then", {
    get() {
      thenReads++;

      throw new Error("The cleanup object's then getter must remain untouched");
    },
  });

  session.owner.onCleanup(() => unobservable as unknown as void);

  const synchronousFailures = session.owner.disposeWithErrors(undefined);

  expect(synchronousFailures).toHaveLength(1);
  expect(synchronousFailures[0]).toMatchObject({
    kind: "cleanup-observation",
    incomplete: true,
  });
  expect(readOwnerCleanupDisposition(session.owner)).toStrictEqual({ state: "incomplete" });
  expect(thenReads).toBe(0);

  const outcome = await lifetime.retire().then(
    () => ({ kind: "fulfilled" as const }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );

  expect(outcome.kind).toBe("rejected");

  if (outcome.kind === "rejected")
    expect(outcome.error).toMatchObject({ kind: "cleanup-observation", incomplete: true });

  expect(thenReads).toBe(0);
});

test("server retirement preserves an observer attachment fault while native cleanup remains active", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("native-cleanup-observer-fault", { onError: () => undefined });
  const observationFailure = new Error("Promise observation could not be installed");
  let releaseCleanup!: () => void;
  let resolveActualCompletion!: () => void;
  let cleanupCompleted = false;
  let remainingCallbacks = 0;
  const cleanupTail = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  const actualCompletion = new Promise<void>((resolve) => {
    resolveActualCompletion = resolve;
  });
  const nativePromiseThen = Promise.prototype.then;
  const nativeApply = Reflect.apply;
  const cleanupObserver = nativeApply(nativePromiseThen, cleanupTail, [
    () => {
      cleanupCompleted = true;
      resolveActualCompletion();
    },
    () => {
      cleanupCompleted = true;
      resolveActualCompletion();
    },
  ]) as Promise<void>;
  const speciesConstructor = {
    get [Symbol.species]() {
      throw observationFailure;
    },
  };

  Object.defineProperty(cleanupTail, "constructor", { value: speciesConstructor });
  session.owner.onCleanup(() => {
    remainingCallbacks++;
  });
  session.owner.onCleanup(() => cleanupTail as unknown as void);

  const synchronousFailures = session.owner.disposeWithErrors(undefined);

  expect(synchronousFailures).toHaveLength(1);
  expect(synchronousFailures[0]).toMatchObject({ kind: "cleanup-observation", incomplete: true });
  expect((synchronousFailures[0] as Error & { cause: unknown }).cause).toBe(observationFailure);
  expect(readOwnerCleanupDisposition(session.owner)).toStrictEqual({ state: "incomplete" });
  expect(remainingCallbacks).toBe(1);
  expect(cleanupCompleted).toBe(false);

  const outcome = await lifetime.retire().then(
    () => ({ kind: "fulfilled" as const }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );

  expect(outcome.kind).toBe("rejected");

  if (outcome.kind === "rejected") {
    const errors: unknown[] = [];
    const collect = (error: unknown): void => {
      if (error instanceof AggregateError) {
        for (const nested of error.errors) collect(nested);
      } else {
        errors.push(error);
      }
    };

    collect(outcome.error);

    const fault = errors.find(
      (error) => error instanceof Error && "kind" in error && error.kind === "cleanup-observation",
    ) as (Error & { readonly cause?: unknown; readonly incomplete?: boolean }) | undefined;

    expect(fault).toBeDefined();
    expect(fault?.cause).toBe(observationFailure);
    expect(fault?.incomplete).toBe(true);
  }

  expect(cleanupCompleted).toBe(false);

  releaseCleanup();
  await actualCompletion;
  await cleanupObserver;

  expect(cleanupCompleted).toBe(true);
});

for (const scenario of ["fulfill", "reject", "close", "registration"] as const) {
  test(
    "server Query shares native preparation delivery with retirement on " + scenario,
    async () => {
      const original = Promise.withResolvers<string>();
      const registrationFailure = new Error("preparation registration failed");
      const rejection = new Error("invalid query input");
      let reads = 0;

      // Promise.resolve and the actual delivery each read the constructor once.
      Object.defineProperty(original.promise, "constructor", {
        configurable: true,
        get() {
          reads++;

          if (reads === 2 && scenario === "registration") throw registrationFailure;
          if (reads > 2) throw new Error("unexpected extra preparation observer");

          return Promise;
        },
      });

      const fixture = createServerPreparationFixture(
        "server-lifetime.native-preparation-" + scenario,
        () => original.promise,
      );

      try {
        const query = fixture.query("input");
        const ready = query.ready.then(
          (value) => ({ kind: "fulfilled" as const, value }),
          (reason: unknown) => ({ kind: "rejected" as const, reason }),
        );
        let retirement: Promise<void> | undefined;
        let retired = false;

        if (scenario === "close") {
          retirement = fixture.lifetime.retire();
          void retirement.then(
            () => {
              retired = true;
            },
            () => {
              retired = true;
            },
          );
        } else if (scenario === "reject") original.reject(rejection);
        else original.resolve("prepared");

        const outcome = await withTestDeadline(ready, "prepared Query readiness");

        if (scenario === "fulfill") {
          expect(outcome).toStrictEqual({ kind: "fulfilled", value: "prepared" });
        } else {
          if (outcome.kind !== "rejected") throw new Error("Expected Query refusal");

          if (scenario === "registration") expect(outcome.reason).toBe(registrationFailure);
          else if (scenario === "reject") expect(outcome.reason).toBe(rejection);
          else {
            expect(fixture.session.owner.signal.aborted).toBe(true);
            expect(outcome.reason).toBe(fixture.session.owner.signal.reason);
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(retired).toBe(false);
            original.resolve("late");
          }
        }

        const closing = withTestDeadline(
          retirement ?? fixture.lifetime.retire(),
          "native Query retirement",
        );

        if (scenario === "registration") {
          const fault = await closing.then(
            () => undefined,
            (reason: unknown) => reason,
          );

          if (!(fault instanceof Error))
            throw new Error("Expected a physical registration failure");

          expect(fault.message).toBe(
            "Server query input preparation observation is unacknowledged",
          );
          expect(fault.cause).toBe(registrationFailure);
        } else await closing;

        expect(reads).toBe(2);
        expect(fixture.fetchCalls()).toBe(scenario === "fulfill" ? 1 : 0);
      } finally {
        Reflect.deleteProperty(original.promise, "constructor");
        original.resolve("cleanup");

        try {
          await withTestDeadline(
            fixture.lifetime.retire().catch(() => undefined),
            "native Query cleanup",
          );
        } finally {
          fixture.disposeSourceGraph();
        }
      }
    },
  );
}

for (const phase of ["classification", "lookup", "call"] as const) {
  test("server Query retains the failed Promise delivery " + phase, async () => {
    const original = Promise.withResolvers<string>();
    const fault = new Error("delivery " + phase);
    let reads = 0;
    const refuse = (): never => {
      throw fault;
    };

    // oxlint-disable-next-line unicorn/no-thenable -- distinguish each authored failure point.
    Object.defineProperty(original.promise, "then", {
      configurable: true,
      get() {
        reads++;

        if (phase === "classification" || (phase === "lookup" && reads === 2)) throw fault;

        return refuse;
      },
    });

    const fixture = createServerPreparationFixture(
      "server-lifetime.failed-delivery-" + phase,
      () => original.promise,
    );

    try {
      const query = fixture.query("input");

      await expect(withTestDeadline(query.ready, "failed Query delivery")).rejects.toBe(fault);
      expect(reads).toBe(phase === "classification" ? 1 : 2);

      let settled = false;
      const closing = fixture.lifetime.retire().then(
        () => {
          settled = true;
        },
        (reason: unknown) => {
          settled = true;
          return reason;
        },
      );

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      original.resolve("late");

      const error = await withTestDeadline(closing, "failed registration retirement");

      if (!(error instanceof Error)) throw new Error("Expected failed physical retirement");

      expect(error.message).toBe("Server query input preparation observation is unacknowledged");
      expect(error.cause).toBe(fault);
      expect(fixture.fetchCalls()).toBe(0);
    } finally {
      Reflect.deleteProperty(original.promise, "then");
      original.resolve("cleanup");

      try {
        await withTestDeadline(
          fixture.lifetime.retire().catch(() => undefined),
          "delivery cleanup",
        );
      } finally {
        fixture.disposeSourceGraph();
      }
    }
  });
}

test("server session retirement waits for same-constructor query delivery after raw settlement", async () => {
  const nativePromiseThen = Promise.prototype.then;
  const nativeApply = Reflect.apply;
  let resolveRaw!: (value: string) => void;
  let rawResolved = false;
  const rawPreparation = new Promise<string>((resolve) => {
    resolveRaw = resolve;
  });
  let thenCalls = 0;
  const pendingDeliveries: (() => void)[] = [];

  // oxlint-disable-next-line unicorn/no-thenable -- deliberately hold Promise delivery.
  Object.defineProperty(rawPreparation, "then", {
    configurable: true,
    value: function (
      this: Promise<string>,
      onfulfilled?: ((value: string) => unknown) | null,
      onrejected?: ((reason: unknown) => unknown) | null,
    ): Promise<unknown> {
      thenCalls++;

      return nativeApply(nativePromiseThen, this, [
        (value: string) => {
          pendingDeliveries.push(() => {
            onfulfilled?.(value);
          });
        },
        (reason: unknown) => {
          pendingDeliveries.push(() => {
            onrejected?.(reason);
          });
        },
      ]) as Promise<unknown>;
    },
  });

  const fixture = createServerPreparationFixture(
    "server-lifetime.same-constructor-preparation",
    () => rawPreparation,
  );
  let rawBarrier: Promise<void> | undefined;
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<void> | undefined;
  let retirementOutcome: RetirementOutcome | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  try {
    const query = fixture.query("held-input");
    const publicReady = query.ready.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    rawBarrier = nativeApply(nativePromiseThen, rawPreparation, [
      () => undefined,
      () => undefined,
    ]) as Promise<void>;

    expect(thenCalls).toBe(1);

    retirement = fixture.lifetime.retire();

    retirementObservation = retirement.then(
      () => {
        retirementOutcome = { kind: "fulfilled" };
      },
      (reason: unknown) => {
        retirementOutcome = { kind: "rejected", reason };
      },
    );

    const publicOutcome = await withTestDeadline(publicReady, "public query readiness");

    expect(fixture.session.owner.signal.aborted).toBe(true);
    expect(publicOutcome.kind).toBe("rejected");

    if (publicOutcome.kind === "rejected")
      expect(publicOutcome.reason).toBe(fixture.session.owner.signal.reason);

    rawResolved = true;
    resolveRaw("prepared-input");

    await withTestDeadline(rawBarrier, "intrinsic raw preparation barrier");

    expect(retirementOutcome).toBeUndefined();
    expect(fixture.fetchCalls()).toBe(0);

    for (const release of pendingDeliveries.splice(0)) release();

    await withTestDeadline(retirementObservation, "exact session retirement");

    if (!retirementOutcome)
      throw new Error("The exact server retirement promise did not settle after query delivery");

    expectRetirementSucceeded(retirementOutcome);
    expect(fixture.fetchCalls()).toBe(0);
  } catch (error) {
    primaryFailure = { error };
  }

  const cleanupFailures: unknown[] = [];

  try {
    retirement ??= fixture.lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => {
          retirementOutcome = { kind: "fulfilled" };
        },
        (reason: unknown) => {
          retirementOutcome = { kind: "rejected", reason };
        },
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (!rawBarrier) {
    try {
      rawBarrier = nativeApply(nativePromiseThen, rawPreparation, [
        () => undefined,
        () => undefined,
      ]) as Promise<void>;
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (!rawResolved) {
    rawResolved = true;
    resolveRaw("released during test cleanup");
  }

  if (rawBarrier) {
    try {
      await withTestDeadline(rawBarrier, "cleanup raw preparation barrier");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  for (const release of pendingDeliveries.splice(0)) {
    try {
      release();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup session retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    fixture.disposeSourceGraph();
  } catch (error) {
    cleanupFailures.push(error);
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Native Promise preparation test");
});

test("server session retirement retains a custom PromiseLike preparation after owner cancellation", async () => {
  const nativePromiseThen = Promise.prototype.then;
  const nativeApply = Reflect.apply;
  let thenCalls = 0;
  let notifyThenInvoked!: () => void;
  const thenInvoked = new Promise<void>((resolve) => {
    notifyThenInvoked = resolve;
  });
  let resolvePreparation!: (value: string) => void;
  let preparationReleased = false;
  const pendingPreparation = new Promise<string>((resolve) => {
    resolvePreparation = resolve;
  });
  const prepared: PromiseLike<string> = {
    // oxlint-disable-next-line unicorn/no-thenable -- exercise the public PromiseLike contract.
    then<TResult1 = string, TResult2 = never>(
      onfulfilled?: ((value: string) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      thenCalls++;

      notifyThenInvoked();

      return nativeApply(nativePromiseThen, pendingPreparation, [
        onfulfilled,
        onrejected,
      ]) as Promise<TResult1 | TResult2>;
    },
  };
  const fixture = createServerPreparationFixture(
    "server-lifetime.promise-like-preparation",
    () => prepared,
  );
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;

  const releasePreparation = (value: string): void => {
    if (preparationReleased) return;

    preparationReleased = true;
    resolvePreparation(value);
  };

  try {
    const query = fixture.query("held-input");
    const publicReady = query.ready.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    await withTestDeadline(thenInvoked, "custom PromiseLike invocation");

    expect(thenCalls).toBe(1);

    retirement = fixture.lifetime.retire();

    retirementObservation = retirement.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    const publicOutcome = await withTestDeadline(publicReady, "public query readiness");

    expect(fixture.session.owner.signal.aborted).toBe(true);
    expect(publicOutcome.kind).toBe("rejected");

    if (publicOutcome.kind === "rejected")
      expect(publicOutcome.reason).toBe(fixture.session.owner.signal.reason);

    releasePreparation("prepared-input");

    const retirementOutcome = await withTestDeadline(
      retirementObservation,
      "exact session retirement",
    );

    expectRetirementSucceeded(retirementOutcome);
    expect(thenCalls).toBe(1);
    expect(fixture.fetchCalls()).toBe(0);
  } catch (error) {
    primaryFailure = { error };
  }

  const cleanupFailures: unknown[] = [];

  try {
    retirement ??= fixture.lifetime.retire();
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirement && !retirementObservation) {
    try {
      retirementObservation = retirement.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    releasePreparation("released during test cleanup");
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (retirementObservation) {
    try {
      await withTestDeadline(retirementObservation, "cleanup session retirement");
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    fixture.disposeSourceGraph();
  } catch (error) {
    cleanupFailures.push(error);
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "PromiseLike preparation test");
});

test("ordinary server component rendering leaves query observations dormant", async () => {
  let starts = 0;
  let stops = 0;
  const query = registerNativeQueryObservation(
    createQuery({
      name: "server-lifetime.dormant-query-observation",
      key: (input: string) => `server-lifetime/${input}`,
      fetch: async (input: string) => input,
    }),
    {
      provider: {},
      representation: {},
      map: (value: string) => ({ kind: "complete", value }) as const,
      start: (_input, _receiver) => {
        starts++;

        return () => {
          stops++;
        };
      },
    },
  );
  const contract = defineContract({
    namespace: "server-lifetime.dormant",
    operations: { query },
  });
  const sourceGraph = createRecordedAeoliaGraph(createGraph, { contract });
  let sourceGraphDisposed = false;
  const disposeSourceGraph = (): void => {
    if (sourceGraphDisposed) return;

    sourceGraphDisposed = true;
    sourceGraph.dispose();
  };

  cleanups.push(disposeSourceGraph);

  const imported = markImportedApi(sourceGraph, contract, (api) => ({ query: api.query }));
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("server-lifetime.dormant-observation", {
    dataBinding: {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    },
  });
  const definition = defineComponent((owner) => {
    const api = bindImported(owner, imported) as typeof imported;

    api.query("query-input");

    return "server-rendered";
  });
  let retirement: Promise<void> | undefined;
  let retirementObservation: Promise<RetirementOutcome> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    session.setApiScope(createRequestApiScope(session.owner.signal));

    expect(renderServerComponent(session, definition, {})).toBe("server-rendered");

    const capture = session.capture();

    expect(capture).toBeInstanceOf(Promise);

    await withTestDeadline(capture, "ordinary server session capture");

    expect(session.owner.state).toBe("building");

    expect(starts).toBe(0);

    expect(stops).toBe(0);

    retirement = lifetime.retire();
    retirementObservation = retirement.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    const retirementOutcome = await withTestDeadline(
      retirementObservation,
      "ordinary server render retirement",
    );

    expectRetirementSucceeded(retirementOutcome);

    expect(starts).toBe(0);

    expect(stops).toBe(0);
  } catch (error) {
    primaryFailure = { error };
  } finally {
    try {
      retirement ??= lifetime.retire();
    } catch (error) {
      cleanupFailures.push(error);
    }

    if (retirement && !retirementObservation) {
      try {
        retirementObservation = retirement.then(
          () => ({ kind: "fulfilled" as const }),
          (reason: unknown) => ({ kind: "rejected" as const, reason }),
        );
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (retirementObservation) {
      try {
        const retirementOutcome = await withTestDeadline(
          retirementObservation,
          "cleanup ordinary server render retirement",
        );

        try {
          expectRetirementSucceeded(retirementOutcome);
        } catch (error) {
          cleanupFailures.push(
            retirementOutcome.kind === "rejected" ? retirementOutcome.reason : error,
          );
        }
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    try {
      disposeSourceGraph();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Ordinary server render observation test");
}, 20_000);

test("server session retirement joins actual required-transfer capture cleanup through component Owners", async () => {
  const scenarios = [
    { kind: "publish" as const, name: "published-notifications" },
    { kind: "discard" as const, name: "pending-discard" },
    {
      kind: "codec-throw" as const,
      name: "codec-error",
      reason: Object.freeze({ message: "required-transfer codec failed" }),
    },
    {
      kind: "codec-throw" as const,
      name: "codec-undefined",
      reason: undefined,
    },
  ] as const;

  function observeRetirementOutcome(
    operation: Promise<void>,
    record: (outcome: RetirementOutcome) => void,
  ): Promise<RetirementOutcome> {
    return operation.then(
      () => {
        const outcome = { kind: "fulfilled" as const };

        record(outcome);

        return outcome;
      },
      (reason: unknown) => {
        const outcome = { kind: "rejected" as const, reason };

        record(outcome);

        return outcome;
      },
    );
  }

  const runScenario = async (scenario: (typeof scenarios)[number]): Promise<void> => {
    const lifetime = retain(acquireServerRenderSessionLifetime());
    const session = lifetime.create("server-lifetime.required-transfer/" + scenario.name);
    const source = signal(17);
    const construction = captureReactiveConstruction(source);
    let actualOwner: Owner | undefined;
    let nativePlan: ReturnType<typeof prepareRequiredTransferCapture> | undefined;
    let originalRetired: Promise<void> | undefined;
    let wrappedPlan: ReturnType<typeof prepareRequiredTransferCapture> | undefined;
    const ownerCleanup = Promise.withResolvers<void>();
    let cleanupCalls = 0;
    let notificationsDeliver: (() => void) | undefined;
    let captureFinished = false;
    let ownerRetirement: Promise<void> | undefined;
    let ownerRetirementObservation: Promise<RetirementOutcome> | undefined;
    let ownerRetirementOutcome: RetirementOutcome | undefined;
    let planRetirementObservation: Promise<RetirementOutcome> | undefined;
    let planRetirementOutcome: RetirementOutcome | undefined;
    let sessionRetirement: Promise<void> | undefined;
    let sessionRetirementObservation: Promise<RetirementOutcome> | undefined;
    let sessionRetirementOutcome: RetirementOutcome | undefined;
    let codecCalls = 0;
    const noThrow = Symbol("server render returned");
    let preparationFailure: unknown = noThrow;
    let primaryFailure: { readonly error: unknown } | undefined;
    const cleanupFailures: unknown[] = [];

    const codec: RequiredTransferCodec = Object.freeze({
      encodeValue(value: unknown) {
        codecCalls++;

        if (scenario.kind === "codec-throw") {
          if (!actualOwner)
            throw new Error("The actual component Owner must exist before codec preparation");

          ownerRetirement = actualOwner.dispose();
          throw scenario.reason;
        }

        if (typeof value !== "number" || !Number.isFinite(value))
          throw new TypeError("The test codec accepts only finite primitive numbers");

        return value;
      },
      encodeFailure(cause: unknown) {
        if (cause instanceof Error) return cause.message;
        if (typeof cause === "string") return cause;

        throw new TypeError("The test codec accepts only primitive failure values");
      },
      decodeValue(value: unknown) {
        if (typeof value !== "number" || !Number.isFinite(value))
          throw new TypeError("The test codec accepts only finite primitive numbers");

        return value;
      },
      decodeFailure(value: unknown) {
        if (typeof value !== "string")
          throw new TypeError("The test codec accepts only encoded failure strings");

        return new Error(value);
      },
    });

    const definition = defineComponent((owner) => {
      actualOwner = owner;

      return "captured";
    });

    try {
      expect(renderServerComponent(session, definition, {})).toBe("captured");
      const componentOwner = actualOwner;

      if (!componentOwner) throw new Error("The component did not receive its actual Owner");

      try {
        wrappedPlan = runCheckedSourcePlanPreparation(componentOwner, () => {
          const plan = prepareRequiredTransferCapture({
            graphs: [],
            roots: [{ source, construction }],
            codec,
          });

          nativePlan = plan;
          originalRetired = plan.retired;

          return plan;
        });
      } catch (reason) {
        preparationFailure = reason;
      }

      expect(codecCalls).toBeGreaterThan(0);

      if (scenario.kind === "codec-throw") {
        expect(preparationFailure).toBe(scenario.reason);
        expect(componentOwner.state).toBe("destroyed");
        expect(ownerRetirement).toBeDefined();
        expect(nativePlan).toBeUndefined();
        expect(wrappedPlan).toBeUndefined();

        ownerRetirementObservation = observeRetirementOutcome(ownerRetirement!, (outcome) => {
          ownerRetirementOutcome = outcome;
        });
        sessionRetirement = lifetime.retire();
        sessionRetirementObservation = observeRetirementOutcome(sessionRetirement, (outcome) => {
          sessionRetirementOutcome = outcome;
        });

        const [ownerOutcome, sessionOutcome] = await Promise.all([
          withTestDeadline(
            ownerRetirementObservation,
            "reentrant Owner retirement after codec throw",
          ),
          withTestDeadline(sessionRetirementObservation, "session retirement after codec throw"),
        ]);

        expectRetirementSucceeded(ownerOutcome);
        expectRetirementSucceeded(sessionOutcome);
      } else {
        expect(preparationFailure).toBe(noThrow);

        if (!nativePlan || !wrappedPlan || !originalRetired)
          throw new Error("The native preparation did not return its actual plan");

        expect(wrappedPlan).toBe(nativePlan);
        expect(wrappedPlan.retired).toBe(originalRetired);

        planRetirementObservation = observeRetirementOutcome(originalRetired, (outcome) => {
          planRetirementOutcome = outcome;
        });

        // Capture owns address reads until seal or discard, but has no pending retirement work.
        await Promise.resolve();
        expect(planRetirementOutcome).toStrictEqual({ kind: "fulfilled" });

        if (scenario.kind === "publish") {
          if (componentOwner.signal.aborted)
            throw new Error("The component Owner must remain live through publication");

          const commit = nativePlan.seal();

          if (!commit) throw new Error("The actual required capture could not be sealed");

          commit.publish();
          notificationsDeliver = commit.notifications.deliver;
        }

        componentOwner.onCleanup(() => {
          cleanupCalls++;

          return ownerCleanup.promise;
        });
        ownerRetirement = componentOwner.dispose();
        ownerRetirementObservation = observeRetirementOutcome(ownerRetirement, (outcome) => {
          ownerRetirementOutcome = outcome;
        });
        sessionRetirement = lifetime.retire();
        sessionRetirementObservation = observeRetirementOutcome(sessionRetirement, (outcome) => {
          sessionRetirementOutcome = outcome;
        });

        expect(nativePlan.retired).not.toBe(ownerRetirement);
        expect(nativePlan.retired).not.toBe(sessionRetirement);
        expect(session.owner.signal.aborted).toBe(true);
        expect(session.owner.state).toBe("destroyed");
        expect(componentOwner.state).toBe("destroyed");

        await withTestDeadline(
          new Promise<void>((resolve) => setTimeout(resolve, 0)),
          "Owner retirement event-loop turn",
        );

        expect(cleanupCalls).toBe(1);
        expect(ownerRetirementOutcome).toBeUndefined();
        expect(sessionRetirementOutcome).toBeUndefined();

        if (scenario.kind === "publish") notificationsDeliver!();
        else nativePlan.discard();

        captureFinished = true;
        ownerCleanup.resolve();

        const [planOutcome, ownerOutcome, sessionOutcome] = await Promise.all([
          withTestDeadline(
            planRetirementObservation,
            "native capture plan registration retirement",
          ),
          withTestDeadline(
            ownerRetirementObservation,
            "component Owner retirement after plan cleanup",
          ),
          withTestDeadline(
            sessionRetirementObservation,
            "server session retirement after plan cleanup",
          ),
        ]);

        expectRetirementSucceeded(planOutcome);
        expectRetirementSucceeded(ownerOutcome);
        expectRetirementSucceeded(sessionOutcome);
      }
    } catch (error) {
      primaryFailure = { error };
    }

    ownerCleanup.resolve();

    if (nativePlan && !captureFinished) {
      try {
        if (notificationsDeliver) notificationsDeliver();
        else nativePlan.discard();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    try {
      sessionRetirement ??= lifetime.retire();
    } catch (error) {
      cleanupFailures.push(error);
    }

    if (ownerRetirement && !ownerRetirementObservation) {
      try {
        ownerRetirementObservation = observeRetirementOutcome(ownerRetirement, (outcome) => {
          ownerRetirementOutcome = outcome;
        });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (originalRetired && !planRetirementObservation) {
      try {
        planRetirementObservation = observeRetirementOutcome(originalRetired, (outcome) => {
          planRetirementOutcome = outcome;
        });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (sessionRetirement && !sessionRetirementObservation) {
      try {
        sessionRetirementObservation = observeRetirementOutcome(sessionRetirement, (outcome) => {
          sessionRetirementOutcome = outcome;
        });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const [observation, description] of [
      [ownerRetirementObservation, "cleanup component Owner retirement"],
      [planRetirementObservation, "cleanup native plan retirement"],
      [sessionRetirementObservation, "cleanup server session retirement"],
    ] as const) {
      if (!observation) continue;

      try {
        const outcome = await withTestDeadline(observation, description);

        if (outcome.kind === "rejected") cleanupFailures.push(outcome.reason);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    finishTestCleanup(
      primaryFailure,
      cleanupFailures,
      "Required transfer lifecycle " + scenario.name,
    );
  };

  for (const scenario of scenarios) await runScenario(scenario);
}, 20_000);

test("server session retirement joins a required-transfer adoption through its Owner", async () => {
  const lifetime = retain(acquireServerRenderSessionLifetime());
  const session = lifetime.create("server-lifetime.required-transfer/adoption");
  const contract = defineContract({
    namespace: "server-lifetime.required-transfer",
    operations: { count: createStore({ name: "count", initial: 17, snapshot: true }) },
  });
  const sender = createGraph({ contract });
  const receiver = createGraph({ contract });
  const codec: RequiredTransferCodec = {
    encodeValue(value) {
      if (value !== 17) throw new Error("Unexpected transfer value");

      return value;
    },
    decodeValue(value) {
      if (value !== 17) throw new Error("Unexpected encoded transfer value");

      return value;
    },
    encodeFailure(reason) {
      throw new Error("Unexpected source failure", { cause: reason });
    },
    decodeFailure(reason) {
      throw new Error("Unexpected encoded failure", { cause: reason });
    },
  };
  let actualOwner: Owner | undefined;
  const definition = defineComponent((owner) => {
    actualOwner = owner;

    return "adopting";
  });
  const retirements: Promise<void>[] = [];
  let discardClaim: (() => void) | undefined;
  let nativePlan: ReturnType<typeof prepareRequiredTransferAdoption> | undefined;
  let originalRetired: Promise<void> | undefined;
  let sessionRetirement: Promise<void> | undefined;
  let primaryFailure: { readonly error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    expect(renderServerComponent(session, definition, {})).toBe("adopting");
    const componentOwner = actualOwner;

    if (!componentOwner) throw new Error("The component did not receive its actual Owner");

    const store = sender.api.count();
    const source = computed(() => store.value.get());

    expect(source.get()).toBe(17);
    const capture = prepareRequiredTransferCapture({
      graphs: [sender],
      roots: [{ source, construction: captureReactiveConstruction(source) }],
      codec,
    });
    const commit = capture.seal();

    if (!commit) {
      capture.discard();
      throw new Error("The actual required capture could not be sealed");
    }

    commit.publish();
    commit.notifications.deliver();
    await withTestDeadline(capture.retired, "sender capture retirement");

    expect(capture.image.stores).toHaveLength(1);
    const [row] = capture.image.stores;
    const root = capture.sources.find((entry) => entry.readable === source);

    if (!row || !root) throw new Error("The capture must include the declared Store and its root");

    const claim = preparePassiveTransferClaim(receiver, receiver.api.count);

    discardClaim = () => claim.discard();
    retirements.push(claim.retired);

    const target = computed(() => claim.store.value.get());
    const wrappedPlan = runCheckedSourcePlanPreparation(componentOwner, () => {
      nativePlan = prepareRequiredTransferAdoption(capture.image, {
        graphs: [receiver],
        sources: [{ slot: row.slot, claim }],
        reactive: [{ slot: root.slot, target, construction: captureReactiveConstruction(target) }],
        mappedStateWrites: [],
        codec,
      });
      originalRetired = nativePlan.retired;
      retirements.push(originalRetired);

      return nativePlan;
    });

    if (nativePlan === undefined || originalRetired === undefined)
      throw new Error("Adoption did not record the native plan and its retirement promise");

    expect(wrappedPlan).toBe(nativePlan);
    expect(wrappedPlan.retired).toBe(originalRetired);
    expect(wrappedPlan.retired).not.toBe(claim.retired);

    const ownerRetirement = componentOwner.dispose();

    sessionRetirement = lifetime.retire();

    retirements.push(ownerRetirement, sessionRetirement);

    expect(wrappedPlan.retired).not.toBe(ownerRetirement);
    expect(wrappedPlan.retired).not.toBe(sessionRetirement);
    expect(componentOwner.signal.aborted).toBe(true);
    expect(componentOwner.state).toBe("destroyed");
    expect(session.owner.signal.aborted).toBe(true);
    expect(session.owner.state).toBe("destroyed");

    // Only the prepared native claim can hold this Owner and session open.
    const turn = new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 0));
    const first = await withTestDeadline(Promise.race([...retirements, turn]), "adoption turn");

    expect(first).toBe("pending");
  } catch (error) {
    primaryFailure = { error };
  } finally {
    if (nativePlan) {
      try {
        nativePlan.discard();
        discardClaim = undefined;
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    try {
      discardClaim?.();
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      if (sessionRetirement === undefined) retirements.push(lifetime.retire());
    } catch (error) {
      cleanupFailures.push(error);
    }

    for (const close of [
      () => Promise.allSettled(retirements),
      () => Promise.allSettled([receiver.retire(), sender.retire()]),
    ]) {
      try {
        const results = await withTestDeadline(close(), "required adoption retirement");

        for (const result of results) {
          if (result.status === "rejected") cleanupFailures.push(result.reason);
        }
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, "Required transfer adoption");
}, 20_000);

for (const property of ["then", "constructor"] as const) {
  test(`request retirement retains an unobservable input validation ${property} fault`, async () => {
    let finish!: (value: { value: string }) => void;
    const original = new Promise<{ value: string }>((resolve) => {
      finish = resolve;
    });
    const cause = new Error(`input validation ${property} access failed`);

    Object.defineProperty(original, property, {
      configurable: true,
      get: () => {
        throw cause;
      },
    });
    const policy = createNativeOperationPolicy((input) => ({
      input,
      schemas: {
        input: {
          "~standard": { version: 1, vendor: "test", validate: () => original },
        },
      },
      replace: (value) => value,
    }));
    const fixture = createServerPreparationFixture(
      `server-lifetime.validation-${property}`,
      policy.prepare,
    );

    try {
      const query = fixture.query("input");

      await expect(query.ready).rejects.toBe(cause);
      const failure = await fixture.lifetime.retire().then(
        () => undefined,
        (error: unknown) => error,
      );
      const leaves = (error: unknown): unknown[] =>
        error instanceof AggregateError ? error.errors.flatMap(leaves) : [error];
      const failures = leaves(failure);

      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(Error);
      const fault = failures[0] as Error & { incomplete: boolean; original: unknown };

      expect(fault.incomplete).toBe(true);
      expect(fault.original).toBe(original);
      expect(fault.cause).toBe(cause);
      expect(fixture.fetchCalls()).toBe(0);
    } finally {
      Reflect.deleteProperty(original, property);
      finish({ value: "released" });
      await fixture.lifetime.retire().catch(() => undefined);
      fixture.disposeSourceGraph();
    }
  });
}
