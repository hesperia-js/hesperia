import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  acquireServerRenderSessionLifetime,
  RenderFault,
  resumeServerTree,
  resumeServerTreeSync,
} from "hesperia/runtime";

type RetirementOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

function withTestDeadline<T>(operation: Promise<T>, description: string): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${description} did not settle before the test deadline`)),
      5_000,
    );
  });

  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

function unexpectedRetirement(outcome: RetirementOutcome): { readonly error: unknown } | undefined {
  return outcome.kind === "rejected" ? { error: outcome.reason } : undefined;
}

function finishTestCleanup(
  primaryFailure: { readonly error: unknown } | undefined,
  cleanupFailures: readonly unknown[],
): void {
  if (cleanupFailures.length > 0) {
    const cleanupFailure =
      cleanupFailures.length === 1
        ? cleanupFailures[0]
        : new AggregateError(cleanupFailures, "Assertion E6 cleanup failed");

    if (primaryFailure) {
      try {
        console.error("Assertion E6 cleanup failed after the primary test failure", cleanupFailure);
      } catch {
        // Preserve the primary test failure if reporting itself is intercepted.
      }
    } else {
      throw cleanupFailure;
    }
  }

  if (primaryFailure) throw primaryFailure.error;
}

test("resume validates the actual server response identity before activation", async () => {
  const lifetimes: ReturnType<typeof acquireServerRenderSessionLifetime>[] = [];
  const windows: Window[] = [];
  const applications: { dispose(reason?: unknown): void; settled(): Promise<void> }[] = [];
  let primaryFailure: { readonly error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    const positiveLifetime = acquireServerRenderSessionLifetime();

    lifetimes.push(positiveLifetime);

    const positiveSession = positiveLifetime.create("assertion-e6-positive");
    const positiveCapture = positiveSession.capture();

    expect(positiveCapture).toBeInstanceOf(Promise);

    const positiveSnapshot = await positiveCapture;

    const negativeLifetime = acquireServerRenderSessionLifetime();

    lifetimes.push(negativeLifetime);

    const negativeSession = negativeLifetime.create("assertion-e6-negative");
    const negativeCapture = negativeSession.capture();

    expect(negativeCapture).toBeInstanceOf(Promise);

    const negativeSnapshot = await negativeCapture;
    const positiveWindow = new Window();

    windows.push(positiveWindow);

    const positiveTarget = positiveWindow.document.body as unknown as Element;
    const positiveResume = resumeServerTree(positiveTarget, positiveSnapshot, []);

    expect(positiveResume).toBeInstanceOf(Promise);

    const positiveApplication = await positiveResume;

    applications.push(positiveApplication);

    await withTestDeadline(positiveApplication.settled(), "positive server resume settlement");

    const syncLifetime = acquireServerRenderSessionLifetime();

    lifetimes.push(syncLifetime);

    const syncSession = syncLifetime.create("assertion-e6-sync");
    const syncSnapshot = syncSession.captureSync();

    expect(syncSnapshot).not.toBeInstanceOf(Promise);
    expect(syncSnapshot.identity).toBe("assertion-e6-sync");

    const syncWindow = new Window();

    windows.push(syncWindow);

    const syncTarget = syncWindow.document.body as unknown as Element;
    const syncApplication = resumeServerTreeSync(syncTarget, syncSnapshot, []);

    expect(syncApplication).not.toBeInstanceOf(Promise);

    applications.push(syncApplication);

    await withTestDeadline(syncApplication.settled(), "synchronous server resume settlement");

    for (const invalidIdentity of ["", 1]) {
      const window = new Window();

      windows.push(window);

      const document = window.document as unknown as Document;
      const target = document.body;
      const retained = document.createElement("main");

      target.appendChild(retained);

      expect(Reflect.set(negativeSnapshot, "identity", invalidIdentity)).toBe(true);

      const resume = resumeServerTree(target, negativeSnapshot, []);

      expect(resume).toBeInstanceOf(Promise);

      const outcome = await withTestDeadline(
        resume.then(
          (application) => ({ kind: "fulfilled" as const, application }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        ),
        "invalid server response identity rejection",
      );

      if (outcome.kind === "fulfilled") {
        applications.push(outcome.application);
        throw new Error("An invalid response identity was accepted");
      }

      const failure = { error: outcome.error };

      if (!(failure.error instanceof RenderFault))
        throw new Error("An invalid response identity must fail with the runtime RenderFault", {
          cause: failure.error,
        });

      expect(failure.error.kind).toBe("resume-claim");

      expect(failure.error.message).toBe("Invalid server response identity");

      expect(target.childNodes).toHaveLength(1);

      expect(target.firstChild).toBe(retained);
    }
  } catch (error) {
    primaryFailure = { error };
  } finally {
    for (const application of applications.reverse()) {
      try {
        application.dispose();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const lifetime of lifetimes.reverse()) {
      try {
        const retirement = lifetime.retire().then(
          () => ({ kind: "fulfilled" as const }),
          (reason: unknown) => ({ kind: "rejected" as const, reason }),
        );
        const outcome = await withTestDeadline(retirement, "server session retirement");
        const unexpected = unexpectedRetirement(outcome);

        if (unexpected) cleanupFailures.push(unexpected.error);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const window of windows.reverse()) {
      try {
        window.close();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures);
}, 20_000);
