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

const siblingRegistrationCases = [
  ["in creation order", false, false, false],
  ["in reverse creation order", true, false, false],
  ["with a rejected sibling cleanup", false, true, false],
  ["after the first attachment fails", false, false, true],
] as const;

for (const [name, reverse, rejectSecond, failFirst] of siblingRegistrationCases) {
  test("reentrant ancestor joins registered siblings " + name, async () => {
    const window = new Window();
    const firstGate = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    const observationFailure = new Error("first sibling observation failed");
    const duplicateObservation = new Error("sibling was observed again");
    const cleanupFailure = new Error("second sibling cleanup");
    let middle!: Owner;
    let first!: Owner;
    let second!: Owner;
    let firstDisposal: Promise<void> | undefined;
    let secondDisposal: Promise<void> | undefined;
    let middleDisposal: Promise<void> | undefined;
    let reentered: Promise<void> | undefined;
    let firstReads = 0;
    let secondReads = 0;

    const App = defineComponent((parent) => {
      middle = new Owner(parent.context, parent, "middle");

      const left = new Owner(parent.context, middle, "left");
      const right = new Owner(parent.context, middle, "right");

      [first, second] = reverse ? [right, left] : [left, right];

      first.onCleanup(() => firstGate.promise);
      second.onCleanup(() => secondGate.promise);

      return null;
    });

    const app = mount(window.document.body as unknown as Element, App, {});

    try {
      await app.settled();

      const firstResult = first.dispose();
      const secondResult = second.dispose();

      firstDisposal = firstResult;
      secondDisposal = secondResult;

      expect(middle.children.includes(first)).toBe(false);
      expect(middle.children.includes(second)).toBe(false);

      Object.defineProperty(firstResult, "constructor", {
        configurable: true,
        get() {
          firstReads++;

          if (firstReads === 1) {
            reentered = app.dispose();

            if (failFirst) throw observationFailure;
          } else if (!failFirst || firstReads !== 2) {
            throw duplicateObservation;
          }

          return Promise;
        },
      });
      Object.defineProperty(secondResult, "constructor", {
        configurable: true,
        get() {
          secondReads++;

          if (secondReads !== 1) throw duplicateObservation;

          return Promise;
        },
      });

      let middleResult: Promise<void>;

      try {
        middleResult = middle.dispose();
        middleDisposal = middleResult;
      } finally {
        Reflect.deleteProperty(firstResult, "constructor");
        Reflect.deleteProperty(secondResult, "constructor");
      }

      const appResult = reentered;

      if (!appResult) throw new Error("Expected reentrant ancestor disposal");

      const outcomes = Promise.allSettled([firstResult, secondResult, middleResult, appResult]);

      expect(firstReads).toBe(failFirst ? 2 : 1);
      expect(secondReads).toBe(1);

      firstGate.resolve();
      await firstResult;

      expect(await Promise.race([middleResult, Promise.resolve("pending")])).toBe("pending");
      expect(await Promise.race([appResult, Promise.resolve("pending")])).toBe("pending");

      if (rejectSecond) secondGate.reject(cleanupFailure);
      else secondGate.resolve();

      const [firstOutcome, secondOutcome, middleOutcome, appOutcome] = await outcomes;

      expect(firstOutcome.status).toBe("fulfilled");

      if (rejectSecond) {
        for (const result of [secondOutcome, middleOutcome, appOutcome])
          expectCleanupRejection(result, [cleanupFailure]);
      } else if (failFirst) {
        expect(secondOutcome.status).toBe("fulfilled");

        const fault = cleanupObservationCause(middleOutcome, observationFailure);

        expectCleanupRejection(appOutcome, [fault]);
      } else {
        expect([secondOutcome.status, middleOutcome.status, appOutcome.status]).toStrictEqual([
          "fulfilled",
          "fulfilled",
          "fulfilled",
        ]);
      }
    } finally {
      firstGate.resolve();
      secondGate.resolve();
      await Promise.allSettled([app.dispose(), firstDisposal, secondDisposal, middleDisposal]);
      window.close();
    }
  });
}

function cleanupObservationCause(
  result: PromiseSettledResult<void | undefined>,
  cause: Error,
  otherFailures: readonly Error[] = [],
): Error {
  if (result.status !== "rejected") throw new Error("Expected a cleanup observation fault");

  expect(result.reason).toBeInstanceOf(AggregateError);

  const errors = (result.reason as AggregateError).errors;
  const fault: Error = errors[0];

  expect(fault).toMatchObject({ kind: "cleanup-observation", incomplete: true, cause });
  expectCleanupRejection(result, [fault, ...otherFailures]);

  return fault;
}

const syncObservationCases = [
  ["without ancestor reentry", false, true, false],
  ["with a successful ancestor retry", true, true, false],
  ["with a failed ancestor retry", true, true, true],
  ["with an observed child rejection", true, false, false],
] as const;

for (const [name, reenter, failFirst, failRetry] of syncObservationCases) {
  test("synchronous cleanup observation reports the owning failure " + name, async () => {
    const window = new Window();
    const gate = Promise.withResolvers<void>();
    const observeFailure = new Error("middle observation failed");
    const retryFailure = new Error("ancestor retry failed");
    const unexpectedRead = new Error("unnecessary observation");
    const rightFailure = new Error("right cleanup");
    const earlierCleanupFailure = new Error("earlier callback");
    const laterCleanupFailure = new Error("later callback");
    const reports: unknown[] = [];
    const callbackFailures = failFirst ? [earlierCleanupFailure, laterCleanupFailure] : [];
    let middle!: Owner;
    let right!: Owner;
    let rightDisposal: Promise<void> | undefined;
    let middleDisposal: Promise<void> | undefined;
    let reads = 0;

    const App = defineComponent((parent) => {
      middle = new Owner(parent.context, parent, "middle");
      right = new Owner(parent.context, middle, "right");

      right.onCleanup(() => gate.promise);

      if (failFirst) {
        middle.onCleanup(() => {
          throw laterCleanupFailure;
        });
      }

      middle.onCleanup(() => rightDisposal);

      if (failFirst) {
        middle.onCleanup(() => {
          throw earlierCleanupFailure;
        });
      }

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

      right.disposeSync();

      const rightResult = right.dispose();

      rightDisposal = rightResult;

      Object.defineProperty(rightResult, "constructor", {
        configurable: true,
        get() {
          reads++;

          if (reads === 1) {
            if (reenter) app.disposeSync();

            if (failFirst) throw observeFailure;
          } else if (reads === 2 && reenter && failFirst) {
            if (failRetry) throw retryFailure;
          } else {
            throw unexpectedRead;
          }

          return Promise;
        },
      });

      try {
        middle.disposeSync();
      } finally {
        Reflect.deleteProperty(rightResult, "constructor");
      }

      const middleResult = middle.dispose();
      const appResult = reenter ? app.dispose() : undefined;

      middleDisposal = middleResult;

      const outcomes = Promise.allSettled([rightResult, middleResult, appResult]);

      expect(reads).toBe(reenter && failFirst ? 2 : 1);

      let localFault: Error | undefined;

      if (failFirst) {
        expect(reports).toHaveLength(1);
        expect(reports[0]).toBeInstanceOf(AggregateError);

        const synchronous = (reports[0] as AggregateError).errors;

        expect(synchronous).toHaveLength(3);

        const [middleOutcome] = await Promise.allSettled([middleResult]);

        localFault = cleanupObservationCause(middleOutcome, observeFailure, callbackFailures);

        expect(synchronous[0]).toBe(localFault);
        expect(synchronous[1]).toBe(earlierCleanupFailure);
        expect(synchronous[2]).toBe(laterCleanupFailure);
      } else {
        expect(reports).toHaveLength(0);
      }

      if (appResult && !failRetry)
        expect(await Promise.race([appResult, Promise.resolve("pending")])).toBe("pending");

      if (failRetry) {
        expect(await Promise.race([rightResult, Promise.resolve("pending")])).toBe("pending");

        const [appOutcome] = await Promise.allSettled([appResult]);

        if (appOutcome.status !== "rejected") throw new Error("Expected the failed ancestor retry");

        expect(appOutcome.reason).toBeInstanceOf(AggregateError);

        const errors = (appOutcome.reason as AggregateError).errors;

        expect(errors).toHaveLength(4);
        expect(errors[0]).toBe(localFault);
        expect(errors[1]).toBe(earlierCleanupFailure);
        expect(errors[2]).toBe(laterCleanupFailure);
        expect(errors[3]).toMatchObject({
          kind: "cleanup-observation",
          incomplete: true,
          cause: retryFailure,
        });
        expect(reports).toHaveLength(2);
        expectCleanupRejection({ status: "rejected", reason: reports[1] }, [errors[3]]);
      }

      if (failFirst) gate.resolve();
      else gate.reject(rightFailure);

      const [rightOutcome, middleOutcome, appOutcome] = await outcomes;

      if (failFirst) {
        expect(rightOutcome.status).toBe("fulfilled");
        expect(reports).toHaveLength(failRetry ? 2 : 1);

        if (appResult && !failRetry && localFault)
          expectCleanupRejection(appOutcome, [localFault, ...callbackFailures]);
      } else {
        for (const result of [rightOutcome, middleOutcome, appOutcome])
          expectCleanupRejection(result, [rightFailure]);

        expect(reports).toHaveLength(1);
        expectCleanupRejection({ status: "rejected", reason: reports[0] }, [rightFailure]);
      }
    } finally {
      gate.resolve();
      await Promise.allSettled([app.dispose(), middleDisposal, rightDisposal]);
      window.close();
    }
  });
}

interface DeferredSiblingCase {
  name: string;
  mixed?: boolean;
  failFirst?: boolean;
  nested?: boolean;
  reverse?: boolean;
  settleSecondFirst?: boolean;
  rejectBoth?: boolean;
  rejectSecondOnly?: boolean;
  outsideBranch?: boolean;
  reentry?: "cleanup" | "explicit";
}

const deferredSiblingCases: readonly DeferredSiblingCase[] = [
  { name: "deferred siblings" },
  { name: "a failed deferred attachment", failFirst: true },
  { name: "registered and deferred siblings", mixed: true },
  { name: "a second reentrant ancestor", nested: true },
  { name: "deferred before registered siblings", mixed: true, reverse: true },
  {
    name: "rejected registered before deferred siblings",
    mixed: true,
    rejectBoth: true,
  },
  {
    name: "rejected deferred before registered siblings",
    mixed: true,
    reverse: true,
    settleSecondFirst: true,
    rejectBoth: true,
  },
  {
    name: "registered before deferred siblings with nested reentry",
    mixed: true,
    nested: true,
    settleSecondFirst: true,
  },
  {
    name: "deferred before registered siblings with nested reentry",
    mixed: true,
    reverse: true,
    nested: true,
    outsideBranch: true,
  },
  {
    name: "registered before deferred siblings after an attachment fault",
    mixed: true,
    failFirst: true,
    settleSecondFirst: true,
  },
  {
    name: "deferred before registered siblings after an attachment fault",
    mixed: true,
    reverse: true,
    failFirst: true,
  },
  {
    name: "deferred before registered siblings after a nested attachment fault",
    mixed: true,
    reverse: true,
    nested: true,
    failFirst: true,
    settleSecondFirst: true,
  },
  {
    name: "registered before deferred siblings with a fault and two cleanup failures",
    mixed: true,
    failFirst: true,
    rejectBoth: true,
  },
  {
    name: "deferred before registered siblings with a fault and two cleanup failures",
    mixed: true,
    reverse: true,
    nested: true,
    failFirst: true,
    settleSecondFirst: true,
    rejectBoth: true,
  },
  {
    name: "deferred before registered siblings during ordinary cleanup",
    mixed: true,
    reverse: true,
    reentry: "cleanup",
  },
  {
    name: "registered before deferred siblings during ordinary cleanup",
    mixed: true,
    reentry: "cleanup",
  },
  {
    name: "rejected siblings during ordinary cleanup reentry",
    mixed: true,
    reverse: true,
    reentry: "cleanup",
    rejectBoth: true,
  },
  {
    name: "deferred before registered siblings with an explicit join during attachment",
    mixed: true,
    reverse: true,
    reentry: "explicit",
  },
  {
    name: "registered before deferred siblings with an explicit join during attachment",
    mixed: true,
    reentry: "explicit",
  },
  {
    name: "an explicit join after a failed covering attachment",
    mixed: true,
    reverse: true,
    reentry: "explicit",
    failFirst: true,
    rejectSecondOnly: true,
  },
];

for (const {
  name,
  mixed,
  failFirst,
  nested,
  reverse,
  settleSecondFirst,
  rejectBoth,
  rejectSecondOnly,
  outsideBranch,
  reentry,
} of deferredSiblingCases) {
  test("reentrant Owner scanning completes " + name, async () => {
    const window = new Window();
    const firstGate = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    const innerGate = Promise.withResolvers<void>();
    const observationFailure = new Error("first deferred observation failed");
    const duplicateObservation = new Error("redundant attachment during Owner scan");
    const cleanupFailure = failFirst
      ? observationFailure
      : new Error("independent sibling cleanup failure");
    const outsideGate = outsideBranch ? Promise.withResolvers<void>() : undefined;
    let outside: Owner | undefined;
    let outsideDisposal: Promise<void> | undefined;
    let ancestor!: Owner;
    let middle!: Owner;
    let inner!: Owner;
    let innerSlot!: Owner;
    let middleSlot!: Owner;
    let first!: Owner;
    let second!: Owner;
    let firstDisposal: Promise<void> | undefined;
    let secondDisposal: Promise<void> | undefined;
    let innerDisposal: Promise<void> | undefined;
    let middleDisposal: Promise<void> | undefined;
    let reentered: Promise<void> | undefined;
    let outerDisposal: Promise<void> | undefined;
    let firstReads = 0;
    let secondReads = 0;
    let middleReads = 0;

    const App = defineComponent((parent) => {
      ancestor = new Owner(parent.context, parent, "ancestor");
      middle = new Owner(parent.context, ancestor, "middle");
      middleSlot = new Owner(parent.context, middle, "middle slot");
      inner = new Owner(parent.context, middle, "inner");
      innerSlot = new Owner(parent.context, inner, "inner slot");

      if (reentry === "cleanup") {
        middle.onCleanup(() => {
          reentered = app.dispose();
        });
      }

      if (reentry === "explicit") parent.onCleanup(() => firstDisposal);

      if (outsideGate) {
        outside = new Owner(parent.context, parent, "outside the retiring branch");
        outside.onCleanup(() => outsideGate.promise);
      }

      const firstBranch = new Owner(parent.context, ancestor, "first branch");
      const secondBranch = new Owner(parent.context, ancestor, "second branch");

      first = new Owner(parent.context, firstBranch, "first");
      second = new Owner(parent.context, secondBranch, "second");

      first.onCleanup(() => {
        firstBranch.suspend();
        firstBranch.reparent(mixed ? middleSlot : innerSlot);

        return firstGate.promise;
      });
      second.onCleanup(() => {
        secondBranch.suspend();
        secondBranch.reparent(innerSlot);

        return secondGate.promise;
      });
      inner.onCleanup(() => innerGate.promise);
      inner.onCleanup(() => {
        if (reverse) {
          secondDisposal = second.dispose();
          firstDisposal = first.dispose();
        } else {
          firstDisposal = first.dispose();
          secondDisposal = second.dispose();
        }
      });

      return null;
    });

    const app = mount(window.document.body as unknown as Element, App, {});

    try {
      await app.settled();

      outsideDisposal = outside?.dispose();

      const innerResult = inner.dispose();

      innerDisposal = innerResult;

      const firstResult = firstDisposal;
      const secondResult = secondDisposal;

      if (!firstResult || !secondResult) throw new Error("Expected both moved retirements");

      expect(first.parent?.parent === (mixed ? middleSlot : innerSlot)).toBe(true);
      expect(second.parent?.parent === innerSlot).toBe(true);
      expect(first.parent?.children.includes(first)).toBe(false);
      expect(second.parent?.children.includes(second)).toBe(false);

      if (reentry !== "cleanup") {
        Object.defineProperty(firstResult, "constructor", {
          configurable: true,
          get() {
            firstReads++;

            if (firstReads === 1) {
              if (nested) {
                const middleResult = middle.dispose();

                Object.defineProperty(middleResult, "constructor", {
                  configurable: true,
                  get() {
                    middleReads++;

                    if (middleReads !== 1) throw duplicateObservation;

                    outerDisposal = app.dispose();

                    return Promise;
                  },
                });

                try {
                  reentered = ancestor.dispose();
                } finally {
                  Reflect.deleteProperty(middleResult, "constructor");
                }
              } else {
                if (reentry === "explicit") Reflect.deleteProperty(firstResult, "constructor");

                reentered = app.dispose();
              }

              if (failFirst) throw observationFailure;
            } else if (!failFirst || firstReads !== 2) {
              throw duplicateObservation;
            }

            return Promise;
          },
        });
      }

      Object.defineProperty(secondResult, "constructor", {
        configurable: true,
        get() {
          secondReads++;

          if (secondReads !== 1) throw duplicateObservation;

          return Promise;
        },
      });

      let middleResult: Promise<void>;

      try {
        middleResult = middle.dispose();
        middleDisposal = middleResult;
      } finally {
        Reflect.deleteProperty(firstResult, "constructor");
        Reflect.deleteProperty(secondResult, "constructor");
      }

      const ancestorResult = reentered;
      const outerResult = outerDisposal;

      if (!ancestorResult || (nested && !outerResult))
        throw new Error("Expected reentry during the dependency scan");

      const retirementResults = [middleResult, ancestorResult];

      if (outerResult) retirementResults.push(outerResult);

      const descendants = Promise.allSettled([innerResult, firstResult, secondResult]);
      const branchRetirements = Promise.allSettled([middleResult, ancestorResult]);
      const outerRetirement = Promise.allSettled(outerResult ? [outerResult] : []);

      const expectedFirstReads = reentry === "cleanup" ? 0 : failFirst && !reentry ? 2 : 1;

      expect(firstReads).toBe(expectedFirstReads);
      expect(secondReads).toBe(1);
      expect(middleReads).toBe(nested ? 1 : 0);

      innerGate.resolve();

      const [earlyGate, lateGate] = settleSecondFirst
        ? [secondGate, firstGate]
        : [firstGate, secondGate];
      const earlyResult = settleSecondFirst ? secondResult : firstResult;

      if (rejectBoth || (rejectSecondOnly && settleSecondFirst)) earlyGate.reject(cleanupFailure);
      else earlyGate.resolve();

      await Promise.allSettled([innerResult, earlyResult]);

      for (const result of retirementResults) {
        if (result === middleResult && failFirst && settleSecondFirst) continue;

        expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
      }

      if (rejectBoth || (rejectSecondOnly && !settleSecondFirst)) lateGate.reject(cleanupFailure);
      else lateGate.resolve();

      const [innerOutcome, firstOutcome, secondOutcome] = await descendants;

      expect(innerOutcome.status).toBe("fulfilled");

      if (rejectBoth) expectCleanupRejection(firstOutcome, [cleanupFailure]);
      else expect(firstOutcome.status).toBe("fulfilled");

      if (rejectBoth || rejectSecondOnly) expectCleanupRejection(secondOutcome, [cleanupFailure]);
      else expect(secondOutcome.status).toBe("fulfilled");

      const [middleOutcome, ancestorOutcome] = await branchRetirements;

      if (outsideGate) {
        if (!outsideDisposal || !outerResult) throw new Error("Expected the separate retirement");

        expect(await Promise.race([outsideDisposal, Promise.resolve("pending")])).toBe("pending");
        expect(await Promise.race([outerResult, Promise.resolve("pending")])).toBe("pending");
        outsideGate.resolve();
      }

      const outerOutcomes = await outerRetirement;

      if (failFirst) {
        const middleFailures = rejectBoth || rejectSecondOnly ? [cleanupFailure] : [];
        const fault = cleanupObservationCause(middleOutcome, observationFailure, middleFailures);
        const joinedFailures = [fault, ...middleFailures];

        if (rejectBoth) joinedFailures.push(cleanupFailure);

        expectCleanupRejection(ancestorOutcome, joinedFailures);

        for (const result of outerOutcomes) expectCleanupRejection(result, joinedFailures);
      } else if (rejectBoth) {
        for (const result of [middleOutcome, ancestorOutcome, ...outerOutcomes])
          expectCleanupRejection(result, [cleanupFailure, cleanupFailure]);
      } else {
        expect(middleOutcome.status).toBe("fulfilled");
        expect(ancestorOutcome.status).toBe("fulfilled");
        expect(outerOutcomes.map((result) => result.status)).toStrictEqual(
          nested ? ["fulfilled"] : [],
        );
      }
    } finally {
      innerGate.resolve();
      firstGate.resolve();
      secondGate.resolve();
      outsideGate?.resolve();
      await Promise.allSettled([
        app.dispose(),
        innerDisposal,
        firstDisposal,
        secondDisposal,
        middleDisposal,
        reentered,
        outerDisposal,
        outsideDisposal,
      ]);
      window.close();
    }
  });
}

const ancestorFirstCases = [
  ["fulfills", false, false, false, false, false],
  ["rejects", true, false, false, false, false],
  ["rejects with a single synchronous report", true, false, false, true, false],
  ["rejects after an ancestor observation fault", true, true, false, false, false],
  ["survives both observation attempts failing", false, true, true, false, false],
  ["rejects through two nested joins after one retry", true, true, false, false, true],
] as const;

for (const [
  name,
  rejectRight,
  failFirst,
  failRetry,
  syncOwners,
  nestedFollower,
] of ancestorFirstCases) {
  test("an explicitly retired nested branch joins a detached descendant that " + name, async () => {
    const window = new Window();
    const gate = Promise.withResolvers<void>();
    const rightFailure = new Error("detached descendant cleanup");
    const observationFailure = new Error("ancestor observation failed");
    const retryFailure = new Error("nested observation failed");
    const unexpectedRead = new Error("detached descendant was observed twice");
    const reports: unknown[] = [];
    let parent!: Owner;
    let middle!: Owner;
    let slot!: Owner;
    let right!: Owner;
    let nested: Owner | undefined;
    let probe: Owner | undefined;
    let nestedDisposal: Promise<void> | undefined;
    let probeDisposal: Promise<void> | undefined;
    let finishProbe: (() => void) | undefined;
    let parentDisposal: Promise<void> | undefined;
    let middleDisposal: Promise<void> | undefined;
    let rightDisposal: Promise<void> | undefined;
    let reads = 0;

    const App = defineComponent((owner) => {
      parent = owner;
      middle = new Owner(owner.context, owner, "middle");

      if (nestedFollower) {
        nested = new Owner(owner.context, middle, "nested observer");
        probe = new Owner(owner.context, middle, "probe");
      }

      slot = new Owner(owner.context, nested ?? middle, "slot");

      const branch = new Owner(owner.context, owner, "right branch");

      right = new Owner(owner.context, branch, "right");
      right.onCleanup(() => {
        branch.suspend();
        branch.reparent(slot);

        return gate.promise;
      });

      return null;
    });

    const app = mount(
      window.document.body as unknown as Element,
      App,
      {},
      { onError: (error) => reports.push(error) },
    );

    try {
      await app.settled();

      const rightResult = right.dispose();

      rightDisposal = rightResult;

      if (probe) {
        // Keep this retirement active until the constructor can enter the nested branch.
        const pendingProbe = Promise.withResolvers<void>();

        finishProbe = pendingProbe.resolve;
        probe.onCleanup(() => pendingProbe.promise);

        const probeResult = probe.dispose();

        probeDisposal = probeResult;

        Object.defineProperty(probeResult, "constructor", {
          configurable: true,
          get() {
            Reflect.deleteProperty(probeResult, "constructor");
            nestedDisposal = nested?.dispose();
            pendingProbe.resolve();

            return Promise;
          },
        });
      }

      expect(right.parent?.parent).toBe(slot);
      expect(right.parent?.children.includes(right)).toBe(false);

      Object.defineProperty(rightResult, "constructor", {
        configurable: true,
        get() {
          reads++;

          if (reads === 1) {
            expect(parent.state).toBe("mounted");

            if (syncOwners) middle.disposeSync();

            middleDisposal = middle.dispose();

            if (failFirst) throw observationFailure;
          } else if (reads === 2 && failFirst) {
            if (failRetry) throw retryFailure;
          } else {
            throw unexpectedRead;
          }

          return Promise;
        },
      });

      let parentResult: Promise<void>;

      try {
        if (syncOwners) parent.disposeSync();

        parentResult = parent.dispose();
        parentDisposal = parentResult;
      } finally {
        Reflect.deleteProperty(rightResult, "constructor");
      }

      const middleResult = middleDisposal;

      if (!middleResult) throw new Error("Expected the nested retirement from the constructor");

      const nestedResult = nestedDisposal;

      if (nestedFollower && !nestedResult)
        throw new Error("Expected the second explicit nested retirement");

      const outcomes = Promise.allSettled([rightResult, middleResult, parentResult, nestedResult]);

      expect(new Set([rightResult, middleResult, parentResult]).size).toBe(3);
      expect(middle.dispose() === middleResult).toBe(true);
      expect(parent.dispose() === parentResult).toBe(true);
      expect(reads).toBe(failFirst ? 2 : 1);

      if (failRetry) {
        expect(await Promise.race([rightResult, Promise.resolve("blocked")])).toBe("blocked");

        const [middleOutcome, parentOutcome] = await Promise.allSettled([
          middleResult,
          parentResult,
        ]);
        const fault = cleanupObservationCause(middleOutcome, retryFailure);

        cleanupObservationCause(parentOutcome, observationFailure, [fault]);
      } else {
        expect(await Promise.race([middleResult, Promise.resolve("blocked")])).toBe("blocked");
        expect(await Promise.race([parentResult, Promise.resolve("blocked")])).toBe("blocked");

        if (nestedResult)
          expect(await Promise.race([nestedResult, Promise.resolve("blocked")])).toBe("blocked");
      }

      if (rejectRight) gate.reject(rightFailure);
      else gate.resolve();

      const [rightOutcome, middleOutcome, parentOutcome, nestedOutcome] = await outcomes;

      if (rejectRight) {
        expectCleanupRejection(rightOutcome, [rightFailure]);
        expectCleanupRejection(middleOutcome, [rightFailure]);

        if (nestedResult) expectCleanupRejection(nestedOutcome, [rightFailure]);

        if (failFirst) cleanupObservationCause(parentOutcome, observationFailure, [rightFailure]);
        else expectCleanupRejection(parentOutcome, [rightFailure]);

        if (syncOwners) {
          expect(reports).toHaveLength(1);
          expectCleanupRejection({ status: "rejected", reason: reports[0] }, [rightFailure]);
        }
      } else {
        expect(rightOutcome.status).toBe("fulfilled");

        if (!failRetry) {
          expect(middleOutcome.status).toBe("fulfilled");
          expect(parentOutcome.status).toBe("fulfilled");
        }
      }
    } finally {
      gate.resolve();
      finishProbe?.();
      await Promise.allSettled([
        app.dispose(),
        parentDisposal,
        middleDisposal,
        rightDisposal,
        nestedDisposal,
        probeDisposal,
      ]);
      window.close();
    }
  });
}
