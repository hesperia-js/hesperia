import { defineCommand, runCommand } from "citty";
import { checkApplication } from "./check.ts";
import { validateCommandArguments } from "./cli-arguments.ts";
import { prepareBuild, ProjectError, writeBuild } from "./project.ts";
import { devProject, previewProject, type ProjectServer } from "./server.ts";

function reportInstalledWorkerdBuildPhase(
  phase: "prepare-entered" | "prepare-returned" | "write-entered" | "write-returned",
): void {
  try {
    console.error(
      `HESPERIA_WORKERD_BUILD_R40_V1 ${phase} ${process.pid} ${Math.trunc(performance.now())}`,
    );
  } catch {
    // A failed observation must preserve the build outcome.
  }
}

function reportDiagnostics(items: readonly { filename?: string; code: string; message: string }[]) {
  for (const item of items) {
    const prefix = item.filename === undefined ? "" : `${item.filename}: `;

    console.error(`${prefix}${item.code}: ${item.message}`);
  }
}

function reportFailure(error: unknown): void {
  if (error instanceof AggregateError) {
    for (const nested of error.errors) reportFailure(nested);

    return;
  }

  console.error(error instanceof Error ? error.message : String(error));

  if (error instanceof ProjectError) reportDiagnostics(error.diagnostics);
}

function combineFailures(failures: readonly unknown[], message: string): unknown {
  if (failures.length === 1) return failures[0];

  return new AggregateError(failures, message);
}

async function startAndServe(
  name: string,
  createServer: () => Promise<ProjectServer>,
): Promise<void> {
  let server: ProjectServer | undefined;
  let closePromise: Promise<void> | undefined;
  let requestedSignal: NodeJS.Signals | undefined;
  let resolveSignal!: () => void;
  let signalCloseError: unknown;
  let signalCloseFailed = false;
  const failures: unknown[] = [];
  const signalClosed = new Promise<void>((resolve) => {
    resolveSignal = resolve;
  });

  const closeOnce = (): Promise<void> => {
    if (!closePromise) closePromise = Promise.resolve().then(() => server!.close());

    return closePromise;
  };

  const closeForSignal = (): void => {
    if (signalClosedSettled) return;
    signalClosedSettled = true;
    void closeOnce().then(
      () => resolveSignal(),
      (error: unknown) => {
        signalCloseFailed = true;
        signalCloseError = error;
        resolveSignal();
      },
    );
  };

  let signalClosedSettled = false;
  const onInterrupt = () => {
    if (requestedSignal) return;
    requestedSignal = "SIGINT";
    if (server) closeForSignal();
  };
  const onTerminate = () => {
    if (requestedSignal) return;
    requestedSignal = "SIGTERM";
    if (server) closeForSignal();
  };

  try {
    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onTerminate);
    server = await createServer();

    if (requestedSignal) closeForSignal();
    else console.log(`Hesperia ${name}: ${server.url}`);

    await signalClosed;
    if (signalCloseFailed) failures.push(signalCloseError);
  } catch (error) {
    failures.push(error);
  } finally {
    if (server) {
      try {
        await closeOnce();
      } catch (error) {
        if (!failures.includes(error)) failures.push(error);
      }
    }

    try {
      process.removeListener("SIGINT", onInterrupt);
    } catch (error) {
      failures.push(error);
    }

    try {
      process.removeListener("SIGTERM", onTerminate);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length) throw combineFailures(failures, `Hesperia ${name} server lifecycle failed`);
}

const commands = defineCommand({
  meta: { name: "hesperia", description: "Hesperia application tools" },
  subCommands: {
    init: defineCommand({
      meta: { description: "Preview a completed browser build" },
      run: async () => startAndServe("init", () => previewProject(process.cwd())),
    }),
    check: defineCommand({
      meta: { description: "Check the current application" },
      args: {
        fix: { type: "boolean", description: "Apply configured fixes and recheck" },
      },
      run: async ({ args }) => {
        const result = await checkApplication(process.cwd(), {
          fix: args.fix === true,

          report(report) {
            if (report.kind === "diagnostics") reportDiagnostics(report.items);
            else if (report.kind === "tool") console.log(report.message);
            else console.error(report.message);
          },
        });

        if (result.failed) process.exitCode = 1;
        else console.log("Hesperia checking passed");
      },
    }),
    build: defineCommand({
      meta: { description: "Build the current browser application" },
      run: async () => {
        const root = process.cwd();
        const reportPhase =
          process.env.HESPERIA_INSTALLED_WORKERD_BUILD_TRACE === "r40-v1"
            ? reportInstalledWorkerdBuildPhase
            : undefined;

        reportPhase?.("prepare-entered");
        const prepared = await prepareBuild(root);

        reportPhase?.("prepare-returned");
        reportDiagnostics(prepared.diagnostics);

        reportPhase?.("write-entered");
        const output = await writeBuild(root, prepared);

        reportPhase?.("write-returned");
        console.log(`Built browser application in ${output}`);
      },
    }),
    dev: defineCommand({
      meta: { description: "Run the development server" },
      args: {
        port: { type: "string", description: "Development server port", valueHint: "number" },
      },
      run: async ({ args }) => {
        const port = args.port === undefined ? undefined : Number(args.port);

        await startAndServe("dev", () => devProject(process.cwd(), { port }));
      },
    }),
    preview: defineCommand({
      meta: { description: "Serve a completed browser build" },
      args: {
        port: { type: "string", description: "Preview server port", valueHint: "number" },
      },
      run: async ({ args }) => {
        const port = args.port === undefined ? undefined : Number(args.port);

        await startAndServe("preview", () => previewProject(process.cwd(), port));
      },
    }),
  },
});

/**
 * Runs one application-argument list through Citty, awaits its handler, and owns command errors
 * and exit status.
 */
export async function runToolingMain(arguments_: readonly string[]): Promise<void> {
  try {
    validateCommandArguments(arguments_);
    await runCommand(commands, { rawArgs: [...arguments_] });
  } catch (error) {
    reportFailure(error);
    process.exitCode = 1;
  }
}
