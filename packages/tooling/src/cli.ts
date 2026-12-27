#!/usr/bin/env bun
import { parseCommand, usage } from "./cli-arguments.ts";
import type { ProjectServer } from "./preview.ts";

function reportDiagnostics(items: readonly { filename: string; code: string; message: string }[]) {
  for (const item of items) console.error(`${item.filename}: ${item.code}: ${item.message}`);
}

function serve(name: string, server: ProjectServer): void {
  console.log(`Hesperia ${name}: ${server.url}`);

  const stop = () => {
    void server.close();
  };

  process.once("SIGINT", stop);

  process.once("SIGTERM", stop);
}

function reportFailure(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  const root = process.cwd();

  if (command.name === "help") {
    console.log(usage);
    return;
  }

  if (command.name === "init" || command.name === "preview") {
    const { previewProject } = await import("./preview.ts");
    const port = command.name === "preview" ? command.port : undefined;

    serve(command.name, await previewProject(root, port));
    return;
  }

  const { prepareBuild, ProjectError, writeBuild } = await import("./project.ts");

  try {
    switch (command.name) {
      case "check": {
        const { checkApplication } = await import("./check.ts");
        const result = await checkApplication(root, {
          fix: command.fix,

          report(report) {
            if (report.kind === "diagnostics") reportDiagnostics(report.items);
            else console.error(report.message);
          },
        });

        if (result.failed) process.exitCode = 1;
        else console.log("Hesperia checking passed");

        break;
      }
      case "build":
        console.log(
          `Built browser application in ${await writeBuild(root, await prepareBuild(root))}`,
        );

        break;
      case "dev": {
        const { devProject } = await import("./server.ts");

        serve(command.name, await devProject(root, { port: command.port }));

        break;
      }
    }
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;

    reportFailure(error);
    reportDiagnostics(error.diagnostics);
  }
}

await main().catch(reportFailure);
