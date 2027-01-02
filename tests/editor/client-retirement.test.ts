import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  ClientRetirement,
  PendingClientRetirements,
} from "../../editors/vscode/src/client-retirement.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });

  return { promise, resolve, reject };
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

test("client disposal waits for every live child generation after protocol shutdown", async () => {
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

  previous.exit();
  await Promise.resolve();

  expect(retired).toBe(false);

  current.exit();
  await retirement;

  expect(disposed).toBe(1);
  expect(retired).toBe(true);
});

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
  const pending = new PendingClientRetirements();
  const removed = deferred();
  const active = deferred();
  const failure = new Error("removed client failed to stop");
  const reported: unknown[] = [];
  let removedCalls = 0;
  let activeCalls = 0;

  pending.remove(
    {
      retire() {
        removedCalls++;

        return removed.promise;
      },
    },
    (error) => reported.push(error),
  );

  let finished = false;
  const stopping = pending.finish([
    {
      retire() {
        activeCalls++;

        return active.promise;
      },
    },
  ]);
  const result = stopping.catch((error: unknown) => {
    finished = true;

    return error;
  });

  expect(removedCalls).toBe(1);
  expect(activeCalls).toBe(1);

  removed.reject(failure);
  await Promise.resolve();

  expect(reported).toStrictEqual([failure]);
  expect(finished).toBe(false);

  active.resolve();
  expect(await result).toBe(failure);
});
