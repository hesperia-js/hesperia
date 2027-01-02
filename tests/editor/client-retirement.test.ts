import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { ClientRetirement, WorkspaceClients } from "../../editors/vscode/src/client-retirement.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });

  return { promise, resolve, reject };
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class ServerChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  constructor(readonly pid?: number) {
    super();
  }

  exit(code = 0): void {
    this.exitCode = code;

    this.emit("exit", code, null);
  }
}

for (const newerFirst of [false, true]) {
  test(
    newerFirst
      ? "client retirement waits for an older generation after the newest child exits"
      : "client disposal waits for every live child generation after protocol shutdown",
    async () => {
      const client = new ClientRetirement();
      const previous = new ServerChild(1);
      const current = new ServerChild(2);

      client.track(previous);
      client.track(current);
      client.track(current);
      expect(current.listenerCount("exit")).toBe(1);

      const stopping = deferred();
      let disposed = 0;
      let retired = false;
      const retirement = client.retire(async () => {
        disposed++;

        stopping.resolve();
      });

      void retirement.then(() => {
        retired = true;
      });

      expect(
        client.retire(async () => {
          throw new Error("disposal was repeated");
        }),
      ).toBe(retirement);

      await stopping.promise;

      const [first, second] = newerFirst ? [current, previous] : [previous, current];

      first.exit();
      await nextTurn();

      expect(retired).toBe(false);

      second.exit();
      await retirement;

      expect(disposed).toBe(1);
      expect(retired).toBe(true);
    },
  );
}

test("retirement waits for an admitted start and refuses a subsequent restart", async () => {
  const client = new ClientRetirement();
  const startup = deferred();
  const starting = client.start(() => startup.promise);
  const child = new ServerChild(1);
  let disposed = false;
  const retirement = client.retire(async () => {
    disposed = true;

    child.exit();
  });

  await expect(
    client.start(async () => {
      throw new Error("restart was admitted");
    }),
  ).rejects.toThrow("The language client is retiring");

  expect(disposed).toBe(false);

  client.track(child);
  startup.resolve();
  await starting;
  await retirement;

  expect(disposed).toBe(true);
  expect(child.exitCode).toBe(0);
});

test("failed startup still retires its published child and preserves the disposal error", async () => {
  const client = new ClientRetirement();
  const startupError = new Error("initialize failed");
  const disposalError = new Error("stop failed");
  const child = new ServerChild(1);
  const stopping = deferred();

  await expect(
    client.start(async () => {
      client.track(child);

      throw startupError;
    }),
  ).rejects.toBe(startupError);

  let rejected = false;
  const retirement = client.retire(async () => {
    stopping.resolve();

    throw disposalError;
  });
  const result = retirement.catch((error: unknown) => {
    rejected = true;

    return error;
  });

  await stopping.promise;

  expect(rejected).toBe(false);

  child.exit(1);
  expect(await result).toBe(disposalError);
});

test("a process error does not count as an exit and a missing exit fails retirement", async () => {
  const client = new ClientRetirement(5);
  const child = new ServerChild(1);

  child.on("error", () => {});
  client.track(child);

  try {
    const retirement = client.retire(async () => {
      child.emit("error", new Error("a process operation failed"));
    });

    await expect(retirement).rejects.toThrow("The language server process did not exit");
  } finally {
    child.exit();
  }
});

test("an observed child without a PID still needs an exit and cannot retire successfully", async () => {
  const client = new ClientRetirement();
  const child = new ServerChild();

  expect(client.track(undefined)).toBeUndefined();

  const failure = client.track(child);

  expect(failure?.message).toBe("The language server process has no valid PID");

  const stopped = deferred();
  let settled = false;
  const retirement = client.retire(async () => {
    stopped.resolve();
  });
  const result = retirement
    .finally(() => {
      settled = true;
    })
    .catch((error: unknown) => error);

  await stopped.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(settled).toBe(false);

  child.exit();

  expect(await result).toBe(failure);
});

test("an unsettled startup reaches a bounded refusal and still attempts disposal", async () => {
  const client = new ClientRetirement(5);
  const startup = deferred();
  const starting = client.start(() => startup.promise);
  let disposalCalled = false;

  try {
    await expect(
      client.retire(async () => {
        disposalCalled = true;
      }),
    ).rejects.toThrow("Language client startup did not settle");

    expect(disposalCalled).toBe(true);
    expect(client.disposing).toBe(true);
  } finally {
    startup.resolve();
    await starting;
  }
});

test("deactivation joins a removed client while starting cleanup of other clients", async () => {
  const clients = new WorkspaceClients();
  const removed = deferred();
  const active = deferred();
  const failure = new Error("removed client failed to stop");
  const reported: unknown[] = [];
  let removedCalls = 0;
  let activeCalls = 0;

  expect(
    await clients.start("removed", {
      start: async () => {},
      retire() {
        removedCalls++;

        return removed.promise;
      },
    }),
  ).toBe(true);
  expect(
    await clients.start("active", {
      start: async () => {},
      retire() {
        activeCalls++;

        return active.promise;
      },
    }),
  ).toBe(true);

  clients.remove("removed", (error) => reported.push(error));

  let finished = false;
  const stopping = clients.finish();
  const result = stopping.catch((error: unknown) => {
    finished = true;

    return error;
  });

  await nextTurn();

  expect(removedCalls).toBe(1);
  expect(activeCalls).toBe(1);

  removed.reject(failure);
  await nextTurn();

  expect(reported).toStrictEqual([failure]);
  expect(finished).toBe(false);

  active.resolve();

  expect(await result).toBe(failure);
});

test("a failed dynamic attachment remains owned while its replacement deactivates", async () => {
  const clients = new WorkspaceClients();
  const startup = deferred();
  const disposing = deferred();
  const replacementDisposed = deferred();
  const owner = new ClientRetirement();
  const child = new ServerChild(1);
  const startupError = new Error("dynamic initialization failed");
  const disposalError = new Error("dynamic cleanup failed");
  const reports: unknown[] = [];
  let healthyStops = 0;

  expect(
    await clients.start("healthy", {
      start: async () => {},
      async retire() {
        healthyStops++;
      },
    }),
  ).toBe(true);

  const attaching = clients
    .start("folder", {
      start: () => owner.start(() => startup.promise),
      retire: () =>
        owner.retire(async () => {
          disposing.resolve();

          throw disposalError;
        }),
    })
    .catch((error: unknown) => {
      reports.push(error);

      return error;
    });

  expect(clients.has("folder")).toBe(true);

  owner.track(child);
  startup.reject(startupError);
  await disposing.promise;

  expect(clients.has("folder")).toBe(false);

  expect(
    await clients.start("folder", {
      start: async () => {},
      async retire() {
        replacementDisposed.resolve();
      },
    }),
  ).toBe(true);

  let finished = false;
  const deactivating = clients
    .finish()
    .finally(() => {
      finished = true;
    })
    .catch((error: unknown) => error);

  await replacementDisposed.promise;
  await nextTurn();

  expect(healthyStops).toBe(1);
  expect(finished).toBe(false);
  expect(reports).toStrictEqual([]);

  child.exit();

  const failure = await attaching;

  if (!(failure instanceof AggregateError)) throw new Error("Expected both attachment errors");

  expect(failure.errors).toHaveLength(2);
  expect(failure.errors[0]).toBe(startupError);
  expect(failure.errors[1]).toBe(disposalError);
  expect(await deactivating).toBe(failure);
  expect(reports).toStrictEqual([failure]);
});

test("an attachment failing during removal preserves the same error and its replacement", async () => {
  const clients = new WorkspaceClients();
  const startup = deferred();
  const owner = new ClientRetirement();
  const failure = new Error("shared startup and disposal failure");
  const removalReports: unknown[] = [];
  const attachReports: unknown[] = [];
  let replacementStops = 0;

  const attaching = clients
    .start("folder", {
      start: () => owner.start(() => startup.promise),
      retire: () =>
        owner.retire(async () => {
          throw failure;
        }),
    })
    .catch((error: unknown) => {
      attachReports.push(error);

      return error;
    });

  clients.remove("folder", (error) => removalReports.push(error));

  expect(
    await clients.start("folder", {
      start: async () => {},
      async retire() {
        replacementStops++;
      },
    }),
  ).toBe(true);

  startup.reject(failure);

  expect(await attaching).toBe(failure);
  expect(clients.has("folder")).toBe(true);
  expect(attachReports).toStrictEqual([failure]);
  expect(removalReports).toStrictEqual([]);

  await clients.finish();

  expect(replacementStops).toBe(1);
});

test("unsettled disposal fails within the bound and continues to observe late cleanup", async () => {
  const client = new ClientRetirement(5);
  const child = new ServerChild(1);
  const disposal = deferred();
  const lateFailure = new Error("late disposal failure");
  const lateErrors: unknown[] = [];

  client.track(child);

  const result = await client
    .retire(
      () => disposal.promise,
      (error) => lateErrors.push(error),
    )
    .catch((error: unknown) => error);

  if (!(result instanceof AggregateError)) throw new Error("Expected both retirement deadlines");

  expect(result.errors).toHaveLength(2);
  expect(result.errors[0]).toBeInstanceOf(Error);
  expect(result.errors[0].message).toBe(
    "Language client disposal did not settle before retirement",
  );
  expect(result.errors[1]).toBeInstanceOf(Error);
  expect(result.errors[1].message).toBe("The language server process did not exit after disposal");
  expect(child.listenerCount("exit")).toBe(1);

  disposal.reject(lateFailure);
  child.exit();
  await nextTurn();

  expect(child.listenerCount("exit")).toBe(0);
  expect(lateErrors).toStrictEqual([lateFailure]);
});

test("initial activation waits for recognition and keeps healthy clients", async () => {
  const clients = new WorkspaceClients();
  const starting = deferred();
  const recognition = deferred();
  const recognizing = deferred();
  const lateErrors: unknown[] = [];
  let stops = 0;
  let activated = false;
  const activation = clients
    .activate(
      ["folder"],
      async (key, startupFailed) => {
        const started = await clients.start(
          key,
          {
            start: () => starting.promise,
            async retire() {
              stops++;
            },
          },
          startupFailed,
        );

        if (started) {
          recognizing.resolve();

          await recognition.promise;
        }
      },
      (error) => lateErrors.push(error),
    )
    .then(() => {
      activated = true;
    });

  try {
    await nextTurn();

    expect(activated).toBe(false);

    starting.resolve();
    await recognizing.promise;
    await nextTurn();

    expect(activated).toBe(false);
    expect(clients.has("folder")).toBe(true);
    expect(stops).toBe(0);

    recognition.resolve();
    await activation;

    expect(activated).toBe(true);
    expect(clients.canStart("new")).toBe(true);
    expect(lateErrors).toStrictEqual([]);
  } finally {
    starting.resolve();
    recognition.resolve();
    await clients.finish();
  }

  expect(stops).toBe(1);
});

for (const failedChildFirst of [true, false]) {
  test(
    failedChildFirst
      ? "activation retires its starting sibling after the failed child exits first"
      : "activation retires its starting sibling after the sibling child exits first",
    async () => {
      const clients = new WorkspaceClients();
      const failure = new Error("initial startup failed");
      const failedOwner = new ClientRetirement();
      const siblingOwner = new ClientRetirement();
      const failedChild = new ServerChild(1);
      const siblingChild = new ServerChild(2);
      const failedStartup = deferred();
      const siblingStartup = deferred();
      const failedDisposing = deferred();
      const siblingDisposing = deferred();
      const recognized: string[] = [];
      const lateErrors: unknown[] = [];
      let admittedAfterFailure = false;
      let settled = false;
      let disposals = 0;

      failedOwner.track(failedChild);
      siblingOwner.track(siblingChild);

      const outcome = clients
        .activate(
          ["failed", "sibling"],
          async (key, startupFailed) => {
            const failed = key === "failed";
            const owner = failed ? failedOwner : siblingOwner;
            const starting = failed ? failedStartup : siblingStartup;
            const disposing = failed ? failedDisposing : siblingDisposing;
            const started = await clients.start(
              key,
              {
                start: () => owner.start(() => starting.promise),
                retire: () =>
                  owner.retire(async () => {
                    disposals++;
                    disposing.resolve();
                  }),
              },
              startupFailed,
            );

            if (started) recognized.push(key);
          },
          (error) => lateErrors.push(error),
        )
        .finally(() => {
          settled = true;
        })
        .catch((error: unknown) => error);

      try {
        expect(clients.has("failed")).toBe(true);
        expect(clients.has("sibling")).toBe(true);

        failedStartup.reject(failure);
        await failedDisposing.promise;

        expect(clients.canStart("new")).toBe(false);
        expect(
          await clients.start("new", {
            async start() {
              admittedAfterFailure = true;
            },
            retire: async () => {},
          }),
        ).toBe(false);
        expect(admittedAfterFailure).toBe(false);

        if (failedChildFirst) {
          failedChild.exit();

          await nextTurn();

          expect(settled).toBe(false);

          siblingStartup.resolve();
          await siblingDisposing.promise;

          siblingChild.exit();
        } else {
          siblingStartup.resolve();
          await siblingDisposing.promise;

          siblingChild.exit();

          await nextTurn();

          expect(settled).toBe(false);

          failedChild.exit();
        }

        expect(await outcome).toBe(failure);
        expect(disposals).toBe(2);
        expect(recognized).toStrictEqual([]);
        expect(lateErrors).toStrictEqual([]);
      } finally {
        failedStartup.resolve();
        siblingStartup.resolve();

        if (failedChild.exitCode === null) failedChild.exit();
        if (siblingChild.exitCode === null) siblingChild.exit();

        await outcome;
      }
    },
  );
}

test("initial recognition failure retires the already started client", async () => {
  const clients = new WorkspaceClients();
  const owner = new ClientRetirement();
  const child = new ServerChild(1);
  const recognition = deferred();
  const recognizing = deferred();
  const disposing = deferred();
  const failure = new Error("language recognition failed");
  const lateErrors: unknown[] = [];
  let settled = false;

  owner.track(child);

  const outcome = clients
    .activate(
      ["folder"],
      async (key, startupFailed) => {
        const started = await clients.start(
          key,
          {
            start: () => owner.start(async () => {}),
            retire: () =>
              owner.retire(async () => {
                disposing.resolve();
              }),
          },
          startupFailed,
        );

        if (started) {
          recognizing.resolve();

          await recognition.promise;
        }
      },
      (error) => lateErrors.push(error),
    )
    .finally(() => {
      settled = true;
    })
    .catch((error: unknown) => error);

  try {
    await recognizing.promise;

    expect(clients.has("folder")).toBe(true);

    recognition.reject(failure);
    await disposing.promise;
    await nextTurn();

    expect(settled).toBe(false);
    expect(clients.canStart("folder")).toBe(false);

    child.exit();

    expect(await outcome).toBe(failure);
    expect(lateErrors).toStrictEqual([]);
  } finally {
    recognition.resolve();

    if (child.exitCode === null) child.exit();

    await outcome;
  }
});

test("initial activation retains distinct later startup and retirement errors", async () => {
  const clients = new WorkspaceClients();
  const firstStartup = deferred();
  const laterStartup = deferred();
  const firstDisposal = deferred();
  const firstDisposing = deferred();
  const laterDisposing = deferred();
  const firstOwner = new ClientRetirement();
  const laterOwner = new ClientRetirement();
  const first = new Error("first initialization failed");
  const later = new Error("later initialization failed");
  const cleanup = new Error("first disposal failed");
  const lateErrors: unknown[] = [];
  const outcome = clients
    .activate(
      ["first", "later"],
      async (key, startupFailed) => {
        const primary = key === "first";
        const owner = primary ? firstOwner : laterOwner;
        const starting = primary ? firstStartup : laterStartup;
        const disposing = primary ? firstDisposing : laterDisposing;

        await clients.start(
          key,
          {
            start: () => owner.start(() => starting.promise),
            retire: () =>
              owner.retire(async () => {
                disposing.resolve();

                if (primary) await firstDisposal.promise;
              }),
          },
          startupFailed,
        );
      },
      (error) => lateErrors.push(error),
    )
    .catch((error: unknown) => error);

  try {
    firstStartup.reject(first);
    await firstDisposing.promise;

    laterStartup.reject(later);
    await laterDisposing.promise;

    firstDisposal.reject(cleanup);

    const error = await outcome;

    if (!(error instanceof AggregateError)) {
      throw new Error("Expected grouped activation failures");
    }

    expect(error.errors).toHaveLength(3);
    expect(error.errors[0]).toBe(first);
    expect(error.errors[1]).toBe(later);
    expect(error.errors[2]).toBe(cleanup);
    expect(lateErrors).toStrictEqual([]);
  } finally {
    firstStartup.resolve();
    laterStartup.resolve();
    firstDisposal.resolve();
    await outcome;
  }
});

test("initial activation reports a startup rejection after its retirement deadline", async () => {
  const clients = new WorkspaceClients();
  const owner = new ClientRetirement(5);
  const early = deferred();
  const pending = deferred();
  const failure = new Error("initial attachment failed");
  const late = new Error("late initialization failed");
  const lateErrors: unknown[] = [];
  const outcome = clients
    .activate(
      ["early", "pending"],
      async (key, startupFailed) => {
        if (key === "early") return early.promise;

        await clients.start(
          key,
          {
            start: () => owner.start(() => pending.promise),
            retire: () => owner.retire(async () => {}),
          },
          startupFailed,
        );
      },
      (error) => lateErrors.push(error),
    )
    .catch((error: unknown) => error);

  try {
    expect(clients.has("pending")).toBe(true);

    early.reject(failure);

    const error = await outcome;

    if (!(error instanceof AggregateError)) {
      throw new Error("Expected bounded activation refusal");
    }

    expect(error.errors).toHaveLength(2);
    expect(error.errors[0]).toBe(failure);
    expect(error.errors[1]).toBeInstanceOf(Error);
    expect(error.errors[1].message).toBe(
      "Language client startup did not settle before retirement",
    );
    expect(lateErrors).toStrictEqual([]);

    pending.reject(late);
    await nextTurn();

    expect(lateErrors).toHaveLength(1);
    expect(lateErrors[0]).toBe(late);
    expect(error.errors).toHaveLength(2);
  } finally {
    early.resolve();
    pending.resolve();
    await outcome;
  }
});
