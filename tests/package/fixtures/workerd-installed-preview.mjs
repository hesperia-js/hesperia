import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyWorkerdPreviewJourney } from "../../tooling/fixtures/workerd-preview-journey.ts";

function contained(root, path) {
  const relativePath = relative(root, path);

  return (
    relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(".." + sep) && !isAbsolute(relativePath))
  );
}

function selectPlatform(os, cpu) {
  if ((os === "linux" || os === "win32") && cpu === "x64") {
    return {
      name: os === "linux" ? "@cloudflare/workerd-linux-64" : "@cloudflare/workerd-windows-64",
      os,
      binary: os === "linux" ? "workerd" : "workerd.exe",
    };
  }

  throw new Error("No installed Workerd package is selected for " + os + "/" + cpu);
}

function singleton(values, expected) {
  return Array.isArray(values) && values.length === 1 && values[0] === expected;
}

async function fileDigest(path) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(path)) hash.update(chunk);

  return hash.digest("hex");
}

function missing(error) {
  return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

async function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid preview process ID");

  let source;

  try {
    source = await readFile(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    if (missing(error)) return undefined;

    throw error;
  }

  const nameEnd = source.lastIndexOf(") ");
  const fields = source
    .slice(nameEnd + 2)
    .trim()
    .split(/ +/u);
  const parentPid = Number(fields[1]);
  const startTicks = fields[19];

  if (
    !source.startsWith(`${pid} (`) ||
    nameEnd < 0 ||
    !/^[A-Z]$/u.test(fields[0] ?? "") ||
    !Number.isSafeInteger(parentPid) ||
    parentPid < 0 ||
    !startTicks ||
    !/^[0-9]+$/u.test(startTicks)
  )
    throw new Error(`Invalid process generation for PID ${pid}`);

  return { pid, parentPid, startTicks };
}

async function assertGeneration({ pid, parentPid, startTicks }) {
  const actual = await processIdentity(pid);

  if (!actual || actual.parentPid !== parentPid || actual.startTicks !== startTicks)
    throw new Error(`The installed preview process generation changed for PID ${pid}`);
}

async function exactCommand(identity, executable, argv, cwd) {
  const { pid } = identity;
  const proc = `/proc/${pid}`;
  const [actualExecutable, actualCwd, command] = await Promise.all([
    readlink(join(proc, "exe")),
    readlink(join(proc, "cwd")),
    readFile(join(proc, "cmdline")),
  ]);
  const expectedCommand = Buffer.from(argv.join("\0") + "\0");

  if (actualExecutable !== executable || actualCwd !== cwd || !command.equals(expectedCommand))
    throw new Error(`Installed preview executable, cwd, or argv changed for PID ${pid}`);

  await assertGeneration(identity);
}

async function directWorkerdChild(cli) {
  const taskRoot = `/proc/${cli.pid}/task`;
  const tasks = await readdir(taskRoot);
  const children = new Set();

  for (const task of tasks) {
    let ids;

    try {
      ids = await readFile(join(taskRoot, task, "children"), "utf8");
    } catch (error) {
      if (missing(error)) continue;

      throw error;
    }

    for (const id of ids.trim().split(/ +/u)) {
      if (id) children.add(Number(id));
    }
  }

  await assertGeneration(cli);

  if (children.size !== 1) throw new Error("The ready preview has no unique direct Workerd child");

  const [pid] = children;
  const child = await processIdentity(pid);

  if (!child || child.parentPid !== cli.pid)
    throw new Error("The Workerd child is not owned by the ready preview generation");

  return child;
}

async function installedWorkerdExecutable(requireFromApplication, platformVersion, os, cpu) {
  const selected = selectPlatform(os, cpu);
  const wrapperPath = requireFromApplication.resolve("workerd/package.json");
  const wrapper = JSON.parse(await readFile(wrapperPath, "utf8"));
  const platformPath = createRequire(wrapperPath).resolve(selected.name + "/package.json");
  const platform = JSON.parse(await readFile(platformPath, "utf8"));

  if (
    wrapper.name !== "workerd" ||
    wrapper.version !== platformVersion ||
    wrapper.optionalDependencies?.[selected.name] !== platformVersion ||
    platform.name !== selected.name ||
    platform.version !== platformVersion ||
    !singleton(platform.os, selected.os) ||
    !singleton(platform.cpu, cpu)
  )
    throw new Error(
      "Installed Workerd wrapper or platform differs from the selected " + os + " cohort",
    );

  const executable = join(dirname(await realpath(platformPath)), "bin", selected.binary);

  if ((await realpath(executable)) !== executable || !(await lstat(executable)).isFile())
    throw new Error("The installed Workerd executable is not its original platform file");

  return executable;
}

const registration =
  /^ +\(name = ("(?:[^"\\]|\\.)*"), (esModule|json) = embed "(modules\/[0-9]+\.(?:mjs|json))"\),$/u;

async function readStagedApplication(stage, config, output, inventory) {
  const rows = new Map();
  const moduleFiles = new Set();

  for (const line of (await readFile(config, "utf8")).split("\n")) {
    const result = registration.exec(line);

    if (!result) continue;

    const [, encodedName, kind, filename] = result;
    const name = JSON.parse(encodedName);

    if (rows.has(name) || moduleFiles.has(filename))
      throw new Error("Duplicate module registration in the live Workerd configuration");

    rows.set(name, { kind, filename });
    moduleFiles.add(filename);
  }

  const moduleRoot = join(stage, "modules");
  const files = await readdir(moduleRoot, { withFileTypes: true });

  if (
    (await realpath(moduleRoot)) !== moduleRoot ||
    files.length !== rows.size ||
    files.some((entry) => !entry.isFile() || !moduleFiles.has("modules/" + entry.name))
  )
    throw new Error("Live Workerd registrations do not cover exactly the stage files");

  const verified = [];

  for (const artifact of output.artifacts) {
    const row = rows.get(artifact.moduleName);

    if (artifact.kind === "anchor") {
      if (row) throw new Error("Workerd registered a source-only anchor");

      continue;
    }

    const captured = inventory.serverFiles.get(artifact.artifactPath);

    if (!captured || row?.kind !== artifact.kind)
      throw new Error("Workerd omitted or changed a completed application registration");

    const staged = await readFile(join(stage, row.filename));

    if (!staged.equals(Buffer.from(await captured.arrayBuffer())))
      throw new Error("Workerd staged different bytes for " + artifact.artifactPath);

    verified.push({
      artifactPath: artifact.artifactPath,
      moduleName: artifact.moduleName,
      filename: row.filename,
    });
  }

  const applicationCount = [...rows.keys()].filter((name) =>
    name.startsWith("__hesperia_application__/"),
  ).length;

  if (
    applicationCount !== verified.length ||
    !verified.some((row) => row.artifactPath === output.entry.artifactPath)
  )
    throw new Error(
      "Workerd application registrations lack the completed dispatcher or exact roster",
    );

  return verified;
}

async function absent(path) {
  try {
    await lstat(path);

    return false;
  } catch (error) {
    if (!missing(error)) throw error;

    return true;
  }
}

async function withStopDeadline(promise, signal) {
  signal.throwIfAborted();

  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function inspectInstalledWorkerdPreview({
  applicationRoot,
  installedModuleRoot,
  origin,
}) {
  const application = await realpath(applicationRoot);
  const modules = await realpath(installedModuleRoot);
  const requireFromApplication = createRequire(join(application, "package.json"));
  const cliPath = await realpath(requireFromApplication.resolve("@hesperia/tooling/bin"));
  const hostingPath = await realpath(requireFromApplication.resolve("@hesperia/hosting/internal"));

  if (
    cliPath !== join(modules, "@hesperia/tooling/dist/cli.js") ||
    !contained(join(modules, "@hesperia/hosting/dist"), hostingPath)
  )
    throw new Error("Preview Tooling or Hosting escaped the packed installed graph");

  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.port === "")
    throw new Error("Installed preview has no admitted loopback origin");

  const hosting = await import(pathToFileURL(hostingPath).href);
  const outputRoot = join(application, ".hesperia");
  const captureRoot = join(outputRoot, "build");
  const recordPath = join(captureRoot, "hesperia-build.json");
  const recordSha256 = await fileDigest(recordPath);
  const captured = await hosting.readCompletedBuildDirectory(captureRoot);

  if (
    captured.version !== 4 ||
    captured.control?.kind !== "server" ||
    captured.control.productionTarget.descriptorIdentity !==
      "hesperia.target/workerd-module-worker/1"
  )
    throw new Error("Installed CLI did not publish the expected Workerd V4 server capture");

  const output = await hosting.readWorkerdOutputRecord(
    captured.control,
    captured.inventory.serverFiles,
  );
  const cohort = hosting.WORKERD_OUTPUT_COHORT;
  const platformExecutable = await installedWorkerdExecutable(
    requireFromApplication,
    cohort.platformVersion,
    process.platform,
    process.arch,
  );
  const names = (await readdir(outputRoot, { withFileTypes: true })).filter((entry) =>
    entry.name.startsWith("hesperia-workerd-"),
  );

  if (names.length !== 1 || !names[0].isDirectory())
    throw new Error("Installed preview must own one real Workerd stage");

  const stage = join(outputRoot, names[0].name);
  const config = join(stage, "workerd.capnp");

  if ((await realpath(stage)) !== stage || !(await lstat(config)).isFile())
    throw new Error("Workerd configuration or stage escaped its application root");

  const stageIdentity = await stat(stage, { bigint: true });
  let configSha256;
  let registrations;

  return {
    application,
    cliPath,
    hostingPath,
    outputRoot,
    captureRoot,
    recordPath,
    recordSha256,
    platformExecutable,
    platformVersion: cohort.platformVersion,
    stage,
    stageIdentity,
    config,
    get configSha256() {
      return configSha256;
    },

    async verifyWorker(identity, workerdSha256) {
      if (process.platform !== "linux" || process.arch !== "x64")
        throw new Error("The procfs Workerd process witness requires Linux x64");

      await exactCommand(
        identity,
        platformExecutable,
        [
          platformExecutable,
          "serve",
          "--control-fd=1",
          "--socket-addr=hesperia-http=127.0.0.1:0",
          config,
        ],
        stage,
      );

      const liveExecutable = "/proc/" + identity.pid + "/exe";
      const [liveBinary, platformBinary] = await Promise.all([
        stat(liveExecutable, { bigint: true }),
        stat(platformExecutable, { bigint: true }),
      ]);

      if (
        liveBinary.dev !== platformBinary.dev ||
        liveBinary.ino !== platformBinary.ino ||
        (await fileDigest(liveExecutable)) !== workerdSha256
      )
        throw new Error("Ready Workerd did not execute the pinned platform bytes");

      return this.verifyStage();
    },

    async verifyStage() {
      if (registrations) throw new Error("The original Workerd stage was already verified");

      registrations = await readStagedApplication(stage, config, output, captured.inventory);

      configSha256 = await fileDigest(config);

      const [liveStage, currentConfigDigest, currentRecordDigest] = await Promise.all([
        stat(stage, { bigint: true }),
        fileDigest(config),
        fileDigest(recordPath),
      ]);

      if (
        liveStage.dev !== stageIdentity.dev ||
        liveStage.ino !== stageIdentity.ino ||
        currentConfigDigest !== configSha256 ||
        currentRecordDigest !== recordSha256
      )
        throw new Error(
          "Installed preview capture or live Workerd stage changed during verification",
        );

      return registrations;
    },

    async verifyJourney() {
      if (!registrations) throw new Error("The original Workerd stage has not been verified");

      await verifyWorkerdPreviewJourney(origin, captured.inventory);
    },

    async assertUnchanged() {
      if (!registrations || !configSha256)
        throw new Error("The original Workerd stage has not been verified");

      const [liveStage, currentConfigDigest, currentRecordDigest] = await Promise.all([
        stat(stage, { bigint: true }),
        fileDigest(config),
        fileDigest(recordPath),
      ]);

      if (
        liveStage.dev !== stageIdentity.dev ||
        liveStage.ino !== stageIdentity.ino ||
        currentConfigDigest !== configSha256 ||
        currentRecordDigest !== recordSha256
      )
        throw new Error(
          "Installed preview capture or live Workerd stage changed during the journey",
        );
    },
  };
}

export async function verifyInstalledWorkerdPreview({
  applicationRoot,
  installedModuleRoot,
  preview,
  origin,
  workerdSha256,
  pipesJoined,
  retirementSignal,
}) {
  void pipesJoined.catch(() => undefined);

  let cli;
  let bound;
  let inspection;
  let failure;
  let failed = false;

  try {
    if (process.platform !== "linux" || process.arch !== "x64")
      throw new Error("This Workerd descendant witness requires Linux x64");

    const application = await realpath(applicationRoot);
    const executable = await realpath(process.execPath);
    const originalCli = await processIdentity(preview.pid);

    if (!originalCli || originalCli.parentPid !== process.pid || preview.exitCode !== null)
      throw new Error("The installed preview is not the original live child of this driver");

    const requireFromApplication = createRequire(join(application, "package.json"));
    const expectedCliPath = await realpath(requireFromApplication.resolve("@hesperia/tooling/bin"));

    await exactCommand(
      originalCli,
      executable,
      [process.execPath, expectedCliPath, "preview", "--port", "0"],
      application,
    );
    cli = originalCli;

    inspection = await inspectInstalledWorkerdPreview({
      applicationRoot,
      installedModuleRoot,
      origin,
    });

    if (inspection.application !== application || inspection.cliPath !== expectedCliPath)
      throw new Error("Installed preview identity changed during the shared inspection");

    const child = await directWorkerdChild(cli);
    const registrations = await inspection.verifyWorker(child, workerdSha256);
    const configSha256 = inspection.configSha256;

    await assertGeneration(child);
    await assertGeneration(cli);
    bound = {
      child,
      stage: inspection.stage,
      stageIdentity: inspection.stageIdentity,
      config: inspection.config,
      configSha256,
      registrations,
      platformExecutable: inspection.platformExecutable,
      recordSha256: inspection.recordSha256,
    };

    await inspection.verifyJourney();
    await inspection.assertUnchanged();
    await assertGeneration(child);
  } catch (error) {
    failure = error;
    failed = true;
  }

  try {
    if (cli) {
      await assertGeneration(cli);

      if (preview.exitCode !== null)
        throw new Error("Installed preview exited before its stop request");
    }

    if (preview.exitCode === null && preview.signalCode === null) preview.kill("SIGTERM");

    const [exit, pipes] = await withStopDeadline(
      Promise.allSettled([preview.exited, pipesJoined]),
      retirementSignal,
    );

    if (exit.status === "rejected") {
      if (pipes.status === "rejected")
        throw new AggregateError(
          [exit.reason, pipes.reason],
          "Installed preview exit and pipe collection failed",
        );

      throw exit.reason;
    }

    if (pipes.status === "rejected") throw pipes.reason;

    if (exit.value !== 0 || preview.signalCode !== null)
      throw new Error("Installed preview did not complete its normal shutdown");

    if (!bound) throw new Error("Workerd was never bound to this installed CLI and stage");

    const child = await processIdentity(bound.child.pid);

    if (child?.startTicks === bound.child.startTicks || !(await absent(bound.stage)))
      throw new Error("The original Workerd generation or its live stage was not retired");
  } catch (error) {
    const message =
      "Installed preview retirement remains unproved. Retain the application and stage.";

    if (failed) throw new AggregateError([failure, error], message);

    throw new Error(message, { cause: error });
  }

  if (failed) throw failure;

  return {
    cli,
    workerd: bound.child,
    executable: bound.platformExecutable,
    workerdSha256,
    stage: bound.stage,
    device: String(bound.stageIdentity.dev),
    inode: String(bound.stageIdentity.ino),
    config: bound.config,
    configSha256: bound.configSha256,
    recordSha256: bound.recordSha256,
    registrations: bound.registrations,
  };
}
