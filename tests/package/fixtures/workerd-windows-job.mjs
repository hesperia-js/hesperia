import { randomUUID } from "node:crypto";
import { dlopen, FFIType, ptr } from "bun:ffi";

const { bool, ptr: pointer, u32, i32 } = FFIType;
const previewJobPrefix = "Local\\HesperiaInstalledPreview-";

function openKernel() {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The installed preview Job requires Windows x64");

  return dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [pointer, pointer], returns: pointer },
    OpenJobObjectW: { args: [u32, bool, pointer], returns: pointer },
    SetInformationJobObject: { args: [pointer, i32, pointer, u32], returns: bool },
    QueryInformationJobObject: {
      args: [pointer, i32, pointer, u32, pointer],
      returns: bool,
    },
    AssignProcessToJobObject: { args: [pointer, pointer], returns: bool },
    IsProcessInJob: { args: [pointer, pointer, pointer], returns: bool },
    TerminateJobObject: { args: [pointer, u32], returns: bool },
    OpenProcess: { args: [u32, bool, u32], returns: pointer },
    CloseHandle: { args: [pointer], returns: bool },
    GetLastError: { args: [], returns: u32 },
    SetLastError: { args: [u32], returns: FFIType.void },
  });
}

function win32Error(operation, code) {
  return new Error(operation + " failed with Win32 error " + code);
}

function checked(kernel, result, operation) {
  if (!result) throw win32Error(operation, kernel.GetLastError());

  return result;
}

function closeHandles(library, handles, failures) {
  const { symbols: kernel } = library;

  for (const handle of handles) {
    if (handle && !kernel.CloseHandle(handle))
      failures.push(win32Error("CloseHandle", kernel.GetLastError()));
  }

  try {
    library.close();
  } catch (cause) {
    failures.push(cause);
  }
}

export function openPreviewJob() {
  const name = previewJobPrefix + randomUUID();
  const encodedName = Buffer.from(name + "\0", "utf16le");
  const library = openKernel();
  const { symbols: kernel } = library;
  let job;

  try {
    kernel.SetLastError(0);
    job = kernel.CreateJobObjectW(null, ptr(encodedName));
    const creationError = kernel.GetLastError();

    if (!job || creationError === 183) throw win32Error("CreateJobObjectW", creationError);

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on Windows x64.
    const limits = new Uint8Array(144);

    new DataView(limits.buffer).setUint32(16, 0x2000, true); // KILL_ON_JOB_CLOSE
    checked(
      kernel,
      kernel.SetInformationJobObject(job, 9, ptr(limits), limits.byteLength),
      "SetInformationJobObject",
    );
  } catch (cause) {
    const failures = [cause];

    closeHandles(library, [job], failures);

    if (failures.length > 1) throw new AggregateError(failures, "Preview Job setup failed");
    throw cause;
  }

  return {
    name,
    activeProcesses() {
      // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION on Windows x64.
      const accounting = new Uint8Array(48);

      checked(
        kernel,
        kernel.QueryInformationJobObject(job, 1, ptr(accounting), accounting.byteLength, null),
        "QueryInformationJobObject",
      );

      return new DataView(accounting.buffer).getUint32(40, true);
    },
    terminate() {
      checked(kernel, kernel.TerminateJobObject(job, 1), "TerminateJobObject");
    },
    close() {
      const failures = [];

      closeHandles(library, [job], failures);

      if (failures.length > 0) throw new AggregateError(failures, "Preview Job cleanup failed");
    },
  };
}

export function joinPreviewJob(name) {
  if (
    typeof name !== "string" ||
    !name.startsWith(previewJobPrefix) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(name.slice(previewJobPrefix.length))
  )
    throw new Error("Invalid installed preview Job name");

  const encodedName = Buffer.from(name + "\0", "utf16le");
  const library = openKernel();
  const { symbols: kernel } = library;
  const failures = [];
  let job;
  let ownProcess;

  try {
    // The runner enrolls itself, so a failed launch cannot race a recycled PID.
    job = checked(kernel, kernel.OpenJobObjectW(0x0005, false, ptr(encodedName)), "OpenJobObjectW");
    ownProcess = checked(kernel, kernel.OpenProcess(0x1101, false, process.pid), "OpenProcess");
    checked(kernel, kernel.AssignProcessToJobObject(job, ownProcess), "AssignProcessToJobObject");
    const member = new Uint32Array(1);

    checked(kernel, kernel.IsProcessInJob(ownProcess, job, ptr(member)), "IsProcessInJob");

    if (member[0] !== 1) throw new Error("The runner did not join the Windows preview Job");
  } catch (cause) {
    failures.push(cause);
  } finally {
    closeHandles(library, [ownProcess, job], failures);
  }

  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Preview Job enrollment failed");
}
