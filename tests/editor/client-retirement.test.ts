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
