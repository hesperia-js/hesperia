import { defineCommand, runCommand } from "citty";
import {
  executeCreator,
  resolveCreator,
  type CreatorCleanup,
  type CreatorOperation,
  type CreatorPlan,
  type CreatorProgress,
  type CreatorRequest,
  type CreatorResourceSnapshot,
  type CreatorResult,
} from "./creator.ts";
import type { CreatorInteractiveOutcome } from "./creator-ui.js";
import type { CreatorCliJsonResult, CreatorCliMainInput } from "./cli-arguments.ts";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;

  try {
    return String(error);
  } catch {
    return "Creator operation failed.";
  }
}

function signalExitCode(signal: AbortSignal): number {
  return signal.reason instanceof Error && signal.reason.name === "SIGTERM" ? 143 : 130;
}

function printProgress(progress: CreatorProgress, jsonMode = false): void {
  if (progress.kind === "created") {
    const message = `Created ${progress.packageName} at ${progress.projectRoot}.`;

    if (jsonMode) console.error(message);
    else console.log(message);
  }
}

function jsonCleanup(cleanup: CreatorCleanup): NonNullable<CreatorCliJsonResult["cleanup"]> {
  return {
    status: cleanup.status,
    retainedPaths: [...cleanup.retainedPaths],
    ...(cleanup.reason === undefined ? {} : { reason: cleanup.reason }),
  };
}

function jsonCreatedResult(
  result: Extract<CreatorResult, { status: "created" }>,
): CreatorCliJsonResult {
  return {
    schemaVersion: 1,
    status: "created",
    projectRoot: result.projectRoot,
    packageName: result.packageName,
    installation: result.installation,
    cleanup: jsonCleanup(result.cleanup),
    retirement: "complete",
  };
}

function jsonUnsuccessfulResult(
  result: Extract<CreatorResult, { status: "cancelled" | "failed" }>,
  retirement: "complete" | "incomplete",
  plan: CreatorPlan,
): CreatorCliJsonResult {
  return {
    schemaVersion: 1,
    status: result.status,
    projectRoot: result.projectRoot,
    packageName: plan.packageName,
    ...(result.status === "failed" ? { message: result.message } : {}),
    cleanup: jsonCleanup(result.cleanup),
    retirement,
  };
}

function jsonFailureBeforeOperation(plan: CreatorPlan, message: string): CreatorCliJsonResult {
  return {
    schemaVersion: 1,
    status: "failed",
    projectRoot: plan.projectRoot,
    packageName: plan.packageName,
    message,
    retirement: "not-started",
  };
}

async function retirementSnapshot(operation: CreatorOperation): Promise<"complete" | "incomplete"> {
  let retired = false;

  void operation.retired.then(
    () => {
      retired = true;
    },
    () => undefined,
  );

  await Promise.resolve();
  return retired ? "complete" : "incomplete";
}

function printCleanup(cleanup: CreatorCleanup): void {
  if (cleanup.status !== "retained") return;

  const location =
    cleanup.retainedPaths.length > 0 ? cleanup.retainedPaths.join(", ") : "the generated project";
  const reason = cleanup.reason === undefined ? "" : ` ${cleanup.reason}`;

  console.error(`Creator output was retained at ${location}.${reason}`);
}

function printPendingResources(resources: CreatorResourceSnapshot): void {
  const installer = resources.installer;

  if (installer?.child.state === "running" || installer?.child.state === "unknown") {
    console.error(`Bun install may still be active with PID ${installer.child.pid ?? "unknown"}.`);
  }

  if (installer?.outputPendingResource) {
    console.error("Bun install output readers have not both reached EOF and released.");
  }

  if (resources.openFileHandles > 0) {
    console.error(`Creator still owns ${resources.openFileHandles} open file handle(s).`);
  }

  if (
    resources.callerSignalListener === "unknown" ||
    resources.callerSignalListener === "registered"
  ) {
    console.error("Creator abort-listener ownership could not be confirmed closed.");
  }

  for (const failure of [
    ...resources.fileHandleFailures,
    ...resources.failures,
    ...(installer?.failures ?? []),
  ]) {
    console.error(`Creator resource observation: ${failure}`);
  }
}

function resultResources(result: CreatorResult | undefined): CreatorResourceSnapshot | undefined {
  if (result?.status === "cancelled" || result?.status === "failed") return result.resources;

  return undefined;
}

function printInteractiveFailure(outcome: CreatorInteractiveOutcome): void {
  if (outcome.status === "failed") {
    const resultMessage = outcome.result?.status === "failed" ? outcome.result.message : undefined;
    const failure =
      outcome.error !== undefined ? outcome.error : (resultMessage ?? "Creator operation failed.");

    console.error(errorMessage(failure));
  } else if (outcome.status === "cancelled") {
    console.error("Creation cancelled.");
  }

  if (outcome.result?.status === "cancelled" || outcome.result?.status === "failed") {
    printCleanup(outcome.result.cleanup);
  }

  const resources = resultResources(outcome.result) ?? outcome.stop?.resources;

  if (resources !== undefined) printPendingResources(resources);

  for (const failure of outcome.cleanupFailures) {
    console.error(`Creator cleanup observation: ${errorMessage(failure)}`);
  }
}

function observePendingOperation(
  operation: CreatorOperation,
  alreadyReportedResult: CreatorResult | undefined,
  retirementMessage = "Creator operation resources retired after the command outcome was reported.",
): void {
  const retainedOperation = operation;

  void (async () => {
    await Promise.allSettled([retainedOperation.result, retainedOperation.retired]);
    void retainedOperation;
  })();

  void retainedOperation.result.then(
    (result) => {
      if (alreadyReportedResult !== undefined) return;

      if (result.status === "cancelled") {
        console.error(
          "Creator later reported cancellation; the command outcome remains unchanged.",
        );
        printCleanup(result.cleanup);
        printPendingResources(result.resources);
      } else if (result.status === "failed") {
        console.error(`Creator later reported failure: ${result.message}`);
        printCleanup(result.cleanup);
        printPendingResources(result.resources);
      } else {
        console.error(
          "Creator later reported a created project; the command outcome remains unchanged.",
        );
      }
    },
    (error: unknown) => {
      console.error(`Creator result observation failed: ${errorMessage(error)}`);
    },
  );

  void retainedOperation.retired.then(
    () => {
      console.error(retirementMessage);
    },
    (error: unknown) => {
      console.error(`Creator retirement observation failed: ${errorMessage(error)}`);
    },
  );
}

async function runTerminalFree(
  request: CreatorRequest,
  signal: AbortSignal,
  jsonMode: boolean,
): Promise<CreatorCliJsonResult | undefined> {
  if (request.destination.length === 0)
    throw new Error("Destination is required for terminal-free mode.");

  if (signal.aborted) throw signal.reason ?? new Error("Creation cancelled.");

  const plan = resolveCreator(request);
  let operation: CreatorOperation;

  try {
    operation = executeCreator(plan, {
      signal,
      installerOutput: {
        kind: "descriptors",
        stdout: jsonMode ? process.stderr.fd : process.stdout.fd,
        stderr: process.stderr.fd,
      },
      onProgress: (progress) => printProgress(progress, jsonMode),
    });
  } catch (error) {
    if (!jsonMode) throw error;

    const message = errorMessage(error);

    console.error(message);
    process.exitCode = 1;
    return jsonFailureBeforeOperation(plan, message);
  }

  let result: CreatorResult;

  try {
    result = await operation.result;
  } catch (error) {
    if (!jsonMode) throw error;

    const message = errorMessage(error);

    console.error(message);
    process.exitCode = 1;
    const retirement = await retirementSnapshot(operation);

    if (retirement === "incomplete") {
      console.error(
        "Creator retirement is still incomplete; this JSON result is a final snapshot.",
      );
      observePendingOperation(
        operation,
        undefined,
        "Creator operation resources retired after the JSON result snapshot was recorded.",
      );
    }

    return {
      schemaVersion: 1,
      status: "failed",
      projectRoot: plan.projectRoot,
      packageName: plan.packageName,
      message,
      retirement,
    };
  }

  if (result.status === "created") {
    try {
      await operation.retired;
    } catch (error) {
      if (jsonMode) {
        console.error(`Creator operation retirement failed: ${errorMessage(error)}`);
        observePendingOperation(operation, result);
        process.exitCode = 1;

        return {
          ...jsonCreatedResult(result),
          status: "failed",
          message: `Creator operation retirement failed: ${errorMessage(error)}`,
          retirement: "incomplete",
        };
      }

      throw error;
    }

    if (jsonMode) {
      if (result.installation === "skipped") {
        console.error("Dependencies were not installed. Run `bun install`, then `bun run dev`.");
      } else {
        console.error("Dependencies installed. Run `bun run dev` to start the application.");
      }

      process.exitCode = 0;
      return jsonCreatedResult(result);
    }

    if (result.installation === "skipped") {
      console.log("Dependencies were not installed. Run `bun install`, then `bun run dev`.");
    } else {
      console.log("Dependencies installed. Run `bun run dev` to start the application.");
    }

    return undefined;
  }

  if (result.status === "cancelled") {
    console.error("Creation cancelled.");
    printCleanup(result.cleanup);
    printPendingResources(result.resources);
    process.exitCode = signalExitCode(signal);

    if (jsonMode) {
      const retirement = await retirementSnapshot(operation);

      if (retirement === "incomplete") {
        console.error(
          "Creator retirement is still incomplete; this JSON result is a final snapshot.",
        );
        observePendingOperation(
          operation,
          result,
          "Creator operation resources retired after the JSON result snapshot was recorded.",
        );
      }

      return jsonUnsuccessfulResult(result, retirement, plan);
    }

    observePendingOperation(operation, result);
    return undefined;
  }

  console.error(result.message);
  printCleanup(result.cleanup);
  printPendingResources(result.resources);
  process.exitCode = 1;

  if (jsonMode) {
    const retirement = await retirementSnapshot(operation);

    if (retirement === "incomplete") {
      console.error(
        "Creator retirement is still incomplete; this JSON result is a final snapshot.",
      );
      observePendingOperation(
        operation,
        result,
        "Creator operation resources retired after the JSON result snapshot was recorded.",
      );
    }

    return jsonUnsuccessfulResult(result, retirement, plan);
  }

  observePendingOperation(operation, result);
  return undefined;
}

async function runInteractive(request: CreatorRequest, input: CreatorCliMainInput): Promise<void> {
  if (
    input.stdin.isTTY !== true ||
    typeof input.stdin.setRawMode !== "function" ||
    input.stdout.isTTY !== true ||
    input.stdin.destroyed === true ||
    input.stdout.destroyed === true ||
    input.stdout.writable === false
  ) {
    throw new Error("Interactive mode requires usable stdin and stdout terminal streams.");
  }

  if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

  const { runCreatorInteractive } = await import("./creator-ui.js");
  const outcome = await runCreatorInteractive({
    request,
    signal: input.signal,
    stdin: input.stdin,
    stdout: input.stdout,
  });

  if (outcome.status === "created") {
    const result = outcome.result;

    if (result?.status !== "created") {
      throw new Error("The interactive Creator completed without a created result.");
    }

    printProgress({
      kind: "created",
      packageName: result.packageName,
      projectRoot: result.projectRoot,
    });

    if (result.installation === "skipped") {
      console.log("Dependencies were not installed. Run `bun install`, then `bun run dev`.");
    } else {
      console.log("Dependencies installed. Run `bun run dev` to start the application.");
    }

    for (const failure of outcome.cleanupFailures) {
      console.error(`Creator cleanup observation: ${errorMessage(failure)}`);
      process.exitCode = 1;
    }

    return;
  }

  printInteractiveFailure(outcome);

  if (outcome.operation !== undefined) {
    console.error(
      "Creator operation cleanup is still pending; live resource state is retained below.",
    );
    observePendingOperation(outcome.operation, outcome.result);
  }

  if (outcome.status === "cancelled") process.exitCode = signalExitCode(input.signal);
  else process.exitCode = 1;
}

/** Invoke the admitted Creator command once with the neutral entry's parsed mode and signal. */
export async function runCreatorMain(
  input: CreatorCliMainInput,
): Promise<CreatorCliJsonResult | void> {
  if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

  if (input.json && input.mode !== "terminal-free") {
    throw new Error("JSON output requires terminal-free Creator mode.");
  }

  if (input.developmentRuntime === "deployment") {
    throw new Error('The deployment runtime is unavailable for this starter. Choose "bun".');
  }

  if (input.developmentRuntime !== "bun") {
    throw new TypeError('Creator development runtime must be "bun" or "deployment".');
  }

  let jsonResult: CreatorCliJsonResult | undefined;

  const command = defineCommand({
    meta: { name: "create-hesperia", description: "Create a Hesperia application" },
    args: {
      destination: {
        type: "positional",
        required: false,
        description: "Application destination",
      },
      host: { type: "string", description: "Host integration: elysia or none" },
      developmentRuntime: {
        type: "string",
        default: "bun",
        description: "Development runtime for the generated application",
      },
      install: {
        type: "boolean",
        default: true,
        description: "Install dependencies after creating the application",
      },
      interactive: {
        type: "boolean",
        description: "Open the interactive creator",
      },
      json: {
        type: "boolean",
        default: false,
        description: "Write one final result object to stdout",
      },
    },
    run: async ({ args }) => {
      if (
        args.destination !== input.destination ||
        args.host !== input.hostIntegration ||
        args.developmentRuntime !== input.developmentRuntime ||
        args.install !== input.install ||
        args.interactive !== input.interactivePreference ||
        (args.json ?? false) !== input.json
      ) {
        throw new Error(
          "Creator arguments changed between neutral admission and command dispatch.",
        );
      }

      if (input.signal.aborted) throw input.signal.reason ?? new Error("Creation cancelled.");

      const request: CreatorRequest = Object.freeze({
        destination: input.destination ?? "",
        hostIntegration: input.hostIntegration ?? "elysia",
        developmentRuntime: input.developmentRuntime,
        install: input.install,
      });

      if (input.mode === "interactive") {
        await runInteractive(request, input);
      } else {
        jsonResult = await runTerminalFree(request, input.signal, input.json);
      }
    },
  });

  await runCommand(command, { rawArgs: [...input.rawArgs] });

  if (input.json) {
    if (jsonResult === undefined) {
      throw new Error("The Creator command completed without its final JSON result.");
    }

    return jsonResult;
  }

  return undefined;
}
