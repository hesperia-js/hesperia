import { expect, test } from "bun:test";
import {
  NativeHttpWorkLedger,
  type NativeHttpRequestUseV1,
} from "../../packages/hesperia/src/runtime/native-http-work.ts";

function admitDelivery() {
  const completed: NativeHttpRequestUseV1[] = [];
  const unsupported = (): never => {
    throw new Error("This delivery has no server session, platform handoff or execution producer");
  };
  const ledger = new NativeHttpWorkLedger(
    (use) => {
      completed.push(use);
    },
    unsupported,
    unsupported,
    unsupported,
  );
  const entry = {};
  const request = new Request("https://example.test/delivery");
  const use = ledger.acquire(entry, request);

  ledger.beginClose();
  expect(ledger.claim(entry, request)).toBe(use);

  const state = { retired: false };
  const retirement = use.retired.then(
    () => {
      state.retired = true;
      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      state.retired = true;
      return { kind: "rejected" as const, reason };
    },
  );

  return { ledger, use, completed, state, retirement };
}

test("native delivery waits for its receipt after response body consumption", async () => {
  const { ledger, use, completed, state, retirement } = admitDelivery();
  const response = new Response("native body");
  const body = use.enrollResponseBody(response);
  const original = Promise.resolve(response);

  use.observeResponse(original);
  expect(await original).toBe(response);
  expect(body).not.toBeNull();
  expect(body).toBe(response.body);
  expect(use.enrollResponseBody(response)).toBe(body);

  const receipt = Promise.withResolvers<void>();
  const consumed = response.text();
  const delivery = consumed.then(() => receipt.promise);

  use.observeDelivery(response, delivery);

  try {
    expect(await consumed).toBe("native body");
    expect(response.bodyUsed).toBe(true);
    expect(ledger.hasPending).toBe(true);
    expect(state.retired).toBe(false);
    expect(completed).toHaveLength(0);
  } finally {
    receipt.resolve();
    await Promise.allSettled([delivery, retirement]);
  }

  await delivery;
  await use.retired;
  expect(ledger.hasPending).toBe(false);
  expect(ledger.retainedFailures).toHaveLength(0);
  expect(completed).toHaveLength(1);
  expect(completed[0]).toBe(use);
});

test("failed delivery waits for body cancellation and retains both original causes", async () => {
  const { ledger, use, completed, state, retirement } = admitDelivery();
  const release = Promise.withResolvers<void>();
  const cancellations: unknown[] = [];
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(42));
      },
      cancel(reason: unknown) {
        cancellations.push(reason);
        return release.promise;
      },
    }),
  );
  const body = use.enrollResponseBody(response);

  if (!body) throw new Error("Missing native delivery body");

  const original = Promise.resolve(response);

  use.observeResponse(original);
  const delivered = await original;
  const delivery = Promise.withResolvers<void>();

  use.observeDelivery(delivered, delivery.promise);
  const deliveryFailure = new Error("transport disconnected");
  const cleanupFailure = new Error("body cancellation failed");

  try {
    const reader = body.getReader();

    try {
      expect(await reader.read()).toStrictEqual({ done: false, value: Uint8Array.of(42) });
    } finally {
      reader.releaseLock();
    }

    const cancellation = use.cancelResponseBody(delivered, deliveryFailure);

    expect(use.cancelResponseBody(delivered)).toBe(cancellation);
    delivery.reject(deliveryFailure);
    await expect(delivery.promise).rejects.toBe(deliveryFailure);
    expect(cancellations).toHaveLength(1);
    expect(cancellations[0]).toBe(deliveryFailure);
    expect(ledger.hasPending).toBe(true);
    expect(state.retired).toBe(false);
    expect(completed).toHaveLength(0);

    release.reject(cleanupFailure);
    await expect(cancellation).rejects.toBe(cleanupFailure);

    const outcome = await retirement;

    if (outcome.kind !== "rejected") throw new Error("Expected retirement to reject");
    const failure = outcome.reason;

    if (!(failure instanceof AggregateError)) throw new Error("Missing retirement failures");

    expect(failure.errors).toHaveLength(2);
    expect(failure.errors[0]).toBe(deliveryFailure);
    expect(failure.errors[1]).toBe(cleanupFailure);
    expect(ledger.retainedFailures).toHaveLength(2);
    expect(ledger.retainedFailures[0]).toBe(deliveryFailure);
    expect(ledger.retainedFailures[1]).toBe(cleanupFailure);
    expect(ledger.hasPending).toBe(false);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toBe(use);
  } finally {
    delivery.resolve();
    release.resolve();
    await retirement;
  }
});

function admitPlatformDelivery(method: string) {
  const completed: NativeHttpRequestUseV1[] = [];
  const unsupported = (): never => {
    throw new Error("This handoff has no server session or execution producer");
  };
  const ledger = new NativeHttpWorkLedger(
    (use) => completed.push(use),
    unsupported,
    unsupported,
    unsupported,
  );
  const entry = {};
  const request = new Request("https://example.test/platform-delivery", { method });
  const use = ledger.acquire(entry, request, "platform-handoff");
  const scope = Promise.withResolvers<void>();

  ledger.bindRequestScopeRetirement(entry, request, use, scope.promise);
  ledger.beginClose();
  const claimed = ledger.claim(entry, request);

  const state = { retired: false };
  const retirement = use.retired.then(
    () => {
      state.retired = true;
      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      state.retired = true;
      return { kind: "rejected" as const, reason };
    },
  );

  return { ledger, use, claimed, completed, state, retirement, scope };
}

function boundedDelivery<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Native handoff did not settle")), 2_000);
  });

  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

async function withDeliveryCleanup(
  body: () => Promise<void>,
  cleanup: (failure: { readonly error: unknown } | undefined) => Promise<void>,
): Promise<void> {
  let failure: { readonly error: unknown } | undefined;

  try {
    await body();
  } catch (error) {
    failure = { error };
  }

  try {
    await cleanup(failure);
  } catch (error) {
    if (!failure) throw error;

    try {
      console.error("Native handoff cleanup failed after the primary failure", error);
    } catch {
      // Preserve the original assertion if reporting fails.
    }
  }

  if (failure) throw failure.error;
}

test("platform handoff preserves metadata and joins the original stream through EOF", async () => {
  const { ledger, use, claimed, completed, state, retirement, scope } =
    admitPlatformDelivery("GET");
  const events: string[] = [];
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          events.push("pull");

          if (events.length === 1) controller.enqueue(Uint8Array.of(17, 23));
          else controller.close();
        },
        cancel() {
          events.push("cancel");
        },
      },
      { highWaterMark: 0 },
    ),
    { status: 201, statusText: "Created", headers: { "x-delivery": "original" } },
  );
  const original = Promise.resolve(response);

  let handedOff = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  await withDeliveryCleanup(
    async () => {
      use.enrollResponseBody(response);
      use.observeResponse(original);

      const delivered = await original;
      const projected = use.recordPlatformResponseHandoff(delivered);

      handedOff = true;
      reader = projected.body?.getReader();
      if (!reader) throw new Error("Missing handed-off body");

      expect(claimed).toBe(use);
      expect(use.requestScopeRetired).toBe(scope.promise);
      expect(delivered).toBe(response);
      expect(projected).not.toBe(response);
      expect(projected.status).toBe(201);
      expect(projected.statusText).toBe("Created");
      expect(projected.headers.get("x-delivery")).toBe("original");
      expect(events).toHaveLength(0);
      expect(ledger.hasPending).toBe(true);
      expect(state.retired).toBe(false);
      expect(completed).toHaveLength(0);
      expect(() => use.recordPlatformResponseHandoff(response)).toThrow(TypeError);

      expect(await boundedDelivery(reader.read())).toStrictEqual({
        done: false,
        value: Uint8Array.of(17, 23),
      });
      expect(events).toEqual(["pull"]);
      expect(ledger.hasPending).toBe(true);
      expect(state.retired).toBe(false);
      expect(await boundedDelivery(reader.read())).toStrictEqual({ done: true, value: undefined });
      expect(await boundedDelivery(retirement)).toEqual({ kind: "fulfilled" });
      expect(events).toEqual(["pull", "pull"]);
      expect(ledger.hasPending).toBe(false);
      expect(ledger.retainedFailures).toHaveLength(0);
      expect(completed).toHaveLength(1);
      expect(completed[0]).toBe(use);
    },
    async (failure) => {
      scope.resolve();

      try {
        if (reader) {
          try {
            await boundedDelivery(reader.cancel());
          } finally {
            reader.releaseLock();
          }
        } else if (handedOff) {
          await boundedDelivery(use.cancelResponseBody(response));
        } else {
          use.failDispatch(failure?.error);
        }
      } finally {
        await boundedDelivery(retirement);
      }
    },
  );
});

test("HEAD handoff joins original body cancellation and retains its failure", async () => {
  const { ledger, use, claimed, completed, state, retirement, scope } =
    admitPlatformDelivery("HEAD");
  const release = Promise.withResolvers<void>();
  const failure = new Error("original HEAD body cleanup failed");
  const cancellations: unknown[] = [];
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        cancel(reason: unknown) {
          cancellations.push(reason);
          return release.promise.then(() => {
            throw failure;
          });
        },
      },
      { highWaterMark: 0 },
    ),
    { status: 202, headers: { "x-delivery": "head" } },
  );
  const original = Promise.resolve(response);

  let handedOff = false;

  await withDeliveryCleanup(
    async () => {
      use.enrollResponseBody(response);
      use.observeResponse(original);

      const delivered = await original;
      const projected = use.recordPlatformResponseHandoff(delivered);

      handedOff = true;
      expect(claimed).toBe(use);
      expect(use.requestScopeRetired).toBe(scope.promise);
      expect(delivered).toBe(response);
      expect(projected.status).toBe(202);
      expect(projected.headers.get("x-delivery")).toBe("head");
      expect(projected.body).toBeNull();
      expect(cancellations).toEqual([undefined]);
      expect(ledger.hasPending).toBe(true);
      expect(state.retired).toBe(false);
      expect(completed).toHaveLength(0);

      release.resolve();
      const outcome = await boundedDelivery(retirement);

      if (outcome.kind !== "rejected") throw new Error("Expected failed body retirement");
      expect(outcome.reason).toBe(failure);
      expect(ledger.retainedFailures).toHaveLength(1);
      expect(ledger.retainedFailures[0]).toBe(failure);
      expect(ledger.hasPending).toBe(false);
      expect(completed).toHaveLength(1);
      expect(completed[0]).toBe(use);
      expect(await original).toBe(response);
    },
    async (primary) => {
      release.resolve();
      scope.resolve();

      try {
        if (!handedOff) use.failDispatch(primary?.error);
      } finally {
        await boundedDelivery(retirement);
      }
    },
  );
});

test("platform handoff refuses a different response and joins cancellation of the original body", async () => {
  const { ledger, use, claimed, completed, state, retirement, scope } =
    admitPlatformDelivery("GET");
  const releaseCancellation = Promise.withResolvers<void>();
  const cancellations: unknown[] = [];
  const originalBody = new ReadableStream<Uint8Array>(
    {
      cancel(reason: unknown) {
        cancellations.push(reason);

        return releaseCancellation.promise;
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(originalBody);
  let replacementCancelled = false;
  const replacement = new Response(
    new ReadableStream<Uint8Array>(
      {
        cancel() {
          replacementCancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
  );
  const original = Promise.resolve(response);

  await withDeliveryCleanup(
    async () => {
      expect(claimed).toBe(use);
      expect(use.requestScopeRetired).toBe(scope.promise);
      expect(use.enrollResponseBody(response)).toBe(originalBody);
      use.observeResponse(original);
      expect(await original).toBe(response);

      let refusal: unknown;

      try {
        use.recordPlatformResponseHandoff(replacement);
      } catch (error) {
        refusal = error;
      }

      if (!(refusal instanceof TypeError))
        throw new Error("Expected platform handoff to reject the replacement", { cause: refusal });

      expect(refusal.message).toBe("Platform handoff requires the exact original Host response");
      expect(cancellations).toHaveLength(1);
      expect(cancellations[0]).toBe(refusal);
      expect(replacementCancelled).toBe(false);
      expect(replacement.bodyUsed).toBe(false);
      expect(replacement.body?.locked).toBe(false);
      expect(ledger.hasPending).toBe(true);
      expect(state.retired).toBe(false);
      expect(completed).toHaveLength(0);

      releaseCancellation.resolve();

      const outcome = await boundedDelivery(retirement);

      if (outcome.kind !== "rejected") throw new Error("Expected failed handoff retirement");

      expect(outcome.reason).toBe(refusal);
      expect(ledger.retainedFailures).toHaveLength(1);
      expect(ledger.retainedFailures[0]).toBe(refusal);
      expect(ledger.hasPending).toBe(false);
      expect(completed).toHaveLength(1);
      expect(completed[0]).toBe(use);
      expect(cancellations).toHaveLength(1);
      expect(replacementCancelled).toBe(false);
    },
    async (primary) => {
      releaseCancellation.resolve();
      scope.resolve();

      const failures: unknown[] = [];

      try {
        if (primary && ledger.hasPending) use.failDispatch(primary.error);
      } catch (reason) {
        failures.push(reason);
      }

      await boundedDelivery(retirement).catch((reason: unknown) => {
        failures.push(reason);
      });

      const results = await Promise.allSettled([
        boundedDelivery(scope.promise),
        ...[response, replacement].map(async ({ body, bodyUsed }) => {
          if (body && !body.locked && !bodyUsed) await boundedDelivery(body.cancel());
        }),
      ]);

      for (const result of results) {
        if (result.status === "rejected") failures.push(result.reason);
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Platform handoff cleanup failed", {
          cause: failures[0],
        });
    },
  );
});
