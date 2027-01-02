type ServerChild = {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  once(event: "exit", listener: () => void): unknown;
};

async function waitWithin(work: PromiseLike<unknown>, timeout: number, failure: Error) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(failure), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const clientFailureGroups = new WeakSet<AggregateError>();

function groupFailures(failures: unknown[], message: string): AggregateError {
  const group = new AggregateError(failures, message);

  clientFailureGroups.add(group);

  return group;
}

function throwFailures(failures: unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw groupFailures(failures, message);
}

/** Join the protocol disposal and the children launched by one language client. */
export class ClientRetirement {
  #starts = new Set<Promise<void>>();
  #children = new Map<ServerChild, Promise<void>>();
  #retirement: Promise<void> | undefined;
  #disposing = false;
  #identityFailure: Error | undefined;

  constructor(private readonly timeout = 2000) {}

  get disposing(): boolean {
    return this.#disposing;
  }

  start(start: () => Promise<void>): Promise<void> {
    if (this.#retirement) return Promise.reject(new Error("The language client is retiring"));

    const started = start();

    this.#starts.add(started);

    const forget = () => this.#starts.delete(started);

    void started.then(forget, forget);

    return started;
  }

  track(child: ServerChild | undefined): Error | undefined {
    if (!child) return;

    const { pid } = child;
    const failure =
      pid === undefined || !Number.isSafeInteger(pid) || pid <= 0
        ? (this.#identityFailure ??= new Error("The language server process has no valid PID"))
        : undefined;

    if (child.exitCode === null && child.signalCode === null && !this.#children.has(child)) {
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => {
          this.#children.delete(child);
          resolve();
        });
      });

      this.#children.set(child, exited);
    }

    return failure;
  }

  retire(
    dispose: () => Promise<void>,
    reportLateFailure?: (error: unknown) => void,
  ): Promise<void> {
    return (this.#retirement ??= Promise.resolve().then(() => {
      return this.#retire(dispose, reportLateFailure);
    }));
  }

  async #retire(
    dispose: () => Promise<void>,
    reportLateFailure: ((error: unknown) => void) | undefined,
  ): Promise<void> {
    const failures: unknown[] = [];

    if (this.#starts.size) {
      try {
        await waitWithin(
          Promise.allSettled(this.#starts),
          this.timeout,
          new Error("Language client startup did not settle before retirement"),
        );
      } catch (error) {
        failures.push(error);
      }
    }

    this.#disposing = true;

    const disposalTimeout = new Error("Language client disposal did not settle before retirement");
    let disposalTimedOut = false;

    try {
      const disposal = dispose().catch((error: unknown) => {
        if (disposalTimedOut) reportLateFailure?.(error);

        throw error;
      });

      await waitWithin(disposal, this.timeout, disposalTimeout);
    } catch (error) {
      disposalTimedOut = error === disposalTimeout;
      failures.push(error);
    }

    if (this.#children.size) {
      try {
        await waitWithin(
          Promise.all(this.#children.values()),
          this.timeout,
          new Error("The language server process did not exit after disposal"),
        );
      } catch (error) {
        failures.push(error);
      }
    }

    if (this.#identityFailure) failures.push(this.#identityFailure);

    throwFailures(failures, "Hesperia language client retirement failed");
  }
}

type WorkspaceClient = {
  start(): Promise<void>;
  retire(): Promise<void>;
};

type StartupFailure = { error: unknown };

type WorkspaceClientEntry<Client extends WorkspaceClient> = {
  client: Client;
  startupFailure?: StartupFailure;
  includedStartupFailure?: StartupFailure;
  retirement?: Promise<void>;
};

/** Keep both attached and retiring clients owned until their work settles. */
export class WorkspaceClients<Client extends WorkspaceClient = WorkspaceClient> {
  #active = new Map<string, WorkspaceClientEntry<Client>>();
  #pending = new Set<Promise<void>>();
  #deactivation: Promise<void> | undefined;

  has(key: string): boolean {
    return this.#active.has(key);
  }

  canStart(key: string): boolean {
    return !this.#deactivation && !this.has(key);
  }

  async activate<Folder>(
    folders: readonly Folder[],
    attach: (folder: Folder, startupFailed: (error: unknown) => void) => Promise<void>,
    reportLateFailure: (error: unknown) => void,
  ): Promise<void> {
    const failed = Promise.withResolvers<void>();
    const failures: unknown[] = [];
    let retirement: Promise<void> | undefined;
    let finished = false;
    const record = (error: unknown): void => {
      if (error instanceof AggregateError && clientFailureGroups.has(error)) {
        for (const failure of error.errors) record(failure);

        return;
      }

      if (failures.some((failure) => Object.is(failure, error))) return;

      failures.push(error);

      if (finished) reportLateFailure(error);
    };
    const fail = (error: unknown): void => {
      record(error);

      if (retirement) return;

      retirement = this.finish().catch(record);
      failed.resolve();
    };
    const attaching = Promise.all(
      folders.map(async (folder) => {
        try {
          await attach(folder, fail);
        } catch (error) {
          fail(error);
        }
      }),
    );

    await Promise.race([attaching, failed.promise]);

    if (!retirement) return;

    // Retirement bounds the wait. A remaining attachment still has its failure observer.
    await retirement;
    finished = true;

    throwFailures(failures, "Hesperia extension activation failed");
  }

  async start(
    key: string,
    client: Client,
    startupFailed?: (error: unknown) => void,
  ): Promise<boolean> {
    if (!this.canStart(key)) return false;

    const entry: WorkspaceClientEntry<Client> = { client };

    this.#active.set(key, entry);

    try {
      await client.start();
    } catch (error) {
      const startup = { error };

      entry.startupFailure = startup;

      // Close failed activation before waiting for this client's own retirement.
      startupFailed?.(error);

      try {
        await this.#retire(key, entry);
      } catch (retirementError) {
        if (entry.includedStartupFailure === startup || Object.is(retirementError, error)) {
          throw retirementError;
        }

        throw groupFailures([error, retirementError], "Failed to start and retire Hesperia");
      }

      throw error;
    }

    return this.#active.get(key) === entry;
  }

  remove(key: string, report: (error: unknown, client: Client) => void): void {
    const entry = this.#active.get(key);

    if (!entry) return;

    void this.#retire(key, entry).catch((error: unknown) => {
      // The awaiting attachment reports its startup failure once.
      if (!entry.includedStartupFailure) report(error, entry.client);
    });
  }

  finish(): Promise<void> {
    return (this.#deactivation ??= this.#finish());
  }

  async #finish(): Promise<void> {
    const results = await Promise.allSettled([
      ...this.#pending,
      ...Array.from(this.#active, ([key, entry]) => this.#retire(key, entry)),
    ]);

    throwFailures(
      results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
      "Hesperia language clients failed to retire",
    );
  }

  #retire(key: string, entry: WorkspaceClientEntry<Client>): Promise<void> {
    if (entry.retirement) return entry.retirement;

    const retirement = Promise.resolve().then(async () => {
      const failures: unknown[] = [];

      try {
        await entry.client.retire();
      } catch (error) {
        failures.push(error);
      }

      const startup = entry.startupFailure;

      if (startup) {
        entry.includedStartupFailure = startup;

        if (!failures.some((error) => Object.is(error, startup.error))) {
          failures.unshift(startup.error);
        }
      }

      throwFailures(failures, "Failed to start and retire Hesperia");
    });

    entry.retirement = retirement;
    this.#pending.add(retirement);

    if (this.#active.get(key) === entry) this.#active.delete(key);

    const forget = () => this.#pending.delete(retirement);

    void retirement.then(forget, forget);

    return retirement;
  }
}
