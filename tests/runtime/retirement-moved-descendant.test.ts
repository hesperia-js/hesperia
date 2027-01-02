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

for (const rejectRight of [false, true]) {
  const outcome = rejectRight ? "rejection" : "fulfillment";

  test("an absorbed branch keeps the ancestor joined through descendant " + outcome, async () => {
    const window = new Window();
    const failure = new Error("detached right cleanup");
    const branchGate = Promise.withResolvers<void>();
    const rightGate = Promise.withResolvers<void>();
    const reports: unknown[] = [];
    let left!: Owner;
    let branch!: Owner;
    let right!: Owner;
    let rightDisposal: Promise<void> | undefined;
    let branchDisposal: Promise<void> | undefined;
    let detachedBeforeBranch = false;

    const App = defineComponent((parent) => {
      left = new Owner(parent.context, parent, "left");

      const slot = new Owner(parent.context, left, "slot");

      branch = new Owner(parent.context, parent, "branch");
      right = new Owner(parent.context, branch, "right");
      left.onCleanup(() => {
        rightDisposal = right.dispose();
        detachedBeforeBranch = branch.parent === slot && !branch.children.includes(right);
        branchDisposal = branch.dispose();
      });
      branch.onCleanup(() => branchGate.promise);
      right.onCleanup(() => {
        branch.suspend();
        branch.reparent(slot);

        return rightGate.promise;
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
      left.disposeSync();

      const leftDisposal = left.dispose();
      const outcomes = Promise.allSettled([leftDisposal, branchDisposal, rightDisposal]);

      expect(detachedBeforeBranch).toBe(true);
      expect(branchDisposal === leftDisposal).toBe(true);
      expect(rightDisposal === leftDisposal).toBe(false);
      expect(await Promise.race([leftDisposal, Promise.resolve("pending")])).toBe("pending");

      if (rejectRight) {
        branchGate.resolve();
        await branchGate.promise;

        expect(await Promise.race([leftDisposal, Promise.resolve("pending")])).toBe("pending");
        expect(reports).toHaveLength(0);

        rightGate.reject(failure);
      } else {
        rightGate.resolve();
        await rightDisposal;

        expect(await Promise.race([leftDisposal, Promise.resolve("pending")])).toBe("pending");

        branchGate.resolve();
      }

      const results = await outcomes;

      if (rejectRight) {
        for (const result of results) expectCleanupRejection(result, [failure]);

        expect(reports).toHaveLength(1);
        expect((reports[0] as AggregateError).errors).toHaveLength(1);
        expect((reports[0] as AggregateError).errors[0]).toBe(failure);
      } else {
        expect(results.map((result) => result.status)).toStrictEqual([
          "fulfilled",
          "fulfilled",
          "fulfilled",
        ]);
        expect(reports).toHaveLength(0);
      }
    } finally {
      branchGate.resolve();
      rightGate.resolve();
      await Promise.allSettled([app.dispose(), branchDisposal, rightDisposal]);
      window.close();
    }
  });
}

test("a later registered covering retirement avoids observing the earlier descendant", async () => {
  const window = new Window();
  const failure = new Error("right cleanup");
  const unexpectedRead = new Error("redundant right observation");
  const rightGate = Promise.withResolvers<void>();
  const leftGate = Promise.withResolvers<void>();
  let left!: Owner;
  let middle!: Owner;
  let right!: Owner;
  let rightDisposal: Promise<void> | undefined;
  let middleDisposal: Promise<void> | undefined;
  let getterReads = 0;

  const App = defineComponent((parent) => {
    left = new Owner(parent.context, parent, "left");

    const leftSlot = new Owner(parent.context, left, "left slot");
    const middleBranch = new Owner(parent.context, parent, "middle branch");

    middle = new Owner(parent.context, middleBranch, "middle");

    const middleSlot = new Owner(parent.context, middle, "middle slot");
    const rightBranch = new Owner(parent.context, parent, "right branch");

    right = new Owner(parent.context, rightBranch, "right");
    right.onCleanup(() => {
      rightBranch.suspend();
      rightBranch.reparent(middleSlot);

      return rightGate.promise;
    });
    left.onCleanup(() => {
      middleBranch.suspend();
      middleBranch.reparent(leftSlot);

      return leftGate.promise;
    });

    return null;
  });

  const app = mount(window.document.body as unknown as Element, App, {});

  try {
    await app.settled();
    rightDisposal = right.dispose();
    middleDisposal = middle.dispose();

    const leftDisposal = left.dispose();

    expect(new Set([rightDisposal, middleDisposal, leftDisposal]).size).toBe(3);

    Object.defineProperty(rightDisposal, "constructor", {
      configurable: true,

      get() {
        getterReads++;
        throw unexpectedRead;
      },
    });

    let appDisposal: Promise<void>;

    try {
      appDisposal = app.dispose();
    } finally {
      Reflect.deleteProperty(rightDisposal, "constructor");
    }

    const outcomes = Promise.allSettled([rightDisposal, middleDisposal, leftDisposal, appDisposal]);

    leftGate.resolve();
    await leftDisposal;

    expect(await Promise.race([appDisposal, Promise.resolve("pending")])).toBe("pending");

    rightGate.reject(failure);

    const [rightResult, middleResult, leftResult, appResult] = await outcomes;

    expect(getterReads).toBe(0);
    expectCleanupRejection(rightResult, [failure]);
    expectCleanupRejection(middleResult, [failure]);
    expect(leftResult.status).toBe("fulfilled");
    expectCleanupRejection(appResult, [failure]);
  } finally {
    rightGate.resolve();
    leftGate.resolve();
    await Promise.allSettled([app.dispose(), rightDisposal, middleDisposal]);
    window.close();
  }
});

for (const useGetter of [false, true]) {
  const mutation = useGetter ? "a throwing getter" : "an emptied errors array";

  test("an earlier catch cannot replace retained retirement causes with " + mutation, async () => {
    const window = new Window();
    const failure = new Error("original child cleanup");
    const getterFailure = new Error("public errors getter");
    const gate = Promise.withResolvers<void>();
    let child!: Owner;
    let getterReads = 0;
    let childDisposal: Promise<void> | undefined;

    const App = defineComponent((owner) => {
      child = new Owner(owner.context, owner, "child");
      child.onCleanup(() => gate.promise);

      return null;
    });

    const app = mount(window.document.body as unknown as Element, App, {});

    try {
      await app.settled();
      childDisposal = child.dispose();

      const changed = childDisposal.catch((reason: unknown) => {
        if (!(reason instanceof AggregateError)) throw new Error("Expected child aggregate");

        expect(reason.errors[0]).toBe(failure);

        if (useGetter) {
          Object.defineProperty(reason, "errors", {
            configurable: true,

            get() {
              getterReads++;
              throw getterFailure;
            },
          });
        } else {
          reason.errors.length = 0;
        }

        return reason;
      });
      const appDisposal = app.dispose();
      const settled = appDisposal.then(
        () => ({ status: "fulfilled" as const }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
      const afterParentObserver = childDisposal.catch(() => undefined);

      gate.reject(failure);
      const originalAggregate = await changed;

      await afterParentObserver;

      const result = await Promise.race([settled, Promise.resolve({ status: "pending" as const })]);

      expect(getterReads).toBe(0);

      if (result.status !== "rejected") throw new Error("Expected parent to retain child failure");

      expect(result.reason === originalAggregate).toBe(false);
      expectCleanupRejection(result, [failure]);
    } finally {
      gate.resolve();
      await childDisposal?.catch(() => undefined);
      window.close();
    }
  });
}

for (const outcome of ["fulfillment", "first observation failure", "rejection"] as const) {
  test("reentrant retirement during dependency attachment preserves " + outcome, async () => {
    const window = new Window();
    const rightGate = Promise.withResolvers<void>();
    const observationFailure = new Error("first observation failed");
    const redundantObservation = new Error("redundant observation");
    const cleanupFailure = new Error("right cleanup");
    const failFirst = outcome === "first observation failure";
    const rejectRight = outcome === "rejection";
    let middle!: Owner;
    let right!: Owner;
    let middleDisposal: Promise<void> | undefined;
    let rightDisposal: Promise<void> | undefined;
    let reentered: Promise<void> | undefined;
    let getterReads = 0;
    let reentering = false;
    let observedDuringReentry = false;

    const App = defineComponent((parent) => {
      middle = new Owner(parent.context, parent, "middle");
      right = new Owner(parent.context, middle, "right");
      right.onCleanup(() => rightGate.promise);

      return null;
    });

    const app = mount(window.document.body as unknown as Element, App, {});

    try {
      await app.settled();

      const rightResult = right.dispose();

      rightDisposal = rightResult;

      expect(right.parent).toBe(middle);
      expect(middle.children.includes(right)).toBe(false);

      Object.defineProperty(rightResult, "constructor", {
        configurable: true,
        get() {
          getterReads++;

          if (getterReads === 1) {
            reentering = true;

            try {
              reentered = app.dispose();
            } finally {
              reentering = false;
            }

            if (failFirst) throw observationFailure;
          } else {
            observedDuringReentry ||= reentering;

            if (!failFirst) throw redundantObservation;
          }

          return Promise;
        },
      });

      let middleResult: Promise<void>;

      try {
        middleResult = middle.dispose();
        middleDisposal = middleResult;
      } finally {
        Reflect.deleteProperty(rightResult, "constructor");
      }

      const appResult = reentered;

      if (!appResult) throw new Error("Expected ancestor disposal during dependency attachment");

      const outcomes = Promise.allSettled([rightResult, middleResult, appResult]);

      expect(new Set([rightResult, middleResult, appResult]).size).toBe(3);
      expect(app.dispose() === appResult).toBe(true);

      if (failFirst) await Promise.allSettled([middleResult]);

      expect(await Promise.race([appResult, Promise.resolve("pending")])).toBe("pending");

      if (rejectRight) rightGate.reject(cleanupFailure);
      else rightGate.resolve();

      const [rightOutcome, middleOutcome, appOutcome] = await outcomes;

      expect(getterReads).toBe(failFirst ? 2 : 1);
      expect(observedDuringReentry).toBe(false);

      if (rejectRight) {
        for (const result of [rightOutcome, middleOutcome, appOutcome])
          expectCleanupRejection(result, [cleanupFailure]);
      } else if (failFirst) {
        expect(rightOutcome.status).toBe("fulfilled");

        if (middleOutcome.status !== "rejected" || appOutcome.status !== "rejected")
          throw new Error("Expected the first observation failure to reach the ancestor");

        expect(middleOutcome.reason).toBeInstanceOf(AggregateError);
        expect(appOutcome.reason).toBeInstanceOf(AggregateError);

        const middleErrors = (middleOutcome.reason as AggregateError).errors;
        const appErrors = (appOutcome.reason as AggregateError).errors;

        expect(middleErrors).toHaveLength(1);
        expect(middleErrors[0]).toMatchObject({
          kind: "cleanup-observation",
          incomplete: true,
          cause: observationFailure,
        });
        expect(appErrors).toHaveLength(1);
        expect(appErrors[0]).toBe(middleErrors[0]);
      } else {
        expect([rightOutcome.status, middleOutcome.status, appOutcome.status]).toStrictEqual([
          "fulfilled",
          "fulfilled",
          "fulfilled",
        ]);
      }
    } finally {
      rightGate.resolve();
      await Promise.allSettled([app.dispose(), middleDisposal, rightDisposal]);
      window.close();
    }
  });
}
