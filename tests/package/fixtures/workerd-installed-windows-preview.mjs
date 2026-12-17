import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { inspectInstalledWorkerdPreview } from "./workerd-installed-preview.mjs";
import { joinPreviewJob, openPreviewJob } from "./workerd-windows-job.mjs";

const readiness = /^Hesperia preview: (http:\/\/127\.0\.0\.1:\d+\/)\r?(?=\n)/mu;
const maxOutputBytes = 512 * 1024;
const observerStopMs = 26_000;
const workerCustodyMs = 35_000;
const jobCleanupMs = 10_000;
const previewPassed = "Installed Windows Workerd preview verified";

function within(promise, ms, message) {
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function textCapture(limit = maxOutputBytes) {
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  let done = false;
  let failure;
  let changed = Promise.withResolvers();

  function wake() {
    changed.resolve();
    changed = Promise.withResolvers();
  }

  return {
    append(chunk) {
      length += chunk.byteLength;

      if (length <= limit) text += decoder.decode(chunk, { stream: true });
      else failure ??= new Error("Installed Windows preview output exceeded the fixture bound");

      wake();
    },
    end(cause) {
      failure ??= cause;
      text += decoder.decode();
      done = true;
      wake();
    },
    text() {
      return text;
    },
    verify() {
      if (failure) throw failure;
    },
    async waitFor(select, ms, message) {
      const deadline = performance.now() + ms;

      for (;;) {
        if (failure) throw failure;

        const found = select(text);

        if (found) return found;
        if (done || performance.now() >= deadline) throw new Error(message);

        await within(changed.promise, deadline - performance.now(), message);
      }
    },
  };
}

async function captureStream(stream, capture) {
  const reader = stream.getReader();

  try {
    for (;;) {
      const item = await reader.read();

      if (item.done) {
        capture.end();
        return;
      }

      capture.append(item.value);
    }
  } catch (cause) {
    capture.end(cause);
    throw cause;
  } finally {
    reader.releaseLock();
  }
}

function parseRecords(text) {
  const end = text.lastIndexOf("\n");

  if (end < 0) return [];

  return text
    .slice(0, end)
    .split("\n")
    .map((line) => JSON.parse(line));
}

function waitForPhase(capture, phase, ms) {
  return capture.waitFor(
    (text) =>
      parseRecords(text).find((record) => record.phase === phase || record.phase === "refused"),
    ms,
    "The Windows Workerd observer did not report " + phase,
  );
}

function processIsLive(child) {
  return child.exitCode === null && child.signalCode === null;
}

async function stopExactChild(child, label) {
  if (processIsLive(child)) child.kill();

  await within(child.exited, 5_000, "The original " + label + " did not exit after emergency stop");
}

function startObserver({ pwsh, application, preview, executable, cli, workerPath, workerdSha256 }) {
  const observer = Bun.spawn(
    [
      pwsh,
      "-NoProfile",
      "-NonInteractive",
      "-File",
      resolve(import.meta.dir, "workerd-windows-observer.ps1"),
      "-DriverProcessId",
      String(process.pid),
      "-CliProcessId",
      String(preview.pid),
      "-BunExecutable",
      executable,
      "-CliScript",
      cli,
      "-WorkerExecutable",
      workerPath,
      "-WorkerSha256",
      workerdSha256,
      "-ApplicationDirectory",
      application,
      "-JoinTimeoutMs",
      String(observerStopMs),
    ],
    { cwd: application, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const stdout = textCapture();
  const stderr = textCapture();
  const readers = Promise.allSettled([
    captureStream(observer.stdout, stdout),
    captureStream(observer.stderr, stderr),
  ]);
  const done = Promise.all([observer.exited, readers]);

  void done.catch(() => undefined);
  let inputClosed = false;

  return {
    observer,
    stdout,
    stderr,
    done,
    async send(command) {
      const input = observer.stdin;
      const line = command + "\n";
      const written = await within(
        Promise.resolve(input.write(line)),
        2_000,
        "The observer control pipe did not accept " + command,
      );

      assert.equal(written, line.length);
      await within(Promise.resolve(input.flush()), 2_000, "Observer control did not flush");
    },
    async closeInput() {
      if (inputClosed) return;

      inputClosed = true;
      await within(
        Promise.resolve(observer.stdin.end()),
        2_000,
        "The observer control input did not close",
      );
    },
  };
}

function assertWorkerHeld(record, preview) {
  if (record.phase === "refused") throw new Error(record.reason);

  assert.equal(record.phase, "worker-held");
  assert.equal(record.driverPid, process.pid);
  assert.match(record.driverCreation, /^[1-9]\d*$/u);
  assert.equal(record.cliPid, preview.pid);
  assert.match(record.cliCreation, /^[1-9]\d*$/u);
  assert(
    Number.isInteger(record.workerdPid) && record.workerdPid > 0 && record.workerdPid <= 0xffffffff,
  );
  assert.notEqual(record.workerdPid, process.pid);
  assert.notEqual(record.workerdPid, preview.pid);
  assert.match(record.workerdCreation, /^[1-9]\d*$/u);
}

function assertBound(bound, held, details, workerdSha256) {
  if (bound.phase === "refused") throw new Error(bound.reason);

  assert.equal(bound.phase, "bound");
  assert.equal(bound.driverPid, held.driverPid);
  assert.equal(bound.driverCreation, held.driverCreation);
  assert.equal(bound.cliPid, held.cliPid);
  assert.equal(bound.cliCreation, held.cliCreation);
  assert.equal(bound.workerdPid, held.workerdPid);
  assert.equal(bound.workerdCreation, held.workerdCreation);
  assert.equal(bound.workerdSha256, workerdSha256);
  assert.equal(bound.stage.path.toLowerCase(), details.stage.toLowerCase());
  assert.equal(bound.stage.configPath.toLowerCase(), details.config.toLowerCase());
}

function assertArmed(armed, bound) {
  if (armed.phase === "refused") throw new Error(armed.reason);

  assert.equal(armed.phase, "armed");
  assert.equal(armed.cliPid, bound.cliPid);
  assert.equal(armed.workerdPid, bound.workerdPid);
  assert.equal(armed.workerdCreation, bound.workerdCreation);
  assert.equal(armed.observerDetached, true);
  assert(Number.isInteger(armed.inputMode) && (armed.inputMode & 1) !== 0);
}

function assertRetired(observerResult, observed) {
  const [exitCode, readers] = observerResult;
  const failures = readers.flatMap((reader) =>
    reader.status === "rejected" ? [reader.reason] : [],
  );

  if (failures.length > 0) throw new AggregateError(failures, "Observer output readers failed");

  observed.stdout.verify();
  observed.stderr.verify();
  assert.equal(observed.stderr.text(), "");
  assert.equal(exitCode, 0);
  const records = parseRecords(observed.stdout.text());

  assert.deepEqual(
    records.map((record) => record.phase),
    ["worker-held", "bound", "armed", "observed-retirement"],
  );
  const result = records[3];

  assert.equal(result.workerHeld, true);
  assert.equal(result.armed, true);
  assert.equal(result.cliExited, true);
  assert.equal(result.cliExitCode, 0);
  assert.equal(result.workerdExited, true);
  assert.equal(result.stageObserved, true);
  assert.equal(result.stageAbsent, true);
  assert.equal(result.verificationRefused, false);
}

async function runInstalledWindowsWorkerdPreview({
  application,
  installedModules,
  cli,
  workerdExecutable,
  workerdSha256,
}) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The installed Windows Workerd witness requires Windows x64");

  const shell = Bun.which("pwsh");

  if (!shell) throw new Error("The installed Windows Workerd witness requires PowerShell");

  const pwsh = await realpath(shell);
  const executable = await realpath(process.execPath);
  const workerPath = await realpath(workerdExecutable);
  const consoleOutput = textCapture();
  const terminalExit = Promise.withResolvers();
  const terminal = new Bun.Terminal({
    cols: 160,
    rows: 24,
    data(_terminal, bytes) {
      consoleOutput.append(bytes);
    },
    exit(_terminal, status) {
      consoleOutput.end();
      terminalExit.resolve(status);
    },
  });
  let preview;

  try {
    preview = Bun.spawn([executable, cli, "preview", "--port", "0"], {
      cwd: application,
      terminal,
    });
  } catch (cause) {
    terminal.close();
    throw cause;
  }

  const failures = [];
  let observed;
  let workerCustody;

  try {
    observed = startObserver({
      pwsh,
      application,
      preview,
      executable,
      cli,
      workerPath,
      workerdSha256,
    });
    workerCustody = waitForPhase(observed.stdout, "worker-held", workerCustodyMs).then((record) => {
      assertWorkerHeld(record, preview);

      return record;
    });

    const [ready, held] = await Promise.all([
      consoleOutput.waitFor(
        (text) => readiness.exec(stripVTControlCharacters(text)),
        20_000,
        "The packed Windows preview did not publish a complete readiness URL",
      ),
      workerCustody,
    ]);
    const details = await inspectInstalledWorkerdPreview({
      applicationRoot: application,
      installedModuleRoot: installedModules,
      origin: new URL(ready[1]),
    });

    assert.equal(details.cliPath.toLowerCase(), cli.toLowerCase());
    assert.equal(details.platformExecutable.toLowerCase(), workerPath.toLowerCase());
    assert(processIsLive(preview), "The original Windows CLI did not stay live after readiness");

    const reported = await waitForPhase(observed.stdout, "bound", 25_000);

    assertBound(reported, held, details, workerdSha256);
    const bound = reported;

    await details.verifyStage();
    assert.equal(bound.stage.configSha256, details.configSha256);
    await details.verifyJourney();
    await details.assertUnchanged();
    await observed.send("arm");
    const armed = await waitForPhase(observed.stdout, "armed", 20_000);

    assertArmed(armed, bound);
    assert(processIsLive(preview), "The Windows CLI exited before its graceful shutdown request");
    assert(processIsLive(observed.observer), "The Windows observer exited before shutdown");
    assert.equal(terminal.write("\u0003"), 1, "The private pseudoconsole did not accept Ctrl+C");
    await observed.send("join");
    await observed.closeInput();

    const [status, receipt] = await within(
      Promise.all([preview.exited, observed.done]),
      observerStopMs + 5_000,
      "The original packed CLI and Windows observer did not finish graceful retirement",
    );

    assert.equal(status, 0);
    assert.equal(preview.signalCode, null);
    assert.equal(observed.observer.signalCode, null);
    assertRetired(receipt, observed);
  } catch (cause) {
    failures.push(cause);

    // Keep the original CLI alive during the already bounded initial worker observation.
    try {
      await workerCustody;
    } catch (custodyError) {
      if (custodyError !== cause) failures.push(custodyError);
    }

    try {
      await observed?.closeInput();
    } catch (closeError) {
      failures.push(closeError);
    }

    try {
      await stopExactChild(preview, "preview CLI");
    } catch (stopError) {
      failures.push(stopError);
    }

    if (observed) {
      try {
        await within(
          observed.done,
          observerStopMs + 5_000,
          "The Windows observer did not finish its independent retirement check",
        );
      } catch (observerError) {
        failures.push(observerError);

        try {
          await stopExactChild(observed.observer, "observer");
          await within(observed.done, 3_000, "Stopped observer output did not finish draining");
        } catch (stopError) {
          failures.push(stopError);
        }
      }
    }
  }

  try {
    if (processIsLive(preview)) {
      terminal.unref();
    } else {
      terminal.close();
      assert.equal(
        await within(terminalExit.promise, 3_000, "The dedicated pseudoconsole did not close"),
        0,
      );
      consoleOutput.verify();
    }
  } catch (terminalError) {
    failures.push(terminalError);
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      "Installed Windows Workerd preview failed; retain the application and stage.\n" +
        consoleOutput.text() +
        "\n" +
        (observed?.stdout.text() ?? "") +
        "\n" +
        (observed?.stderr.text() ?? ""),
    );
  }
}

async function waitForEmptyJob(job, deadline) {
  while (job.activeProcesses() > 0) {
    const remaining = deadline - performance.now();

    if (remaining <= 0) throw new Error("Processes remained in the Windows preview Job");

    await Bun.sleep(Math.min(20, remaining));
  }
}

export async function verifyInstalledWindowsWorkerdPreview(input, deadline) {
  const runnerDeadline = deadline - jobCleanupMs;

  assert(runnerDeadline > performance.now(), "No time remains for the Windows preview");

  const job = openPreviewJob();
  const stdout = textCapture();
  const stderr = textCapture(4 * maxOutputBytes);
  const failures = [];
  let runner;
  let done;

  try {
    runner = Bun.spawn([process.execPath, import.meta.path], {
      cwd: input.application,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const readers = Promise.allSettled([
      captureStream(runner.stdout, stdout),
      captureStream(runner.stderr, stderr),
    ]);

    done = Promise.all([runner.exited, readers]);
    void done.catch(() => undefined);

    const payload = JSON.stringify({ jobName: job.name, input });
    const completed = async () => {
      assert.equal(await runner.stdin.write(payload), Buffer.byteLength(payload));
      await runner.stdin.end();

      return done;
    };
    const [exitCode, output] = await within(
      completed(),
      runnerDeadline - performance.now(),
      "The installed Windows preview runner did not finish within the test deadline",
    );

    for (const stream of output) {
      if (stream.status === "rejected") failures.push(stream.reason);
    }

    stdout.verify();
    stderr.verify();
    assert.equal(exitCode, 0, "The installed Windows preview runner failed");
    assert.equal(runner.signalCode, null);
    assert.equal(stdout.text().trim(), previewPassed);

    if (failures.length > 0) throw new Error("The Windows preview runner output did not drain");

    await waitForEmptyJob(job, runnerDeadline);
  } catch (cause) {
    failures.unshift(cause);

    try {
      job.terminate();
    } catch (terminationError) {
      failures.push(terminationError);
    }

    if (runner) {
      try {
        // Enrollment can fail before the runner is in the Job.
        await stopExactChild(runner, "Windows preview runner");
      } catch (runnerError) {
        failures.push(runnerError);
      }
    }

    try {
      await waitForEmptyJob(job, deadline);
    } catch (jobError) {
      failures.push(jobError);
    }

    if (done) {
      try {
        const [, output] = await within(
          done,
          deadline - performance.now(),
          "The stopped Windows preview runner output did not drain",
        );

        for (const stream of output) {
          if (stream.status === "rejected" && !failures.includes(stream.reason))
            failures.push(stream.reason);
        }
      } catch (outputError) {
        failures.push(outputError);
      }
    }
  } finally {
    try {
      job.close();
    } catch (closeError) {
      failures.push(closeError);
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      "Installed Windows Workerd preview failed; retain the application and stage.\n" +
        stdout.text() +
        "\n" +
        stderr.text(),
    );
  }
}

if (import.meta.main) {
  const { jobName, input } = JSON.parse(await Bun.stdin.text());

  joinPreviewJob(jobName);
  await runInstalledWindowsWorkerdPreview(input);
  console.log(previewPassed);
}
