import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { access, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createDataApplication, type DataBindingBootstrap } from "hesperia";

const application = createDataApplication();

async function writeControlFile(path: string, contents: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;

  await writeFile(temporaryPath, contents);
  await rename(temporaryPath, path);
}

async function waitForFile(path: string): Promise<void> {
  try {
    await access(path);

    return;
  } catch {}

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      watcher.close();

      if (error === undefined) resolve();
      else reject(error);
    };

    const watcher = watch(dirname(path), () => {
      void access(path).then(
        () => finish(),
        () => undefined,
      );
    });

    watcher.on("error", finish);

    void access(path).then(
      () => finish(),
      () => undefined,
    );
  });
}

export async function dataBindingForRequest(request: Request): Promise<DataBindingBootstrap> {
  const url = new URL(request.url);

  if (url.searchParams.get("native-ssr-hold") === "shutdown") {
    const controlDirectory = process.env.HESPERIA_NATIVE_SSR_CONTROL_DIRECTORY;

    if (!controlDirectory)
      throw new Error("The native SSR fixture process-control directory is missing");

    await writeControlFile(
      join(controlDirectory, "request-started.json"),
      JSON.stringify({ method: request.method, url: url.href }),
    );
    await waitForFile(join(controlDirectory, "request-release"));
    await writeControlFile(join(controlDirectory, "request-returned"), "settled");
  }

  return { application, security: () => ({ kind: "none" }) };
}
