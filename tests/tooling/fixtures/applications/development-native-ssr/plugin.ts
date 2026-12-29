import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "@hesperia/tooling";

const observedExitStages = new Set<string>();

async function writeFixtureFile(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;

  await writeFile(temporaryPath, contents);
  await rename(temporaryPath, path);
}

function writeFixtureFileSync(path: string, contents: string): void {
  const temporaryPath = `${path}.${process.pid}.tmp`;

  writeFileSync(temporaryPath, contents);
  renameSync(temporaryPath, path);
}

export const nativeSsrPlugin: Plugin = {
  name: "native-ssr-fixture",

  async analyzeProject(input) {
    const stateFile = join(input.root, "native-ssr-state.ts");
    const stateSource = await readFile(stateFile, "utf8");
    const stateMatch = /revision:\s*"([A-Z]+)",\s*mode:\s*"([a-zA-Z-]+)"/u.exec(stateSource);

    if (!stateMatch)
      throw new Error("The native SSR fixture state module has an unsupported declaration");

    const mode = stateMatch[2];

    if (!mode) throw new Error("The native SSR fixture state module omitted its mode");
    const watch = [{ kind: "file" as const, file: stateFile }];

    if (mode === "fail") {
      const dependencyFile = join(input.root, "native-ssr-new-dependency", "value.txt");
      const dependency = (await readFile(dependencyFile, "utf8")).trim();
      const candidateWatches = [...watch, { kind: "file" as const, file: dependencyFile }];

      if (dependency === "invalid") {
        const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;

        if (!controlDirectory)
          throw new Error("The native SSR fixture process-control directory is missing");

        await writeFixtureFile(
          join(controlDirectory, "dependency-failure-observed"),
          dependencyFile,
        );

        return {
          diagnostics: [
            {
              severity: "error",
              message: "NATIVE_SSR_FIXTURE_DEPENDENCY_FAILURE",
              origin: { filename: dependencyFile },
            },
          ],
          watch: candidateWatches,
        };
      }

      return { watch: candidateWatches };
    }

    const heldStage = /^hold-(B|C|shutdown)$/u.exec(mode)?.[1];

    if (heldStage) {
      const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;

      if (!controlDirectory)
        throw new Error("The native SSR fixture process-control directory is missing");

      const startedPath = join(controlDirectory, `${heldStage}.worker-started.json`);

      if (!existsSync(startedPath)) {
        if (!observedExitStages.has(heldStage)) {
          observedExitStages.add(heldStage);
          process.once("exit", (exitCode) => {
            writeFixtureFileSync(
              join(controlDirectory, `${heldStage}.worker-exit-status.json`),
              JSON.stringify({ pid: process.pid, exitCode }),
            );
          });
        }

        await writeFixtureFile(
          join(controlDirectory, `${heldStage}.worker-launching.json`),
          JSON.stringify({ workerPid: process.pid }),
        );

        const holder = spawn(
          process.execPath,
          [join(input.root, "pipe-holder.ts"), heldStage, String(process.pid), controlDirectory],
          { cwd: input.root, stdio: "inherit" },
        );

        await new Promise<void>((resolve, reject) => {
          holder.once("spawn", () => resolve());
          holder.once("error", reject);
        });

        if (holder.pid === undefined)
          throw new Error(`The native SSR ${heldStage} pipe holder did not receive a process ID`);

        try {
          await writeFixtureFile(
            startedPath,
            JSON.stringify({ pid: holder.pid, workerPid: process.pid }),
          );
        } finally {
          holder.unref();
        }
      }
    }

    return { watch };
  },
};
