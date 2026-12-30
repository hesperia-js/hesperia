import assert from "node:assert/strict";
import {
  captureReactiveConstruction,
  computed,
  createGraph,
  createStream,
  defineContract,
  prepareRequiredTransferAdoption,
  prepareRequiredTransferCapture,
  subscribe,
} from "aeolia";
import { createStreamScope } from "aeolia/contract";

const codec = {
  encodeValue(value) {
    return value === undefined ? { kind: "undefined" } : { kind: "value", value };
  },
  decodeValue(encoded) {
    assert.ok(encoded && typeof encoded === "object");
    if (encoded.kind === "undefined") return undefined;
    assert.equal(encoded.kind, "value");
    return encoded.value;
  },
  encodeFailure() {
    throw new Error("Unexpected source failure");
  },
  decodeFailure() {
    throw new Error("Unexpected transferred failure");
  },
};

async function verifyScopedTransfer() {
  let keys = 0;
  let opens = 0;
  const stream = createStream({
    name: "packed-scoped",
    key() {
      keys++;
      return "room/7";
    },
    open() {
      opens++;
      throw new Error("Passive transfer must not open the stream");
    },
  });
  const contract = defineContract({ namespace: "packed-scoped", operations: { stream } });
  const sender = createGraph({ contract });
  const receiver = createGraph({ contract });
  const foreign = createGraph({ contract });
  const senderScopes = Array.from({ length: 3 }, () => createStreamScope(sender));
  const receiverScopes = Array.from({ length: 3 }, () => createStreamScope(receiver));
  const foreignScope = createStreamScope(foreign);
  const bind = (scope, graph) => scope.bind(stream, graph.api.stream);
  const sources = senderScopes.map((scope) => bind(scope, sender));
  const targets = receiverScopes.map((scope) => bind(scope, receiver));
  const foreignBinding = bind(foreignScope, foreign);
  const references = ["local", "remote", "empty-value"];
  const bindings = (items) =>
    items.map((binding, index) => ({ binding, reference: references[index] }));
  let capture;
  let adoption;
  const claims = [];

  try {
    const sessions = sources.map((binding) => binding.prepare(undefined));

    sessions[0].store.set(9);
    sessions[1].store.set(8);
    sessions[2].store.set(undefined);
    const summarize = (stores) =>
      computed(() =>
        stores
          .map((store) =>
            store.available.get() ? "present:" + String(store.value.get()) : "absent",
          )
          .join("|"),
      );
    const source = summarize(sessions.map((session) => session.store));

    assert.equal(source.get(), "present:9|present:8|present:undefined");
    capture = prepareRequiredTransferCapture({
      graphs: [sender],
      roots: [{ source, construction: captureReactiveConstruction(source) }],
      streamBindings: bindings(sources),
      codec,
    });
    const sent = capture.seal();

    assert.ok(sent, "The unchanged capture must seal");
    sent.publish();
    sent.notifications.deliver();
    const image = JSON.parse(JSON.stringify(capture.image));

    assert.equal(image.version, 3);
    const rows = references.map((reference) =>
      image.scopedStreams.find((row) => row.address.reference === reference),
    );

    assert.ok(rows.every((row) => row && row.hasValue && row.address.key === "room/7"));
    assert.deepEqual(rows[2].value, { kind: "undefined" });

    const local = targets[0].prepare(undefined);

    local.store.set(undefined);
    claims.push(...targets.map((binding) => binding.prepareAdoption("room/7")));
    const result = summarize(claims.map((claim) => claim.store));
    const root = capture.sources.find((entry) => entry.readable === source);

    assert.ok(root, "The computed root must have an issued slot");
    const options = {
      graphs: [receiver],
      sources: rows.map((row, index) => ({ slot: row.slot, claim: claims[index] })),
      streamBindings: bindings(targets),
      reactive: [
        { slot: root.slot, target: result, construction: captureReactiveConstruction(result) },
      ],
      mappedStateWrites: [],
      codec,
    };

    const foreignClaim = foreignBinding.prepareAdoption("room/7");

    try {
      assert.throws(
        () =>
          prepareRequiredTransferAdoption(image, {
            ...options,
            sources: [
              { slot: rows[0].slot, claim: claims[1] },
              { slot: rows[1].slot, claim: claims[0] },
              options.sources[2],
            ],
          }),
        {
          name: "TypeError",
          message: "Scoped Stream slot requires its own current binding and key",
        },
      );
      assert.throws(
        () =>
          prepareRequiredTransferAdoption(image, {
            ...options,
            sources: [...options.sources.slice(0, 2), { slot: rows[2].slot, claim: foreignClaim }],
          }),
        {
          name: "TypeError",
          message: "Scoped Stream slot requires its own current binding and key",
        },
      );
    } finally {
      foreignClaim.discard();
      await foreignClaim.retired;
    }

    adoption = prepareRequiredTransferAdoption(image, options);
    const commit = adoption.seal();

    assert.ok(commit, "The unchanged adoption must seal");
    commit.publish();

    try {
      assert.equal(claims[0].store.available.get(), true);
      assert.equal(claims[0].store.value.get(), undefined);
      assert.equal(claims[1].store.value.get(), 8);
      assert.equal(claims[2].store.available.get(), true);
      assert.equal(claims[2].store.value.get(), undefined);
      assert.equal(result.get(), "present:undefined|present:8|present:undefined");
    } finally {
      commit.notifications.deliver();
    }

    await adoption.retired;

    // A prepared local absence wins over the transferred value without decoding it.
    const emptyScopes = Array.from({ length: 3 }, () => createStreamScope(foreign));
    const emptyBindings = emptyScopes.map((scope) => bind(scope, foreign));
    const emptyClaims = [];
    let emptyAdoption;

    try {
      emptyBindings[1].prepare(undefined);
      emptyClaims.push(...emptyBindings.map((binding) => binding.prepareAdoption("room/7")));
      const emptyResult = summarize(emptyClaims.map((claim) => claim.store));
      const decoded = [];

      emptyAdoption = prepareRequiredTransferAdoption(image, {
        graphs: [foreign],
        sources: rows.map((row, index) => ({ slot: row.slot, claim: emptyClaims[index] })),
        streamBindings: bindings(emptyBindings),
        reactive: [
          {
            slot: root.slot,
            target: emptyResult,
            construction: captureReactiveConstruction(emptyResult),
          },
        ],
        mappedStateWrites: [],
        codec: {
          ...codec,
          decodeValue(value, target) {
            decoded.push(value);
            return codec.decodeValue(value, target);
          },
        },
      });
      const emptyCommit = emptyAdoption.seal();

      assert.ok(emptyCommit, "The prepared empty target must seal");
      emptyCommit.publish();

      try {
        assert.equal(emptyClaims[1].store.available.get(), false);
        assert.equal(emptyClaims[1].store.value.get(), undefined);
        assert.equal(emptyResult.get(), "present:9|absent|present:undefined");
        const accepted = decoded.filter((value) => value?.kind === "value" && value.value === 9);
        const expected = Object.freeze(
          Object.assign(Object.create(null), { kind: "value", value: 9 }),
        );

        assert.deepEqual(accepted, [expected]);
        assert.equal(Object.isFrozen(accepted[0]), true);
        assert.deepEqual(
          Object.getOwnPropertyDescriptors(accepted[0]),
          Object.getOwnPropertyDescriptors(expected),
        );
        assert.ok(
          decoded.some((value) => value?.kind === "undefined"),
          "The present undefined must be decoded",
        );
        assert.equal(
          decoded.some((value) => value?.kind === "value" && value.value === 8),
          false,
        );
      } finally {
        emptyCommit.notifications.deliver();
      }

      await emptyAdoption.retired;
    } finally {
      emptyAdoption?.discard();
      for (const claim of emptyClaims) claim.discard();

      try {
        await Promise.all(emptyClaims.map((claim) => claim.retired));
      } finally {
        await Promise.all(emptyScopes.map((scope) => scope.retire()));
      }
    }

    assert.equal(keys, 5);
    assert.equal(opens, 0);
  } finally {
    adoption?.discard();
    capture?.discard();
    for (const claim of claims) claim.discard();
    await Promise.all(claims.map((claim) => claim.retired));
    await Promise.all(
      [...senderScopes, ...receiverScopes, foreignScope].map((scope) => scope.retire()),
    );
    await Promise.all([sender.retire(), receiver.retire(), foreign.retire()]);
  }
}

async function verifySiblingFailure() {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const end = Promise.withResolvers();
  const started = Promise.withResolvers();
  let opens = 0;
  const stream = createStream({
    name: "packed-sibling-failure",
    key: () => "shared",
    open() {
      opens++;
      return {
        [Symbol.asyncIterator]() {
          let reads = 0;

          return {
            next() {
              started.resolve();
              return [first.promise, second.promise, end.promise][Math.min(reads++, 2)];
            },
            async return() {
              const done = { done: true, value: undefined };

              first.resolve(done);
              second.resolve(done);
              end.resolve(done);
              return done;
            },
          };
        },
      };
    },
  });
  const contract = defineContract({ namespace: "packed-sibling-failure", operations: { stream } });
  const sender = createGraph({ contract });
  const receiver = createGraph({ contract });
  const foreign = createGraph({ contract });
  const senderScope = createStreamScope(sender);
  const senderSecondScope = createStreamScope(sender);
  const targetScope = createStreamScope(receiver);
  const targetSecondScope = createStreamScope(receiver);
  const siblingScope = createStreamScope(receiver);
  const foreignScope = createStreamScope(foreign);
  const sourceBinding = senderScope.bind(stream, sender.api.stream);
  const secondSourceBinding = senderSecondScope.bind(stream, sender.api.stream);
  const source = sourceBinding.prepare(undefined);
  const secondSource = secondSourceBinding.prepare(undefined);
  const target = targetScope.bind(stream, receiver.api.stream);
  const secondTarget = targetSecondScope.bind(stream, receiver.api.stream);
  const sibling = siblingScope.bind(stream, receiver.api.stream).prepare(undefined);
  const foreignBinding = foreignScope.bind(stream, foreign.api.stream);
  const firstSeen = Promise.withResolvers();
  const secondSeen = Promise.withResolvers();
  const stop = subscribe(sibling.store.value, (value) => {
    if (value === 11) firstSeen.resolve();
    if (value === 12) secondSeen.resolve();
  });
  let capture;
  let adoption;
  let stale;
  let targetClaim;
  const notifications = [[], []];
  const stops = [];
  let secondTargetClaim;
  let foreignClaim;

  try {
    source.store.set(9);
    secondSource.store.set(10);
    const summarize = (stores) =>
      computed(() =>
        stores
          .map((store) =>
            store.available.get() ? "present:" + String(store.value.get()) : "absent",
          )
          .join("|"),
      );
    const sourceValue = summarize([source.store, secondSource.store]);

    assert.equal(sourceValue.get(), "present:9|present:10");
    capture = prepareRequiredTransferCapture({
      graphs: [sender],
      roots: [{ source: sourceValue, construction: captureReactiveConstruction(sourceValue) }],
      streamBindings: [
        { binding: sourceBinding, reference: "source" },
        { binding: secondSourceBinding, reference: "second" },
      ],
      codec,
    });
    const sent = capture.seal();

    assert.ok(sent);
    sent.publish();
    sent.notifications.deliver();
    const image = JSON.parse(JSON.stringify(capture.image));
    const row = image.scopedStreams.find((item) => item.address.reference === "source");
    const secondRow = image.scopedStreams.find((item) => item.address.reference === "second");
    const root = capture.sources.find((item) => item.readable === sourceValue);

    assert.ok(row && secondRow && root);

    sibling.activate();
    await started.promise;
    first.resolve({ done: false, value: 11 });
    await firstSeen.promise;
    assert.equal(sibling.store.value.get(), 11);

    targetClaim = target.prepareAdoption("shared");
    secondTargetClaim = secondTarget.prepareAdoption("shared");
    foreignClaim = foreignBinding.prepareAdoption("shared");

    const assertDormant = (claim, events) => {
      assert.throws(() => claim.store.available.get(), {
        name: "TypeError",
        message: "The passive Store is dormant",
      });
      assert.throws(() => claim.store.value.get(), {
        name: "TypeError",
        message: "The passive Store is dormant",
      });
      assert.throws(() => subscribe(claim.store, (value) => events.push(value)), {
        name: "TypeError",
        message: "The passive Store is dormant",
      });
      assert.deepEqual(events, []);
    };
    const observePublishedTargets = () => {
      stops.push(subscribe(targetClaim.store, (value) => notifications[0].push(value)));
      stops.push(subscribe(secondTargetClaim.store, (value) => notifications[1].push(value)));
    };
    const makeOptions = () => {
      const result = summarize([targetClaim.store, secondTargetClaim.store]);

      return {
        graphs: [receiver],
        sources: [
          { slot: row.slot, claim: targetClaim },
          { slot: secondRow.slot, claim: secondTargetClaim },
        ],
        streamBindings: [
          { binding: target, reference: "source" },
          { binding: secondTarget, reference: "second" },
        ],
        reactive: [
          { slot: root.slot, target: result, construction: captureReactiveConstruction(result) },
        ],
        mappedStateWrites: [],
        codec,
      };
    };

    assertDormant(targetClaim, notifications[0]);
    assertDormant(secondTargetClaim, notifications[1]);

    const before = notifications.map((events) => events.slice());
    let options = makeOptions();

    assert.throws(
      () =>
        prepareRequiredTransferAdoption(image, {
          ...options,
          sources: [
            { slot: row.slot, claim: targetClaim },
            { slot: secondRow.slot, claim: foreignClaim },
          ],
        }),
      { name: "TypeError", message: "Scoped Stream slot requires its own current binding and key" },
    );
    assert.deepEqual(notifications, before);
    assertDormant(targetClaim, notifications[0]);
    assertDormant(secondTargetClaim, notifications[1]);
    assert.equal(sibling.store.value.get(), 11);
    assert.equal(opens, 1);

    stale = prepareRequiredTransferAdoption(image, options);
    secondTargetClaim.discard();
    assert.equal(stale.seal(), undefined);
    assertDormant(targetClaim, notifications[0]);
    assertDormant(secondTargetClaim, notifications[1]);
    assert.equal(sibling.store.value.get(), 11);
    stale.discard();
    targetClaim.discard();
    secondTargetClaim.discard();
    await Promise.all([stale.retired, targetClaim.retired, secondTargetClaim.retired]);
    assert.deepEqual(notifications, [[], []]);
    stale = undefined;
    for (const unsubscribe of stops.splice(0)) unsubscribe();
    for (const events of notifications) events.length = 0;

    targetClaim = target.prepareAdoption("shared");
    secondTargetClaim = secondTarget.prepareAdoption("shared");
    assertDormant(targetClaim, notifications[0]);
    assertDormant(secondTargetClaim, notifications[1]);
    options = makeOptions();
    adoption = prepareRequiredTransferAdoption(image, options);
    const commit = adoption.seal();

    assert.ok(commit);
    commit.publish();

    try {
      assert.equal(targetClaim.store.available.get(), true);
      assert.equal(targetClaim.store.value.get(), 9);
      assert.equal(secondTargetClaim.store.value.get(), 10);
      observePublishedTargets();
    } finally {
      commit.notifications.deliver();
    }

    await adoption.retired;
    assert.ok(notifications[0].length > 0 && notifications[0].every((value) => value === 9));
    assert.ok(notifications[1].length > 0 && notifications[1].every((value) => value === 10));
    await Promise.all([targetScope.retire(), targetSecondScope.retire()]);
    second.resolve({ done: false, value: 12 });
    await secondSeen.promise;
    assert.equal(sibling.store.value.get(), 12);
    assert.equal(opens, 1);
  } finally {
    stop();
    for (const unsubscribe of stops) unsubscribe();
    const done = { done: true, value: undefined };

    first.resolve(done);
    second.resolve(done);
    end.resolve(done);
    sibling.close();
    stale?.discard();
    adoption?.discard();
    capture?.discard();
    targetClaim?.discard();
    secondTargetClaim?.discard();
    foreignClaim?.discard();

    try {
      await Promise.all([
        stale?.retired,
        targetClaim?.retired,
        secondTargetClaim?.retired,
        foreignClaim?.retired,
        sibling.retired,
      ]);
    } finally {
      await Promise.all(
        [
          senderScope,
          senderSecondScope,
          targetScope,
          targetSecondScope,
          siblingScope,
          foreignScope,
        ].map((scope) => scope.retire()),
      );
      await Promise.all([sender, receiver, foreign].map((graph) => graph.retire()));
    }
  }
}

async function verifyRetirement() {
  const nextStarted = Promise.withResolvers();
  const next = Promise.withResolvers();
  const returnStarted = Promise.withResolvers();
  const releaseReturn = Promise.withResolvers();
  const stream = createStream({
    name: "packed-retirement",
    key: () => "one",
    open: () => ({
      [Symbol.asyncIterator]: () => ({
        next() {
          nextStarted.resolve();
          return next.promise;
        },
        async return() {
          returnStarted.resolve();
          await releaseReturn.promise;
          next.resolve({ done: true, value: undefined });
          return { done: true, value: undefined };
        },
      }),
    }),
  });
  const graph = createGraph({
    contract: defineContract({ namespace: "retirement", operations: { stream } }),
  });
  const scope = createStreamScope(graph);
  const session = scope.bind(stream, graph.api.stream).prepare(undefined);
  const reason = new Error("close the original session");
  let retired = false;

  void session.retired.then(
    () => {
      retired = true;
    },
    () => undefined,
  );

  try {
    session.activate();
    await nextStarted.promise;
    session.close(reason);
    const detached = await session.detached;

    await returnStarted.promise;
    assert.equal(detached.status, "closed");
    assert.equal(detached.reason, reason);
    assert.equal(session.isCurrent(), false);
    assert.equal(retired, false);
    releaseReturn.resolve();
    await session.retired;
    assert.equal(retired, true);
  } finally {
    releaseReturn.resolve();
    next.resolve({ done: true, value: undefined });
    session.close(reason);
    await scope.retire();
    await graph.retire();
  }
}

await verifyScopedTransfer();
await verifySiblingFailure();
await verifyRetirement();
console.log("packed-channel-scoped-transfer: passed");
