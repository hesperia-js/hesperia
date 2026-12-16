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
