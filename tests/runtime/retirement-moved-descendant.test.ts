import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { defineComponent, mount } from "../../packages/hesperia/src/runtime/dom.ts";
import { Owner } from "../../packages/hesperia/src/runtime/owner.ts";

const cases = [
  ["leaves the branch in place", false, false, false],
  ["moves the branch and returns the retirement", true, true, false],
  ["moves the branch without returning the retirement", true, false, false],
  ["moves the branch alongside an independent retirement with the same error", true, true, true],
  [
    "repairs the missing join alongside an independent retirement with the same error",
    true,
    false,
    true,
  ],
] as const;

for (const [name, move, returnRight, duplicateReason] of cases) {
  test("ancestor joins pending descendant retirement when it " + name, async () => {
    const window = new Window();
    const failure = new Error("right cleanup");
    const reports: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let parent!: Owner;
    let left!: Owner;
    let slot!: Owner;
    let branch!: Owner;
    let right!: Owner;
    let peer: Owner | undefined;
    let rightDisposal: Promise<void> | undefined;
    let parentDisposal: Promise<void> | undefined;
    let rightCalls = 0;
    let leftCalls = 0;
    let peerCalls = 0;
    let movedBeforeParent = false;

    const App = defineComponent((owner) => {
      parent = owner;
      left = new Owner(owner.context, owner, "left");
      slot = new Owner(owner.context, left, "slot");
      branch = new Owner(owner.context, owner, "branch");
      right = new Owner(owner.context, branch, "right");

      if (duplicateReason) {
        peer = new Owner(owner.context, owner, "peer");
        peer.onCleanup(() => {
          peerCalls++;

          return gate.then(() => {
            throw failure;
          });
        });
      }

      left.onCleanup(() => {
        leftCalls++;
        rightDisposal = right.dispose();

        if (returnRight) return rightDisposal;
      });

      right.onCleanup(() => {
        rightCalls++;

        if (move) {
          branch.suspend();
          branch.reparent(slot);
          movedBeforeParent =
            branch.parent === slot && slot.state === "mounted" && right.signal.aborted;
        }

        parent.disposeSync();
        parentDisposal = parent.dispose();

        return gate.then(() => {
          throw failure;
        });
      });

      return null;
    });

    const app = mount(
      window.document.body as unknown as Element,
      App,
      {},
      {
        onError: (error) => reports.push(error),
      },
    );

    try {
      await app.settled();

      expect([parent.state, left.state, slot.state, branch.state, right.state]).toStrictEqual([
        "mounted",
        "mounted",
        "mounted",
        "mounted",
        "mounted",
      ]);
      const peerDisposal = peer?.dispose();
      const leftDisposal = left.dispose();
      const appDisposal = app.dispose();
      const outcomes = Promise.allSettled([leftDisposal, rightDisposal, appDisposal, peerDisposal]);

      const reportsBeforeRelease = reports.length;

      release();
      const [leftResult, rightResult, appResult, peerResult] = await outcomes;

      expect(reportsBeforeRelease).toBe(0);
      expect(leftCalls).toBe(1);
      expect(rightCalls).toBe(1);
      expect(peerCalls).toBe(duplicateReason ? 1 : 0);

      if (duplicateReason) {
        expect(rightDisposal).toBeDefined();
        expect(peerDisposal).toBeDefined();
        expect(peerDisposal === rightDisposal).toBe(false);
        expectCleanupRejection(peerResult, [failure]);
      }

      expect(movedBeforeParent).toBe(move);
      expect(branch.parent).toBe(move ? slot : parent);
      expect(branch.children.includes(right)).toBe(false);
      expect(parentDisposal).toBe(appDisposal);

      if (returnRight) {
        expectCleanupRejection(leftResult, [failure]);
      } else {
        expect(leftResult.status).toBe("fulfilled");
      }

      const expected = duplicateReason ? [failure, failure] : [failure];

      expectCleanupRejection(rightResult, [failure]);
      // A single check keeps the original join and public report visible in the same baseline failure.
      const result =
        appResult.status === "rejected"
          ? "rejected:" + failureShape(appResult.reason, failure)
          : "fulfilled";
      const reported = reports.map((reason) => failureShape(reason, failure));
      const reasons = expected.map(() => "right").join(",");

      expect(JSON.stringify({ result, reported })).toBe(
        JSON.stringify({ result: "rejected:" + reasons, reported: [reasons] }),
      );
    } finally {
      release();
      await Promise.allSettled([app.dispose(), rightDisposal, parentDisposal, peer?.dispose()]);
      window.close();
    }
  });
}

function expectCleanupRejection(
  result: PromiseSettledResult<void | undefined>,
  expected: readonly Error[],
) {
  if (result.status !== "rejected") throw new Error("Expected retirement to reject");

  expect(result.reason).toBeInstanceOf(AggregateError);
  const reasons = (result.reason as AggregateError).errors;

  expect(reasons).toHaveLength(expected.length);

  for (const [index, reason] of reasons.entries()) expect(reason).toBe(expected[index]);
}

function failureShape(error: unknown, expected: Error): string {
  if (!(error instanceof AggregateError)) return "non-aggregate";

  return error.errors
    .map((reason: unknown) => (reason === expected ? "right" : "foreign"))
    .join(",");
}

test("a transitive retirement join needs no second Promise observation", async () => {
  const window = new Window();
  const failure = new Error("right cleanup");
  const pending = Promise.withResolvers<void>();
  let left!: Owner;
  let middleBranch!: Owner;
  let middle!: Owner;
  let right!: Owner;
  let middleDisposal: Promise<void> | undefined;
  let rightDisposal: Promise<void> | undefined;
  let redundantObservations = 0;

  const App = defineComponent((owner) => {
    left = new Owner(owner.context, owner, "left");

    const leftSlot = new Owner(owner.context, left, "left slot");

    middleBranch = new Owner(owner.context, owner, "middle branch");
    middle = new Owner(owner.context, middleBranch, "middle");

    const middleSlot = new Owner(owner.context, middle, "middle slot");
    const rightBranch = new Owner(owner.context, owner, "right branch");

    right = new Owner(owner.context, rightBranch, "right");
    left.onCleanup(() => {
      middleDisposal = middle.dispose();

      middleBranch.suspend();
      middleBranch.reparent(leftSlot);

      return middleDisposal;
    });
    middle.onCleanup(() => {
      rightDisposal = right.dispose();

      return rightDisposal;
    });
    right.onCleanup(() => {
      rightBranch.suspend();
      rightBranch.reparent(middleSlot);

      return pending.promise;
    });

    return null;
  });
  const app = mount(window.document.body as unknown as Element, App, {});

  try {
    await app.settled();

    const leftDisposal = left.dispose();

    if (!rightDisposal || !middleDisposal) throw new Error("Expected separate retirements");

    expect(new Set([leftDisposal, middleDisposal, rightDisposal]).size).toBe(3);

    Object.defineProperty(rightDisposal, "constructor", {
      configurable: true,

      get() {
        redundantObservations++;

        return Promise;
      },
    });

    let appDisposal: Promise<void>;

    try {
      appDisposal = app.dispose();
    } finally {
      Reflect.deleteProperty(rightDisposal, "constructor");
    }

    const outcomes = Promise.allSettled([leftDisposal, middleDisposal, rightDisposal, appDisposal]);

    pending.reject(failure);

    for (const result of await outcomes) expectCleanupRejection(result, [failure]);

    expect(redundantObservations).toBe(0);
  } finally {
    pending.resolve();
    await Promise.allSettled([app.dispose(), middleDisposal, rightDisposal]);
    window.close();
  }
});

const supplementalCases = [
  ["joins after reentry and preserves cleanup order", false, false],
  ["preserves a throwing supplemental observation fault", true, false],
  ["reports a supplemental failure once through a synchronous intermediate", false, true],
] as const;

for (const [title, throws, syncLeft] of supplementalCases) {
  test("a moved descendant " + title, async () => {
    const window = new Window();
    const failure = new Error("right cleanup");
    const firstFailure = new Error("parent cleanup");
    const getterFailure = new Error("observation failed");
    const pending = Promise.withResolvers<void>();
    const reports: unknown[] = [];
    let left!: Owner;
    let rightDisposal: Promise<void> | undefined;
    let reentered: Promise<void> | undefined;
    let stateDuringObservation: string | undefined;
    let getterCalls = 0;

    const App = defineComponent((parent) => {
      left = new Owner(parent.context, parent, "left");

      const slot = new Owner(parent.context, left, "slot");
      const branch = new Owner(parent.context, parent, "branch");
      const right = new Owner(parent.context, branch, "right");

      left.onCleanup(() => {
        rightDisposal = right.dispose();

        if (syncLeft) return rightDisposal;
      });

      if (!throws && !syncLeft) {
        parent.onCleanup(() =>
          pending.promise.catch((reason: unknown) => {
            expect(reason).toBe(failure);

            throw firstFailure;
          }),
        );
      }

      right.onCleanup(() => {
        branch.suspend();
        branch.reparent(slot);

        const disposal = right.dispose();

        Object.defineProperty(disposal, "constructor", {
          configurable: true,

          get() {
            Reflect.deleteProperty(disposal, "constructor");
            getterCalls++;
            stateDuringObservation = parent.state;
            reentered = parent.dispose();

            if (throws) throw getterFailure;

            return Promise;
          },
        });

        parent.disposeSync();

        return pending.promise;
      });

      return null;
    });
    const app = mount(
      window.document.body as unknown as Element,
      App,
      {},
      {
        onError: (error) => reports.push(error),
      },
    );

    try {
      await app.settled();

      if (syncLeft) left.disposeSync();

      const leftDisposal = left.dispose();
      const appDisposal = app.dispose();
      const outcomes = Promise.allSettled([leftDisposal, rightDisposal, appDisposal]);
      const reportsBeforeRelease = reports.length;

      pending.reject(failure);

      const [leftResult, rightResult, appResult] = await outcomes;

      expect(getterCalls).toBe(1);
      expect(stateDuringObservation).toBe("destroyed");
      expect(reentered === appDisposal).toBe(true);
      expectCleanupRejection(rightResult, [failure]);
      expect(reportsBeforeRelease).toBe(throws ? 1 : 0);
      expect(reports).toHaveLength(1);

      if (throws) {
        expect(leftResult.status).toBe("fulfilled");

        if (appResult.status !== "rejected") throw new Error("Expected observation failure");

        const causes = (appResult.reason as AggregateError).errors;

        expect(causes).toHaveLength(1);
        expect(causes[0]).toMatchObject({
          kind: "cleanup-observation",
          incomplete: true,
          cause: getterFailure,
        });
        expect((reports[0] as AggregateError).errors[0] === causes[0]).toBe(true);
      } else {
        const expected = syncLeft ? [failure] : [firstFailure, failure];

        if (syncLeft) expectCleanupRejection(leftResult, [failure]);
        else expect(leftResult.status).toBe("fulfilled");

        expectCleanupRejection(appResult, expected);
        expect(reports[0]).toBeInstanceOf(AggregateError);
        expect((reports[0] as AggregateError).errors).toStrictEqual(expected);
      }
    } finally {
      pending.resolve();
      await Promise.allSettled([app.dispose(), rightDisposal, reentered]);
      window.close();
    }
  });
}
