type ServerChild = {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  once(event: "exit", listener: () => void): unknown;
};

type RetiringClient = { retire(): Promise<void> };

async function waitWithin(work: PromiseLike<unknown>, timeout: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function throwFailures(failures: unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, message);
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

  retire(dispose: () => Promise<void>): Promise<void> {
    return (this.#retirement ??= Promise.resolve().then(() => this.#retire(dispose)));
  }

  async #retire(dispose: () => Promise<void>): Promise<void> {
    const failures: unknown[] = [];

    if (this.#starts.size) {
      try {
        await waitWithin(
          Promise.allSettled(this.#starts),
          this.timeout,
          "Language client startup did not settle before retirement",
        );
      } catch (error) {
        failures.push(error);
      }
    }

    this.#disposing = true;

    try {
      await dispose();
    } catch (error) {
      failures.push(error);
    }

    if (this.#children.size) {
      try {
        await waitWithin(
          Promise.all(this.#children.values()),
          this.timeout,
          "The language server process did not exit after disposal",
        );
      } catch (error) {
        failures.push(error);
      }
    }

    if (this.#identityFailure) failures.push(this.#identityFailure);

    throwFailures(failures, "Hesperia language client retirement failed");
  }
}

/** Keep removed clients reachable until their retirement has been accounted for. */
export class PendingClientRetirements {
  #pending = new Set<Promise<void>>();

  remove(client: RetiringClient, report: (error: unknown) => void): void {
    const retirement = client.retire();

    this.#pending.add(retirement);

    void retirement.then(
      () => this.#pending.delete(retirement),
      (error: unknown) => {
        this.#pending.delete(retirement);
        report(error);
      },
    );
  }

  async finish(active: Iterable<RetiringClient>): Promise<void> {
    const results = await Promise.allSettled([
      ...this.#pending,
      ...Array.from(active, (client) => client.retire()),
    ]);

    throwFailures(
      results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
      "Hesperia language clients failed to retire",
    );
  }
}
