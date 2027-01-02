"""Focused filesystem controls for the Linux editor observer."""

from __future__ import annotations

import contextlib
import errno
import hashlib
from dataclasses import replace
import importlib.util
import io
import json
import os
import pathlib
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock


OBSERVER_PATH = pathlib.Path(__file__).parents[1] / "test-linux.py"
OBSERVER_SPEC = importlib.util.spec_from_file_location("hesperia_linux_observer", OBSERVER_PATH)

if OBSERVER_SPEC is None or OBSERVER_SPEC.loader is None:
    raise RuntimeError(f"Could not load the Linux editor observer at {OBSERVER_PATH}")

observer = importlib.util.module_from_spec(OBSERVER_SPEC)
sys.modules[OBSERVER_SPEC.name] = observer

OBSERVER_SPEC.loader.exec_module(observer)

INSTALLED_ESLINT_PATH = pathlib.Path(__file__).parents[1] / "test-linux-installed-eslint.py"
INSTALLED_ESLINT_SPEC = importlib.util.spec_from_file_location(
    "hesperia_test_linux_installed_eslint", INSTALLED_ESLINT_PATH
)

if INSTALLED_ESLINT_SPEC is None or INSTALLED_ESLINT_SPEC.loader is None:
    raise RuntimeError(f"Could not load the installed Linux ESLint observer at {INSTALLED_ESLINT_PATH}")

installed_eslint = importlib.util.module_from_spec(INSTALLED_ESLINT_SPEC)
sys.modules[INSTALLED_ESLINT_SPEC.name] = installed_eslint
INSTALLED_ESLINT_SPEC.loader.exec_module(installed_eslint)

if hashlib.sha256(OBSERVER_PATH.read_bytes()).hexdigest() != installed_eslint.OBSERVER_SHA256:
    raise RuntimeError("The installed Linux ESLint observer does not pin the tested core observer")


class NodeServiceProcHistoryTests(unittest.TestCase):
    def test_postexec_title_preserves_observed_arguments_and_binds_native_role(self) -> None:
        executable = "/usr/share/code/code"
        native_argv = [
            "/proc/self/exe",
            "--type=utility",
            "--utility-sub-type=node.mojom.NodeService",
            "--user-data-dir=/tmp/editor profile",
        ]
        title = (
            "/usr/share/code/code --type=utility --utility-sub-type=node.mojom.NodeService"
            " --user-data-dir=/tmp/editor profile"
        )
        completion_ns = 1_792_029_363_796_962_000
        transition = {
            "resolvedPath": executable,
            "completionNs": completion_ns,
            "argv": native_argv,
        }

        for observed_argv in ([executable, *native_argv[1:]], [title]):
            with self.subTest(observed_argv=observed_argv):
                generation = observer.Generation(41, 40, 1234, -1, observer.utc_at_ns(completion_ns))
                proc = {
                    "pid": 41,
                    "ppid": 40,
                    "tgid": 41,
                    "startTicks": 1234,
                    "executablePath": executable,
                    "argv": list(observed_argv),
                }

                generation.observe(proc, completion_ns + 1, completion_ns + 2)

                self.assertTrue(generation.qualify_after_exec(transition))

                self.assertTrue(observer.has_node_service_proc_history(generation, executable, transition))

                self.assertEqual(generation.executions[0]["argv"], observed_argv)

                self.assertEqual(generation.current_proc["argv"], observed_argv)

        controls = [
            ("changed title", [title + " --foreign"], native_argv, executable, completion_ns + 1),
            ("truncated title", [title[:-1]], native_argv, executable, completion_ns + 1),
            ("hybrid argv", [title, "--foreign"], native_argv, executable, completion_ns + 1),
            (
                "wrong raw role",
                [title.replace("--type=utility", "--type=renderer")],
                [argument.replace("--type=utility", "--type=renderer") for argument in native_argv],
                executable,
                completion_ns + 1,
            ),
            (
                "wrong raw subtype",
                [title.replace("node.mojom.NodeService", "foreign.Service")],
                [argument.replace("node.mojom.NodeService", "foreign.Service") for argument in native_argv],
                executable,
                completion_ns + 1,
            ),
            ("wrong executable", [title], native_argv, "/usr/share/foreign/code", completion_ns + 1),
            ("preexec sample", [title], native_argv, executable, completion_ns - 1),
            ("sample at exec", [title], native_argv, executable, completion_ns),
        ]

        for label, argv, raw_argv, image_path, observed_ns in controls:
            with self.subTest(control=label):
                generation = observer.Generation(41, 40, 1234, -1, observer.utc_at_ns(completion_ns))
                proc = {
                    "pid": 41,
                    "ppid": 40,
                    "tgid": 41,
                    "startTicks": 1234,
                    "executablePath": image_path,
                    "argv": argv,
                }

                generation.observe(proc, observed_ns, observed_ns + 1)

                self.assertFalse(observer.has_node_service_proc_history(
                    generation, executable, {**transition, "argv": raw_argv}
                ))


class NativeAcknowledgementTests(unittest.TestCase):
    def test_exited_server_acknowledges_complete_image_before_verified_zombie(self) -> None:
        for lifecycle in (
            "retained image", "verified zombie", "repeated verified zombie", "post-reexec verified zombie"
        ):
            with self.subTest(lifecycle=lifecycle):
                self.check_acknowledgement(lifecycle)

    def test_exit_during_image_read_requires_a_matching_sample_and_immediate_exit(self) -> None:
        for lifecycle in ("exit during exe read", "exit during argv read"):
            with self.subTest(lifecycle=lifecycle):
                self.check_acknowledgement(lifecycle)

            for control in ("parent during read", "image during read", "still live", "later exec"):
                with self.subTest(lifecycle=lifecycle, control=control):
                    self.check_acknowledgement(lifecycle, control=control, error="complete /proc sample")

    def test_terminal_acknowledgement_rejects_unproven_or_changed_images(self) -> None:
        controls = (
            ("preexec sample", "complete /proc sample"),
            ("sample at exec", "complete /proc sample"),
            ("sample after terminal", "complete /proc sample"),
            ("sample overlaps leader exit", "complete /proc sample"),
            ("changed generation", "complete /proc sample"),
            ("changed parent", "complete /proc sample"),
            ("changed history argv", "complete /proc sample"),
            ("later history interval", "complete /proc sample"),
            ("later exec", "complete /proc sample"),
            ("pending exec", "pending or missing successful exec"),
            ("incomplete thread closure", "complete /proc sample"),
            ("killed leader", "complete /proc sample"),
            ("nonzero leader", "complete /proc sample"),
            ("nonzero thread", "complete /proc sample"),
            ("killed thread", "complete /proc sample"),
            ("unready pidfd", "complete /proc sample"),
            ("unverified incomplete image", "complete /proc sample"),
            ("incomplete after zombie", "complete /proc sample"),
            ("wrong server role", "role anchors"),
            ("wrong GUI flags", "role anchors"),
            ("exited GUI", "exited before language-server acknowledgement"),
            ("exited host", "exited before language-server acknowledgement"),
            ("changed GUI sample", "Rejected native acknowledgement /proc sample"),
            ("changed host sample", "Rejected native acknowledgement /proc sample"),
            ("wrong executable", "Could not bind one language server"),
            ("wrong argv", "Could not bind one language server"),
        )

        for control, error in controls:
            with self.subTest(control=control):
                self.check_acknowledgement("verified zombie", control=control, error=error)

    def check_acknowledgement(
        self, lifecycle: str, *, control: str | None = None, error: str | None = None
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            code = os.path.realpath(directory / "code")
            server_executable = os.path.realpath(directory / "bun")
            args = observer.argparse.Namespace(
                code_executable=code,
                user_data_dir=directory / "profile",
                extensions_dir=directory / "extensions",
                extension_path=directory / "extension",
                coverage_host_path=directory / "coverage-host.js",
                output=directory,
            )
            gui_argv = [code, *(
                f"--{flag}={value}" for flag, value in (
                    ("user-data-dir", args.user_data_dir),
                    ("extensions-dir", args.extensions_dir),
                    ("extensionDevelopmentPath", args.extension_path),
                    ("extensionTestsPath", args.coverage_host_path),
                )
            )]
            host_argv = [code, "--type=utility", "--utility-sub-type=node.mojom.NodeService"]
            server_argv = [server_executable, "/workspace/packages/language-server/dist/cli.js"]
            base_ns = 1_792_029_360_000_000_000

            def timestamp(offset: int) -> str:
                return f"1792029360.{offset:09d}"

            def exec_line(offset: int, executable: str, argv: list[str]) -> str:
                path = executable.replace("\\", "/")
                return f"{timestamp(offset)} execve({json.dumps(path)}, {json.dumps(argv)}, 0x0) = 0\n"

            traces = {
                41: exec_line(10, code, gui_argv),
                42: exec_line(20, code, host_argv)
                    + f"{timestamp(30)} clone(child_stack=NULL, flags=SIGCHLD) = 43\n",
                43: exec_line(40, server_executable, server_argv)
                    + f"{timestamp(60)} clone(child_stack=NULL, flags=CLONE_VM|CLONE_THREAD) = 44\n"
                    + f"{timestamp(100)} +++ exited with 0 +++\n",
                44: f"{timestamp(110)} +++ exited with 0 +++\n",
            }

            if control == "later exec" or lifecycle == "post-reexec verified zombie":
                traces[43] = traces[43].replace(
                    f"{timestamp(100)}", exec_line(80, server_executable, server_argv) + timestamp(100)
                )
            elif control == "pending exec":
                traces[43] += f'{timestamp(115)} execve("/unknown", ["/unknown"], 0x0 <unfinished ...>\n'
            elif control == "incomplete thread closure":
                traces[44] = ""
            elif control == "killed leader":
                traces[43] = traces[43].replace("exited with 0", "killed by SIGKILL")
            elif control == "nonzero leader":
                traces[43] = traces[43].replace("exited with 0", "exited with 1")
            elif control == "nonzero thread":
                traces[44] = traces[44].replace("exited with 0", "exited with 1")
            elif control == "killed thread":
                traces[44] = traces[44].replace("exited with 0", "killed by SIGKILL")
            elif control == "wrong server role":
                traces[43] = traces[43].replace("/workspace/packages/language-server/dist/cli.js", "/foreign.js")
            elif control == "wrong GUI flags":
                traces[41] = traces[41].replace("--user-data-dir=", "--foreign-dir=")

            for pid, content in traces.items():
                (directory / f"native-process-trace.{pid}").write_text(content, encoding="utf-8")

            generations = {}
            procs = {}

            for pid, parent, executable, argv in (
                (41, 40, code, gui_argv),
                (42, 41, code, host_argv),
                (43, 42, server_executable, server_argv),
            ):
                proc = {
                    "pid": pid, "tgid": pid, "ppid": parent, "startTicks": pid * 100,
                    "executablePath": executable, "argv": argv,
                }
                generation = observer.Generation(pid, parent, pid * 100, pid, observer.utc_at_ns(base_ns))

                started, finished = 50, 55

                if pid == 43:
                    if control == "preexec sample":
                        started, finished = 35, 36
                    elif control == "sample at exec":
                        started, finished = 40, 41
                    elif control == "sample after terminal":
                        started, finished = 111, 115
                    elif control == "sample overlaps leader exit":
                        started, finished = 50, 100

                    if control == "wrong executable":
                        proc["executablePath"] = os.path.realpath(directory / "foreign")
                    elif control == "wrong argv":
                        proc["argv"] = [server_executable, "/foreign.js"]

                generation.observe(proc, base_ns + started, base_ns + finished)

                if pid == 43 and lifecycle == "post-reexec verified zombie":
                    generation.observe(proc, base_ns + 85, base_ns + 90)

                generations[pid] = generation
                procs[pid] = proc

            server_generation = generations[43]

            if control == "unverified incomplete image":
                server_generation.mark_image_incomplete()
            elif lifecycle in ("exit during exe read", "exit during argv read"):
                before = {**procs[43], "state": "R"}
                partial = {k: before[k] for k in ("pid", "ppid", "tgid", "startTicks")}

                if control == "parent during read":
                    partial["ppid"] += 1

                interrupted: observer.CaptureError
                if lifecycle == "exit during exe read":
                    argv = ["foreign"] if control == "image during read" else server_argv
                    interrupted = observer.IncompleteProcExecutable(43, "read", partial, "missing exe", argv=argv)
                else:
                    partial["executablePath"] = "foreign" if control == "image during read" else server_executable
                    partial["argv"] = []
                    interrupted = observer.IncompleteProcArgv(43, "read", partial, "missing argv")

                with mock.patch.object(observer, "read_proc_kernel_identity", return_value=before), mock.patch.object(
                    observer, "sample_proc", side_effect=interrupted
                ) as sample, mock.patch.object(
                    observer, "pidfd_ready", side_effect=lambda fd: sample.called and control != "still live"
                ), mock.patch.object(observer, "utc_now", return_value=observer.utc_at_ns(base_ns + 130)):
                    observer.observe_retained_generation(server_generation)

                self.assertFalse(server_generation.current_image_complete)
                self.assertIsNone(server_generation.current_proc)
            elif lifecycle != "retained image":
                zombie = {**procs[43], "state": "Z"}

                with mock.patch.object(observer, "pidfd_ready", return_value=False), mock.patch.object(
                    observer, "read_proc_kernel_identity", return_value=zombie
                ):
                    for _ in range(2 if lifecycle == "repeated verified zombie" else 1):
                        observer.defer_verified_zombie(server_generation, zombie, procs[43], "acknowledgement control")

                self.assertFalse(server_generation.qualify_after_exec({
                    "completionNs": base_ns + 40, "resolvedPath": server_executable,
                }))

            if control == "changed generation":
                server_generation.start_ticks += 1
            elif control == "changed parent":
                server_generation.ppid += 1
            elif control == "changed history argv":
                server_generation.executions[-1]["argv"] = [*server_argv, "--foreign"]
            elif control == "later history interval":
                server_generation.executions[-1]["observedAt"] = observer.utc_at_ns(base_ns + 85)
            elif control == "incomplete after zombie":
                server_generation.mark_image_incomplete()
            elif control == "changed GUI sample":
                procs[41] = {**procs[41], "startTicks": 99}
            elif control == "changed host sample":
                procs[42] = {**procs[42], "startTicks": 99}

            host = {
                "pid": 42, "ppid": 41, "execPath": code,
                "argv": [code, "/code/resources/app/out/bootstrap-fork.js"],
            }
            server = {
                "pid": 43, "ppid": 42, "execPath": server_executable,
                "argv": server_argv, "ownerId": "server-owner",
            }
            (directory / "language-server-exit.json").write_text(json.dumps({
                "exitCode": 0, "exitedAt": observer.utc_at_ns(base_ns + 90),
            }), encoding="utf-8")

            with mock.patch.object(
                observer, "pidfd_ready", side_effect=lambda fd: (
                    (fd == 43 and control != "unready pidfd")
                    or (fd == 41 and control == "exited GUI")
                    or (fd == 42 and control == "exited host")
                )
            ), mock.patch.object(
                observer, "sample_proc", side_effect=lambda pid: (procs[pid], base_ns + 120, base_ns + 125)
            ), mock.patch.object(observer, "read_tid_groups", return_value={}), mock.patch.object(
                observer, "verify_code_elf", return_value=code
            ), mock.patch.object(observer, "utc_now", return_value=observer.utc_at_ns(base_ns + 130)):
                with self.assertRaisesRegex(observer.CaptureError, error) if error else contextlib.nullcontext():
                    ack = observer.native_ack(
                        args, {"runId": "run", "populationFingerprint": "population"},
                        host, server, generations[41], generations, {}, directory, "native-process-trace",
                    )

            if error:
                return

            self.assertEqual(ack["languageServer"]["procArgv"], server_argv)

            self.assertEqual(ack["languageServer"]["executablePath"], server_executable)

            self.assertEqual(ack["languageServer"]["outcome"], {"kind": "exit", "status": 0})

            self.assertEqual([item["tid"] for item in ack["languageServer"]["threadExits"]], [43, 44])

            self.assertEqual(
                ack["languageServer"]["traceExit"]["completion"]["line"],
                4 if lifecycle == "post-reexec verified zombie" else 3,
            )

            self.assertEqual(
                server_generation.executions[-1]["observedAt"],
                observer.utc_at_ns(base_ns + (85 if lifecycle == "post-reexec verified zombie" else 50)),
            )

            self.assertEqual(ack["languageServer"]["pidfdReadyAt"], observer.utc_at_ns(base_ns + 130))

            self.assertEqual(ack["extensionHost"]["sampleStartedAt"], observer.utc_at_ns(base_ns + 120))

            self.assertEqual(ack["codeGui"]["sampleFinishedAt"], observer.utc_at_ns(base_ns + 125))


class RetainedGenerationTests(unittest.TestCase):
    def test_exit_between_cmdline_and_executable_invalidates_retained_image(self) -> None:
        for changed_generation in (False, True):
            with self.subTest(changed_generation=changed_generation):
                self.check_exit_between_cmdline_and_executable(changed_generation)

    def check_exit_between_cmdline_and_executable(self, changed_generation: bool) -> None:
        process = subprocess.Popen(
            ["/bin/sh", "-c", "printf 'ready\\n'; read release; exit 0"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        pidfd: int | None = None

        try:
            self.assertIsNotNone(process.stdout)

            self.assertTrue(select.select([process.stdout], [], [], 5)[0])

            self.assertEqual(process.stdout.readline(), b"ready\n")

            pid = process.pid
            pidfd = os.pidfd_open(pid, 0)
            proc = observer.parse_proc(pid)
            generation = observer.Generation(
                pid, proc["ppid"], proc["startTicks"], pidfd, observer.utc_now()
            )

            observer.observe_retained_generation(generation)

            self.assertFalse(observer.pidfd_ready(pidfd))

            self.assertIsNotNone(generation.current_proc)

            transition = {
                "completionNs": int(generation.sample_started_ns) - 1,
                "resolvedPath": proc["executablePath"],
            }

            self.assertTrue(generation.qualify_after_exec(transition))
            prior = generation._complete_sample()
            self.assertIsNotNone(prior)

            executions = [dict(image) for image in generation.executions]
            exe_path = pathlib.Path(f"/proc/{pid}/exe")
            cmdline_path = pathlib.Path(f"/proc/{pid}/cmdline")
            original_readlink = os.readlink
            original_read_bytes = pathlib.Path.read_bytes
            cmdline_samples: list[bytes] = []
            executable_errors: list[int | None] = []

            def read_bytes(path: pathlib.Path) -> bytes:
                content = original_read_bytes(path)

                if path == cmdline_path:
                    cmdline_samples.append(content)

                return content

            def readlink(path: str | os.PathLike[str], *args: object, **kwargs: object) -> str:
                if pathlib.Path(path) == exe_path:
                    self.assertEqual(len(cmdline_samples), 1)

                    self.assertTrue(cmdline_samples[0])

                    self.assertFalse(observer.pidfd_ready(pidfd))

                    if changed_generation:
                        generation.start_ticks += 1

                    self.assertIsNotNone(process.stdin)

                    process.stdin.write(b"exit\n")

                    process.stdin.flush()

                    self.assertTrue(select.select([pidfd], [], [], 5)[0])

                try:
                    return original_readlink(path, *args, **kwargs)
                except FileNotFoundError as error:
                    if pathlib.Path(path) == exe_path:
                        executable_errors.append(error.errno)

                    raise

            with (
                mock.patch.object(pathlib.Path, "read_bytes", new=read_bytes),
                mock.patch.object(os, "readlink", side_effect=readlink),
            ):
                if changed_generation:
                    with self.assertRaisesRegex(observer.CaptureError, "generation"):
                        observer.observe_retained_generation(generation)
                else:
                    observer.observe_retained_generation(generation)

            self.assertEqual(executable_errors, [errno.ENOENT])

            self.assertEqual(generation.executions, executions)

            self.assertFalse(generation.current_image_complete)

            self.assertIsNone(generation.current_proc)

            self.assertFalse(generation.qualify_after_exec(transition))

            if changed_generation:
                self.assertIsNone(generation.ready_at)
                self.assertIsNone(generation._terminal_sample)
            else:
                self.assertEqual(generation._terminal_sample, prior)
                self.assertIsNotNone(generation.ready_at)

                self.assertTrue(generation.check_exit())

            self.assertEqual(process.wait(timeout=5), 0)
        finally:
            if process.poll() is None:
                process.kill()

            process.wait(timeout=5)

            for stream in (process.stdin, process.stdout, process.stderr):
                if stream is not None:
                    stream.close()

            if pidfd is not None:
                os.close(pidfd)

    def test_real_exe_loss_during_marked_host_sample_retains_pidfd_generation(self) -> None:
        self.check_real_exe_loss_during_marked_host_sample("eslint-language-server")

    def test_oxlint_marked_host_exe_loss_requires_kernel_and_raw_retirement(self) -> None:
        self.check_real_exe_loss_during_marked_host_sample("oxlint-language-server")

    def test_oxlint_stale_live_recheck_uses_ready_original_pidfd(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            marker = pathlib.Path(temporary) / "host-generation.txt"
            command = [sys.executable, "-c", "import sys; sys.stdin.buffer.read(1)"]

            with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
                self.assertIsNotNone(process.stdin)
                pid = process.pid
                pidfd = os.pidfd_open(pid)
                cmdline = pathlib.Path(f"/proc/{pid}/cmdline")
                original_read = pathlib.Path.read_bytes

                try:
                    proc, started, finished = observer.sample_proc(pid, "fixture live host")
                    generation = observer.Generation(
                        pid, proc["ppid"], proc["startTicks"], pidfd, observer.utc_now()
                    )
                    generation.observe(proc, started, finished)
                    prior = generation._complete_sample()
                    marker.write_text(f"{pid} {generation.start_ticks}\n", encoding="ascii")
                    expected = {
                        "nativeRole": "oxlint-language-server",
                        "hostPidFile": str(marker),
                        "codeExecutable": proc["executablePath"],
                        "codeCliScript": str(pathlib.Path(temporary) / "no-code-cli.js"),
                        "acceptanceDriver": str(pathlib.Path(temporary) / "driver"),
                        "host": str(pathlib.Path(temporary) / "host.js"),
                        "userData": str(pathlib.Path(temporary) / "user-data"),
                        "extensions": str(pathlib.Path(temporary) / "extensions"),
                    }
                    earlier = observer.read_proc_kernel_identity(pid, "fixture live stat", allow_terminal=True)
                    self.assertNotIn(earlier["state"], {"Z", "X", "x"})
                    self.assertFalse(observer.pidfd_ready(pidfd))

                    def release_before_cmdline(path: pathlib.Path) -> bytes:
                        if path == cmdline:
                            process.stdin.write(b"x")
                            process.stdin.flush()
                            self.assertTrue(select.select([pidfd], [], [], 5)[0])
                            self.assertTrue(observer.pidfd_ready(pidfd))

                        return original_read(path)

                    with (
                        mock.patch.object(pathlib.Path, "read_bytes", release_before_cmdline),
                        mock.patch.object(observer, "read_proc_kernel_identity", return_value=earlier),
                        mock.patch.object(installed_eslint, "observation_pids", return_value=[pid]),
                    ):
                        installed_eslint.observe_roles(
                            observer, expected, {pid: generation}, {"extension-host": pid}, {}
                        )

                    self.assertFalse(generation.current_image_complete)
                    self.assertEqual(generation._terminal_sample, prior)
                    self.assertIsNone(generation.installedIncompleteExecutableSample["terminalKernelIdentity"])
                    self.assertEqual(process.wait(timeout=5), 0)
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait(timeout=5)

                    os.close(pidfd)

    def check_real_exe_loss_during_marked_host_sample(self, native_role: str) -> None:
        self.assertTrue(hasattr(os, "pidfd_open"), "the Linux observer owner requires pidfd support")
        oxlint = native_role == "oxlint-language-server"
        strace = shutil.which("strace") if oxlint else None

        if oxlint:
            self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")

        worker_read_fd, worker_release_fd = os.pipe()
        child_script = r'''import ctypes, os, sys
libc = ctypes.CDLL(None)
worker_fd = int(sys.argv[1])
worker_ready_read_fd, worker_ready_write_fd = os.pipe()
THREAD_START = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p)
def worker(_):
    os.write(worker_ready_write_fd, b"r")
    buffer = ctypes.create_string_buffer(1)
    libc.read(worker_fd, buffer, 1)
    return None
THREAD_START_CALLBACK = THREAD_START(worker)
thread = ctypes.c_ulong()
result = libc.pthread_create(ctypes.byref(thread), None, THREAD_START_CALLBACK, None)
if result:
    raise SystemExit(result)
os.read(worker_ready_read_fd, 1)
os.close(worker_ready_read_fd)
os.close(worker_ready_write_fd)
sys.stdout.buffer.write(f"ready {os.getpid()}\n".encode("ascii"))
sys.stdout.buffer.flush()
sys.stdin.buffer.read(1)
libc.pthread_exit(None)
'''
        process: subprocess.Popen[bytes] | None = None
        pidfd: int | None = None
        trace_temp = tempfile.TemporaryDirectory()
        trace_directory = pathlib.Path(trace_temp.name)
        trace_prefix = installed_eslint.TRACE_PREFIX
        worker_read_fd_open = True
        worker_released = False
        leader_exit_requested = False

        def read_kernel_identity(pid: int) -> dict[str, int | str]:
            stat = pathlib.Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
            fields = stat[stat.rfind(")") + 1 :].split()
            status = pathlib.Path(f"/proc/{pid}/status").read_text(encoding="utf-8")
            values = {}

            for line in status.splitlines():
                key, separator, value = line.partition(":")

                if separator:
                    values[key] = value.strip()

            return {
                "pid": pid,
                "state": fields[0],
                "startTicks": int(fields[19]),
                "tgid": int(values["Tgid"]),
                "ppid": int(values["PPid"]),
            }

        command = [sys.executable, "-c", child_script, str(worker_read_fd)]

        if strace is not None:
            wait_for_host = (
                "import subprocess, sys; "
                "subprocess.run(sys.argv[2:], pass_fds=(int(sys.argv[1]),), check=True)"
            )
            command = [
                strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                "-o", str(trace_directory / trace_prefix), "--",
                sys.executable, "-c", wait_for_host, str(worker_read_fd), *command,
            ]

        try:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                pass_fds=(worker_read_fd,),
                start_new_session=oxlint,
            )
            os.close(worker_read_fd)
            worker_read_fd_open = False

            self.assertIsNotNone(process.stdout)
            self.assertTrue(select.select([process.stdout], [], [], 5)[0])
            ready, pid_text = process.stdout.readline().split()
            self.assertEqual(ready, b"ready")
            pid = int(pid_text)

            if not oxlint:
                self.assertEqual(pid, process.pid)

            live_threads = {
                int(entry.name)
                for entry in (pathlib.Path("/proc") / str(pid) / "task").iterdir()
            }
            self.assertTrue(any(tid != pid for tid in live_threads))
            pidfd = os.pidfd_open(pid, 0)
            initial, sample_started_ns, sample_finished_ns = observer.sample_proc(
                pid, "real executable-loss fixture admission"
            )
            self.assertEqual(initial["pid"], pid)
            self.assertEqual(initial["tgid"], pid)
            self.assertGreater(initial["startTicks"], 0)

            generation = observer.Generation(
                pid,
                int(initial["ppid"]),
                int(initial["startTicks"]),
                pidfd,
                observer.utc_now(),
            )
            generation.observe(initial, sample_started_ns, sample_finished_ns)
            transition = {
                "completionNs": sample_started_ns - 1,
                "resolvedPath": initial["executablePath"],
            }
            self.assertTrue(generation.qualify_after_exec(transition))

            with tempfile.TemporaryDirectory() as temporary:
                host_marker = pathlib.Path(temporary) / "host-generation.txt"
                host_marker.write_text(f"{pid} {generation.start_ticks}\n", encoding="ascii")
                expected = {
                    "nativeRole": native_role,
                    "hostPidFile": str(host_marker),
                    "codeExecutable": os.path.realpath(sys.executable),
                    "codeCliScript": str(pathlib.Path(temporary) / "no-code-cli.js"),
                    "acceptanceDriver": str(pathlib.Path(temporary) / "driver"),
                    "host": str(pathlib.Path(temporary) / "host.js"),
                    "userData": str(pathlib.Path(temporary) / "user-data"),
                    "extensions": str(pathlib.Path(temporary) / "extensions"),
                    "languageServerEntry": str(pathlib.Path(temporary) / "language-server.js"),
                    "eslintServerEntry": str(pathlib.Path(temporary) / "eslintServer.js"),
                }

                if oxlint:
                    expected["oxlintNodeExecutable"] = str(pathlib.Path(temporary) / "node")
                    expected["oxlintBin"] = str(pathlib.Path(temporary) / "node_modules/oxlint/bin/oxlint")

                pathlib.Path(expected["languageServerEntry"]).write_bytes(b"fixture entry\n")
                host_generation = (pid, generation.start_ticks)
                roles = {"extension-host": pid}
                generations = {pid: generation}
                exe_path = pathlib.Path("/proc") / str(pid) / "exe"
                original_readlink = os.readlink
                readlink_calls = 0
                readlink_errno: int | None = None
                live_identity_at_readlink: dict[str, int | str] | None = None
                zombie_identity: dict[str, int | str] | None = None

                self.assertEqual(
                    installed_eslint.role_for(initial, expected, host_generation),
                    "extension-host",
                )

                retained_sample = generation._complete_sample()
                self.assertIsNotNone(retained_sample)

                def request_leader_exit() -> None:
                    nonlocal leader_exit_requested, zombie_identity

                    if not leader_exit_requested:
                        self.assertIsNotNone(process.stdin)
                        process.stdin.write(b"x")
                        process.stdin.flush()
                        leader_exit_requested = True

                    deadline = time.monotonic() + 5

                    while True:
                        current = read_kernel_identity(pid)

                        if current["state"] == "Z":
                            break

                        if time.monotonic() >= deadline:
                            self.fail(f"process leader did not become a zombie: {current!r}")

                        time.sleep(0.001)

                    self.assertEqual(
                        {key: current[key] for key in ("pid", "tgid", "startTicks", "ppid")},
                        {key: initial[key] for key in ("pid", "tgid", "startTicks", "ppid")},
                    )
                    self.assertFalse(observer.pidfd_ready(pidfd))
                    zombie_identity = current

                if oxlint:
                    def lose_executable_while_live(path: object, *args: object, **kwargs: object) -> str:
                        if pathlib.Path(path) == exe_path:
                            raise FileNotFoundError(errno.ENOENT, "fixture live executable loss", str(path))

                        return original_readlink(path, *args, **kwargs)

                    with mock.patch.object(os, "readlink", side_effect=lose_executable_while_live):
                        with self.assertRaisesRegex(observer.IncompleteProcExecutable, "fixture live executable loss"):
                            installed_eslint.observe_roles(
                                observer, expected, generations, roles, {}, preferred_pid=pid
                            )

                    self.assertFalse(generation.check_exit())
                    self.assertEqual(generation._complete_sample(), retained_sample)

                    # Repeat the same executable loss after the observer has confirmed
                    # this Host's native stop. Keep the original live pidfd throughout.
                    with mock.patch.object(os, "readlink", side_effect=lose_executable_while_live):
                        installed_eslint.observe_roles(
                            observer, expected, generations, roles, {}, preferred_pid=pid,
                            confirmed_oxlint_host=generation,
                        )

                    self.assertFalse(observer.pidfd_ready(pidfd))
                    self.assertFalse(generation.qualify_after_exec(transition))
                    self.assertEqual(generation._terminal_sample, retained_sample)
                    observation = generation.observedOxlintPostStopRecheck
                    self.assertFalse(observation["originalPidfdReady"])
                    for identity in (observation["kernelIdentity"], observation["secondKernelIdentity"]):
                        for field in ("pid", "tgid", "ppid", "startTicks"):
                            self.assertEqual(identity[field], initial[field])

                    installed_eslint.observe_roles(
                        observer, expected, generations, roles, {}, preferred_pid=pid,
                        confirmed_oxlint_host=generation,
                    )
                    self.assertIsNone(generation.installedIncompleteExecutableSample)
                    self.assertIs(generation.observedOxlintPostStopRecheck, observation)
                    self.assertGreater(generation.sample_started_ns, retained_sample[1])
                    self.assertTrue(generation.qualify_after_exec(transition))
                    retained_sample = generation._complete_sample()
                    self.assertIsNotNone(retained_sample)

                def exit_at_real_executable_readlink(path: object, *args: object, **kwargs: object) -> str:
                    nonlocal readlink_calls, readlink_errno, live_identity_at_readlink

                    if pathlib.Path(path) == exe_path:
                        readlink_calls += 1
                        self.assertEqual(readlink_calls, 1)
                        live_identity_at_readlink = read_kernel_identity(pid)
                        self.assertNotIn(live_identity_at_readlink["state"], {"Z", "X", "x"})
                        request_leader_exit()

                    try:
                        return original_readlink(path, *args, **kwargs)
                    except FileNotFoundError as error:
                        if pathlib.Path(path) == exe_path:
                            readlink_errno = error.errno

                        raise

                with mock.patch.object(os, "readlink", side_effect=exit_at_real_executable_readlink):
                    installed_eslint.observe_roles(
                        observer,
                        expected,
                        generations,
                        roles,
                        {},
                        preferred_pid=pid,
                    )

                self.assertEqual(readlink_calls, 1)
                self.assertEqual(readlink_errno, errno.ENOENT)
                self.assertEqual(live_identity_at_readlink["pid"], pid)
                self.assertEqual(zombie_identity["state"], "Z")
                self.assertFalse(observer.pidfd_ready(pidfd))
                self.assertFalse(generation.current_image_complete)
                self.assertEqual(generation._terminal_sample, retained_sample)
                incomplete = generation.installedIncompleteExecutableSample
                self.assertEqual(incomplete["stage"], "installed ESLint process resample")
                self.assertEqual(
                    incomplete["kernelIdentity"],
                    {key: initial[key] for key in ("pid", "ppid", "tgid", "startTicks")},
                )
                self.assertFalse(generation.qualify_after_exec(transition))

                if oxlint:
                    self.assertEqual(incomplete["terminalKernelIdentity"], zombie_identity)
                    self.assertIsNone(
                        observer.raw_process_group_if_complete(
                            pid, observer.scan_trace(trace_directory, trace_prefix), {}
                        )
                    )

                installed_eslint.observe_roles(
                    observer,
                    expected,
                    generations,
                    roles,
                    {},
                    preferred_pid=pid,
                )
                self.assertEqual(generation.installedZombieSample["identity"]["state"], "Z")
                self.assertFalse(generation.check_exit())

            os.write(worker_release_fd, b"x")
            worker_released = True
            self.assertEqual(process.wait(timeout=5), 0)
            self.assertTrue(observer.pidfd_ready(pidfd))
            self.assertEqual(process.stderr.read(), b"")

            if oxlint:
                trace = observer.scan_trace(trace_directory, trace_prefix, final=True)
                observer.validate_complete_raw_process_tree(trace)
                exec_event = observer.latest_native_exec(pid, trace, {}, generations, expected["codeExecutable"])
                self.assertIsNotNone(exec_event)
                installed_eslint.verify_oxlint_host_terminal_image(observer, generation, exec_event, trace, {})
                members, _ = observer.raw_process_group_closure(pid, trace, {})
                self.assertEqual(members, live_threads)

                incomplete_trace = {**trace, "exits": dict(trace["exits"])}
                worker_tid = next(iter(members - {pid}))
                del incomplete_trace["exits"][worker_tid]

                with self.assertRaisesRegex(observer.CaptureError, "no complete raw leader and thread closure"):
                    installed_eslint.verify_oxlint_host_terminal_image(
                        observer, generation, exec_event, incomplete_trace, {}
                    )

                wrong_parent = replace(generation, ppid=generation.ppid + 1)

                with self.assertRaisesRegex(observer.CaptureError, "no matching raw creator"):
                    installed_eslint.verify_oxlint_host_terminal_image(observer, wrong_parent, exec_event, trace, {})
        finally:
            if process is not None:
                if not leader_exit_requested and process.stdin is not None:
                    with contextlib.suppress(OSError):
                        process.stdin.write(b"x")
                        process.stdin.flush()

                if not worker_released:
                    with contextlib.suppress(OSError):
                        os.write(worker_release_fd, b"x")

                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    if oxlint:
                        with contextlib.suppress(ProcessLookupError):
                            os.killpg(process.pid, signal.SIGKILL)
                    else:
                        process.kill()

                    process.wait(timeout=5)

                for stream in (process.stdin, process.stdout, process.stderr):
                    if stream is not None:
                        stream.close()

            if worker_read_fd_open:
                os.close(worker_read_fd)

            os.close(worker_release_fd)

            if pidfd is not None:
                os.close(pidfd)

            trace_temp.cleanup()

    def test_zombie_leader_invalidates_image_until_pidfd_is_ready(self) -> None:
        for exit_stage in ("before-sample", "after-complete-sample", "after-incomplete-argv"):
            with self.subTest(exit_stage=exit_stage):
                self.check_zombie_leader_invalidates_image_until_pidfd_is_ready(exit_stage)

        self.check_zombie_leader_invalidates_image_until_pidfd_is_ready(
            "before-sample", "hesperia-language-server"
        )

    def check_zombie_leader_invalidates_image_until_pidfd_is_ready(
        self, exit_stage: str, installed_role: str = "extension-host"
    ) -> None:
        worker_read_fd, worker_release_fd = os.pipe()
        child_script = r'''import ctypes, os, sys
libc = ctypes.CDLL(None)
argv_stage = sys.argv[2] == "after-incomplete-argv"
worker_fd = int(sys.argv[1])
if argv_stage:
    stat = open("/proc/self/stat").read()
    fields = stat[stat.rfind(")") + 1:].split()
    page_size = os.sysconf("SC_PAGE_SIZE")
    argv_page = int(fields[45]) // page_size * page_size
THREAD_START = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p)
def worker(_):
    buffer = ctypes.create_string_buffer(1)
    if argv_stage:
        libc.read(worker_fd, buffer, 1)
        if libc.mprotect(ctypes.c_void_p(argv_page), ctypes.c_size_t(page_size), 0):
            os._exit(1)
        sys.stdout.buffer.write(b"argv-empty\n")
        sys.stdout.buffer.flush()
        libc.read(worker_fd, buffer, 1)
        if libc.mprotect(ctypes.c_void_p(argv_page), ctypes.c_size_t(page_size), 3):
            os._exit(1)
        sys.stdout.buffer.write(b"argv-restored\n")
        sys.stdout.buffer.flush()
    libc.read(worker_fd, buffer, 1)
    return None
THREAD_START_CALLBACK = THREAD_START(worker)
thread = ctypes.c_ulong()
result = libc.pthread_create(ctypes.byref(thread), None, THREAD_START_CALLBACK, None)
if result:
    raise SystemExit(result)
sys.stdout.buffer.write(b"ready\n")
sys.stdout.buffer.flush()
sys.stdin.buffer.read(1)
libc.pthread_exit(None)
'''
        process: subprocess.Popen[bytes] | None = None
        pidfd: int | None = None
        child_read_fd_open = True
        argv_protection_requested = False
        argv_restored = False
        fixture_host_generation = None
        fixture_directory = tempfile.TemporaryDirectory()
        language_server_entry = pathlib.Path(fixture_directory.name) / "language-server.js"
        language_server_entry.write_bytes(b"fixture entry\n")

        try:
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    child_script,
                    str(worker_read_fd),
                    exit_stage,
                    str(language_server_entry),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                pass_fds=(worker_read_fd,),
            )

            os.close(worker_read_fd)

            child_read_fd_open = False

            self.assertIsNotNone(process.stdout)

            self.assertTrue(select.select([process.stdout], [], [], 5)[0])

            self.assertEqual(process.stdout.readline(), b"ready\n")

            pid = process.pid
            pidfd = os.pidfd_open(pid, 0)

            def read_kernel_identity() -> dict[str, int | str]:
                stat = pathlib.Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
                fields = stat[stat.rfind(")") + 1 :].split()
                status = pathlib.Path(f"/proc/{pid}/status").read_text(encoding="utf-8")
                values = {}

                for line in status.splitlines():
                    key, separator, value = line.partition(":")

                    if separator:
                        values[key] = value.strip()

                return {
                    "pid": pid,
                    "state": fields[0],
                    "startTicks": int(fields[19]),
                    "tgid": int(values["Tgid"]),
                    "ppid": int(values["PPid"]),
                }

            deadline = time.monotonic() + 5

            while True:
                try:
                    identity = read_kernel_identity()
                    break
                except FileNotFoundError:
                    if time.monotonic() >= deadline:
                        raise

                    time.sleep(0.001)

            self.assertNotIn(identity["state"], {"Z", "X", "x"})

            self.assertEqual(identity["pid"], pid)

            self.assertEqual(identity["tgid"], pid)

            generation = observer.Generation(
                pid,
                int(identity["ppid"]),
                int(identity["startTicks"]),
                pidfd,
                observer.utc_now(),
            )

            observer.observe_retained_generation(generation)

            self.assertIsNotNone(generation.current_proc)

            transition = {
                "completionNs": int(generation.sample_started_ns) - 1,
                "resolvedPath": generation.current_proc["executablePath"],
            }

            self.assertTrue(generation.qualify_after_exec(transition))

            original_sample_proc = observer.sample_proc
            zombie_identities: list[dict[str, int | str]] = []

            def exit_leader() -> None:
                self.assertIsNotNone(process.stdin)

                process.stdin.write(b"x")

                process.stdin.flush()

                zombie_deadline = time.monotonic() + 5

                while True:
                    current = read_kernel_identity()

                    if current["state"] == "Z":
                        break

                    if time.monotonic() >= zombie_deadline:
                        self.fail(f"process leader did not become a zombie: {current!r}")

                    time.sleep(0.001)

                self.assertEqual(
                    {key: current[key] for key in ("pid", "tgid", "startTicks", "ppid")},
                    {key: identity[key] for key in ("pid", "tgid", "startTicks", "ppid")},
                )

                self.assertFalse(observer.pidfd_ready(pidfd))

                zombie_identities.append(current)

            def sample_at_transition(*args: object, **kwargs: object):
                nonlocal argv_protection_requested, argv_restored

                if exit_stage == "before-sample":
                    exit_leader()

                if exit_stage == "after-incomplete-argv":
                    argv_protection_requested = True

                    os.write(worker_release_fd, b"a")

                    self.assertTrue(select.select([process.stdout], [], [], 5)[0])

                    self.assertEqual(process.stdout.readline(), b"argv-empty\n")

                    self.assertEqual(pathlib.Path(f"/proc/{pid}/cmdline").read_bytes(), b"")

                try:
                    sampled = original_sample_proc(*args, **kwargs)
                except observer.IncompleteProcArgv:
                    if exit_stage == "after-incomplete-argv":
                        os.write(worker_release_fd, b"r")

                        self.assertTrue(select.select([process.stdout], [], [], 5)[0])

                        self.assertEqual(process.stdout.readline(), b"argv-restored\n")

                        argv_restored = True

                        exit_leader()

                    raise

                if exit_stage == "after-complete-sample":
                    exit_leader()

                return sampled

            with mock.patch.object(observer, "sample_proc", side_effect=sample_at_transition):
                observer.observe_retained_generation(generation)

            self.assertEqual(zombie_identities[0]["state"], "Z")

            self.assertFalse(generation.qualify_after_exec(transition))

            self.assertFalse(generation.check_exit())

            observer.observe_retained_generation(generation)

            self.assertFalse(generation.qualify_after_exec(transition))

            self.assertFalse(generation.check_exit())

            if exit_stage == "before-sample":
                observed_zombie = observer.ZombieProcSample(
                    pid,
                    "installed role zombie fixture",
                    zombie_identities[0],
                )
                with tempfile.TemporaryDirectory() as temporary:
                    root = pathlib.Path(temporary)
                    host_marker = root / "host-generation.txt"
                    if installed_role == "extension-host":
                        host_pid = pid
                        host_start_ticks = generation.start_ticks
                        host_identity = (host_pid, host_start_ticks)
                        roles = {"extension-host": pid}
                        generations = {pid: generation}
                    else:
                        host_pid = os.getpid()
                        host_proc, host_started_ns, host_finished_ns = observer.sample_proc(
                            host_pid, "installed role zombie fixture marked parent"
                        )
                        host_start_ticks = int(host_proc["startTicks"])
                        host_identity = (host_pid, host_start_ticks)
                        host_pidfd = os.pidfd_open(host_pid, 0)
                        fixture_host_generation = observer.Generation(
                            host_pid,
                            int(host_proc["ppid"]),
                            host_start_ticks,
                            host_pidfd,
                            observer.utc_now(),
                        )
                        fixture_host_generation.observe(
                            host_proc, host_started_ns, host_finished_ns
                        )
                        roles = {
                            "extension-host": host_pid,
                            installed_role: pid,
                        }
                        generations = {
                            pid: generation,
                            host_pid: fixture_host_generation,
                        }

                    host_marker.write_text(f"{host_pid} {host_start_ticks}\n", encoding="ascii")

                    expected_roles = {
                        "hostPidFile": str(host_marker),
                        "codeExecutable": os.path.realpath(sys.executable),
                        "codeCliScript": str(root / "no-code-cli.js"),
                        "acceptanceDriver": str(root / "driver"),
                        "host": str(root / "host.js"),
                        "userData": str(root / "user-data"),
                        "extensions": str(root / "extensions"),
                        "languageServerEntry": str(language_server_entry),
                        "eslintServerEntry": str(root / "eslintServer.js"),
                    }

                    retained_sample = generation._terminal_sample
                    self.assertIsNotNone(retained_sample)

                    self.assertEqual(
                        installed_eslint.role_for(retained_sample[0], expected_roles, host_identity),
                        installed_role,
                    )

                    installed_eslint.observe_roles(
                        observer, expected_roles, generations, roles, {}
                    )
                    self.assertEqual(roles[installed_role], pid)
                    self.assertEqual(generation.installedZombieSample["identity"]["state"], "Z")
                    self.assertIn("priorSampleAt", generation.installedZombieSample)
                    self.assertEqual(generation.installedZombieSample["role"], installed_role)

                    host_marker.write_text(
                        f"{host_pid} {host_start_ticks + 1}\n",
                        encoding="ascii",
                    )

                    with self.assertRaisesRegex(observer.CaptureError, "marked|marker"):
                        installed_eslint.observe_roles(
                            observer, expected_roles, generations, roles, {}
                        )

                    host_marker.write_text(f"{host_pid} {host_start_ticks}\n", encoding="ascii")
                    original_sample_proc = observer.sample_proc

                    def lose_target_proc(target: int, stage: str = "native process observation"):
                        if target == pid:
                            raise FileNotFoundError(
                                errno.ENOENT,
                                "fixture lost /proc/cmdline",
                                f"/proc/{pid}/cmdline",
                            )

                        return original_sample_proc(target, stage)

                    with mock.patch.object(observer, "sample_proc", side_effect=lose_target_proc):
                        with self.assertRaisesRegex(
                            observer.CaptureError,
                            r"FileNotFoundError: \[Errno 2\] fixture lost /proc/cmdline",
                        ):
                            installed_eslint.observe_roles(
                                observer, expected_roles, generations, roles, {}
                            )

                    if installed_role in ("extension-host", "hesperia-language-server"):
                        # Keep the live PIDFD and prior sample while simulating loss of /proc/exe.
                        def lose_executable(target: int, stage: str = "native process observation"):
                            if target == pid:
                                raise observer.IncompleteProcExecutable(
                                    pid,
                                    stage,
                                    {key: zombie_identities[0][key]
                                     for key in ("pid", "tgid", "startTicks", "ppid")},
                                    "fixture executable read returned ENOENT",
                                )

                            return original_sample_proc(target, stage)

                        with mock.patch.object(observer, "sample_proc", side_effect=lose_executable):
                            with mock.patch.object(generation, "_complete_sample", return_value=None), mock.patch.object(
                                generation, "_terminal_sample", None
                            ):
                                with self.assertRaisesRegex(observer.CaptureError, "sample has no prior image"):
                                    installed_eslint.observe_roles(observer, expected_roles, generations, roles, {})

                            wrong_parent_sample = (
                                {**retained_sample[0], "ppid": generation.ppid + 1},
                                *retained_sample[1:],
                            )
                            with mock.patch.object(generation, "_complete_sample", return_value=wrong_parent_sample):
                                with self.assertRaisesRegex(observer.CaptureError, "sample has a mismatched parent"):
                                    installed_eslint.observe_roles(observer, expected_roles, generations, roles, {})
                            installed_eslint.observe_roles(observer, expected_roles, generations, roles, {})

                            self.assertFalse(generation.current_image_complete)
                            self.assertEqual(generation._terminal_sample, retained_sample)
                            self.assertEqual(
                                generation.installedIncompleteExecutableSample["kernelIdentity"]["startTicks"],
                                generation.start_ticks,
                            )

                            if installed_role == "extension-host":
                                host_marker.write_text(f"{host_pid} {host_start_ticks + 1}\n", encoding="ascii")
                                try:
                                    with self.assertRaisesRegex(observer.CaptureError, "matching marked image"):
                                        installed_eslint.observe_roles(observer, expected_roles, generations, roles, {})
                                finally:
                                    host_marker.write_text(f"{host_pid} {host_start_ticks}\n", encoding="ascii")

                            with self.assertRaises(observer.IncompleteProcExecutable):
                                installed_eslint.observe_roles(
                                    observer,
                                    expected_roles,
                                    generations,
                                    {"extension-host": host_pid, "eslint-language-server": pid},
                                    {},
                                )

                        missing_role = {name: role_pid for name, role_pid in roles.items() if role_pid != pid}
                        with self.assertRaisesRegex(observer.CaptureError, "no unique retained role"):
                            installed_eslint.observe_roles(
                                observer, expected_roles, generations, missing_role, {}
                            )

                wrong_generation = observer.ZombieProcSample(
                    pid,
                    "installed role zombie wrong-generation control",
                    {**zombie_identities[0], "startTicks": int(zombie_identities[0]["startTicks"]) + 1},
                )

                with self.assertRaisesRegex(
                    observer.CaptureError,
                    "PID generation changed while its pidfd was retained",
                ):
                    installed_eslint.defer_installed_role_zombie(
                        observer,
                        generation,
                        wrong_generation,
                        "installed role zombie wrong-generation control",
                        installed_role,
                        host_identity,
                        roles,
                        generations,
                    )

                wrong_parent = observer.ZombieProcSample(
                    pid,
                    "installed role zombie wrong-parent control",
                    {**zombie_identities[0], "ppid": int(zombie_identities[0]["ppid"]) + 1},
                )

                with self.assertRaisesRegex(
                    observer.CaptureError,
                    "Retained process parent changed during zombie verification",
                ):
                    installed_eslint.defer_installed_role_zombie(
                        observer,
                        generation,
                        wrong_parent,
                        "installed role zombie wrong-parent control",
                        installed_role,
                        host_identity,
                        roles,
                        generations,
                    )

                missing_image = observer.Generation(
                    generation.pid,
                    generation.ppid,
                    generation.start_ticks,
                    generation.pidfd,
                    generation.attached_at,
                )

                retained_generation = generations[generation.pid]
                generations[generation.pid] = missing_image

                with self.assertRaisesRegex(observer.CaptureError, "without a complete prior image"):
                    installed_eslint.defer_installed_role_zombie(
                        observer,
                        missing_image,
                        observed_zombie,
                        "installed role zombie missing-image control",
                        installed_role,
                        host_identity,
                        roles,
                        generations,
                    )

                generations[generation.pid] = retained_generation

            generation.start_ticks += 1
            with self.assertRaises(observer.CaptureError):
                observer.observe_retained_generation(generation)
            generation.start_ticks = int(identity["startTicks"])

            self.assertFalse(observer.pidfd_ready(pidfd))

            forced_pids: list[int] = []

            observer.terminate_retained_generation(generation, forced_pids)

            self.assertEqual(forced_pids, [pid])

            self.assertTrue(observer.pidfd_ready(pidfd))

            observer.observe_retained_generation(generation)

            self.assertTrue(generation.check_exit())

            self.assertIsNotNone(generation.ready_at)

            self.assertEqual(process.wait(timeout=5), -signal.SIGKILL)

            self.assertFalse(generation.qualify_after_exec(transition))
        finally:
            if fixture_host_generation is not None:
                os.close(fixture_host_generation.pidfd)

            fixture_directory.cleanup()

            if argv_protection_requested and not argv_restored and process is not None and process.poll() is None:
                process.kill()

            if process is not None and process.stdin is not None and process.poll() is None:
                try:
                    process.stdin.write(b"x")

                    process.stdin.flush()
                except OSError:
                    pass

            try:
                os.write(worker_release_fd, b"x")
            except OSError:
                pass

            if child_read_fd_open:
                os.close(worker_read_fd)

            if process is not None and process.poll() is None:
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()

                    process.wait(timeout=5)

            if process is not None:
                for stream in (process.stdin, process.stdout, process.stderr):
                    if stream is not None:
                        stream.close()

            if pidfd is not None:
                os.close(pidfd)

            os.close(worker_release_fd)

    def test_reversed_periodic_sample_discards_stale_image_and_recovers(self) -> None:
        pid = os.getpid()
        proc = observer.parse_proc(pid)
        pidfd = os.pidfd_open(pid, 0)

        self.addCleanup(os.close, pidfd)

        attached_ns = time.time_ns()
        generation = observer.Generation(
            pid,
            proc["ppid"],
            proc["startTicks"],
            pidfd,
            observer.utc_at_ns(attached_ns),
        )
        previous_started_ns = attached_ns + 10_000_000
        previous_finished_ns = previous_started_ns + 2_000_000
        with mock.patch.object(
            observer.time,
            "time_ns",
            side_effect=[previous_started_ns, previous_finished_ns],
        ):
            observer.observe_retained_generation(generation)

        previous_transition = {
            "completionNs": previous_started_ns - 1,
            "resolvedPath": proc["executablePath"],
        }

        self.assertTrue(generation.qualify_after_exec(previous_transition))

        reversed_started_ns = previous_finished_ns + 10_000_000
        reversed_finished_ns = reversed_started_ns - 1_464_301
        with mock.patch.object(
            observer.time,
            "time_ns",
            side_effect=[reversed_started_ns, reversed_finished_ns],
        ):
            observer.observe_retained_generation(generation)

        self.assertFalse(generation.qualify_after_exec(previous_transition))

        recovered_started_ns = reversed_started_ns + 2_000_000
        recovered_finished_ns = recovered_started_ns + 2_000_000
        recovered_transition = {
            "completionNs": recovered_started_ns - 1,
            "resolvedPath": proc["executablePath"],
        }

        self.assertFalse(generation.qualify_after_exec(recovered_transition))

        with mock.patch.object(
            observer.time,
            "time_ns",
            side_effect=[recovered_started_ns, recovered_finished_ns],
        ):
            observer.observe_retained_generation(generation)

        self.assertTrue(generation.qualify_after_exec(recovered_transition))

    def test_retired_hesperia_zombie_preserves_original_marked_host_image(self) -> None:
        import ctypes

        strace = shutil.which("strace")
        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")
        libc = ctypes.CDLL(None, use_errno=True)
        previous_subreaper = ctypes.c_int()
        self.assertEqual(libc.prctl(37, ctypes.byref(previous_subreaper), 0, 0, 0), 0)
        self.assertEqual(libc.prctl(36, 1, 0, 0, 0), 0)

        try:
            with (
                tempfile.TemporaryDirectory() as temporary,
                contextlib.ExitStack() as descriptors,
                contextlib.ExitStack() as gate_writers,
            ):
                root = pathlib.Path(temporary)
                executable = str(pathlib.Path(sys.executable).resolve(strict=True))
                host_script = root / "host.py"
                server_script = root / "server.py"
                marker = root / "host-generation.txt"
                prefix = installed_eslint.TRACE_PREFIX
                host_script.write_text(r'''import os, sys
from pathlib import Path

host_gate, leader_gate, worker_gate = map(int, sys.argv[1:])
server = str(Path(__file__).with_name("server.py"))
child = os.fork()
if child == 0:
    os.execv(sys.executable, [sys.executable, server, str(leader_gate), str(worker_gate)])
os.write(1, f"host {os.getpid()} {child}\n".encode())
os.read(host_gate, 1)
os._exit(0)
''', encoding="utf-8")
                server_script.write_text(r'''import os, sys
import ctypes
import threading

leader_gate, worker_gate = map(int, sys.argv[1:])
ready = threading.Event()

def worker():
    ready.set()
    os.read(worker_gate, 1)
    os._exit(0)

threading.Thread(target=worker, daemon=True).start()
ready.wait()
os.write(1, f"server {os.getpid()}\n".encode())
os.read(leader_gate, 1)
ctypes.CDLL(None).pthread_exit(None)
''', encoding="utf-8")

                def gate() -> tuple[int, int]:
                    read_fd, write_fd = os.pipe()
                    descriptors.callback(os.close, read_fd)
                    gate_writers.callback(os.close, write_fd)
                    return read_fd, write_fd

                host_read, host_release = gate()
                leader_read, leader_release = gate()
                worker_read, worker_release = gate()
                read_fds = (host_read, leader_read, worker_read)
                process = subprocess.Popen(
                    [
                        strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                        "-o", str(root / prefix), "--", executable, str(host_script),
                        *(str(fd) for fd in read_fds),
                    ],
                    cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    bufsize=0, pass_fds=read_fds, start_new_session=True,
                )
                pids = {}
                generations = {}
                roles = {}
                tid_groups = {}

                def record_pid(row: bytes) -> None:
                    role, value, *children = row.decode("ascii").split()
                    self.assertIn(role, ("host", "server"))
                    self.assertNotIn(role, pids)
                    self.assertEqual(len(children), 1 if role == "host" else 0)
                    pids[role] = int(value)
                    if role == "host":
                        pids["spawned_server"] = int(children[0])

                try:
                    self.assertIsNotNone(process.stdout)
                    for _ in range(2):
                        self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                        record_pid(process.stdout.readline())

                    host_pid, server_pid = pids["host"], pids["server"]
                    self.assertEqual(server_pid, pids["spawned_server"])
                    host_proc = observer.read_proc_kernel_identity(host_pid, "fixture original host")
                    host_identity = (host_pid, host_proc["startTicks"])
                    marker.write_text(f"{host_pid} {host_proc['startTicks']}\n", encoding="ascii")
                    expected = {
                        "hostPidFile": str(marker),
                        "codeExecutable": executable,
                        "codeCliScript": str(root / "code-cli.js"),
                        "acceptanceDriver": str(root / "driver"),
                        "host": str(host_script),
                        "userData": str(root / "user-data"),
                        "extensions": str(root / "extensions"),
                        "languageServerEntry": str(server_script),
                        "eslintServerEntry": str(root / "eslintServer.js"),
                    }
                    with mock.patch.object(installed_eslint, "observation_pids", return_value=iter((host_pid, server_pid))):
                        installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)

                    self.assertEqual(roles, {"extension-host": host_pid, "hesperia-language-server": server_pid})
                    host, server = generations[host_pid], generations[server_pid]
                    self.assertEqual(server.ppid, host_pid)
                    prior = server._complete_sample()
                    self.assertIsNotNone(prior)

                    def observe_server() -> None:
                        with mock.patch.object(installed_eslint, "observation_pids", return_value=iter((server_pid,))):
                            installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)

                    os.write(host_release, b"x")
                    self.assertTrue(select.select([host.pidfd], [], [], 5)[0])
                    adopted = observer.read_proc_kernel_identity(server_pid, "fixture live adopted server")
                    self.assertEqual(adopted["ppid"], os.getpid())
                    self.assertFalse(server.check_exit())
                    with self.assertRaisesRegex(observer.CaptureError, "changed parent without supported live evidence"):
                        observe_server()

                    os.write(leader_release, b"x")
                    deadline = time.monotonic() + 5
                    while True:
                        zombie = observer.read_proc_kernel_identity(
                            server_pid, "fixture adopted zombie", allow_zombie=True,
                        )
                        if zombie["state"] == "Z":
                            break
                        if time.monotonic() >= deadline:
                            self.fail(f"server leader did not become a zombie: {zombie!r}")
                        time.sleep(0.001)
                    self.assertEqual(zombie["ppid"], os.getpid())
                    self.assertEqual(zombie["startTicks"], server.start_ticks)
                    self.assertFalse(server.check_exit())

                    marker.write_text(f"{host_pid} {host.start_ticks + 1}\n", encoding="ascii")
                    with self.assertRaisesRegex(observer.CaptureError, "no marked original host parent"):
                        observe_server()
                    marker.write_text(f"{host_pid} {host.start_ticks}\n", encoding="ascii")

                    observe_server()
                    self.assertFalse(server.current_image_complete)
                    self.assertEqual(server._terminal_sample, prior)
                    self.assertEqual([parent["pid"] for parent in server.parents], [host_pid])
                    self.assertEqual(server.parent_transitions, [])
                    self.assertFalse(hasattr(server, "installedZombieSample"))

                    os.write(worker_release, b"x")
                    self.assertEqual(process.wait(timeout=5), 0)
                    trace = observer.scan_trace(root, prefix, final=True)
                    observer.validate_complete_raw_process_tree(trace)
                    host_exec = observer.latest_native_exec(host_pid, trace, tid_groups, generations, executable)
                    server_exec = observer.latest_native_exec(server_pid, trace, tid_groups, generations, executable)
                    self.assertIsNotNone(host_exec)
                    self.assertIsNotNone(server_exec)
                    _, host_terminal_ns = observer.raw_process_group_closure(host_pid, trace, tid_groups)
                    checked_exec = installed_eslint.require_unique_hesperia_exec(
                        observer, trace, str(server_script), host_pid, server_pid,
                        host_exec["completionNs"], host_terminal_ns,
                    )
                    self.assertEqual(server_exec["trace"], checked_exec["trace"])

                    verified = installed_eslint.verify_hesperia_terminal_parent_sample(
                        observer, server, host, host_identity, server_exec, trace, tid_groups,
                    )
                    self.assertEqual(verified["originalHostPid"], host_pid)
                    self.assertEqual(verified["identity"], zombie)
                    self.assertLess(verified["originalHostTerminalNs"], verified["serverTerminalNs"])
                    self.assertTrue(server.check_exit())
                    self.assertEqual(os.waitpid(server_pid, os.WNOHANG), (server_pid, 0))
                finally:
                    gate_writers.close()
                    try:
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            with contextlib.suppress(ProcessLookupError):
                                os.killpg(process.pid, signal.SIGKILL)
                            process.wait(timeout=5)
                    finally:
                        try:
                            cleanup_deadline = time.monotonic() + 5
                            if process.stdout is not None:
                                while True:
                                    remaining = max(0, cleanup_deadline - time.monotonic())
                                    self.assertTrue(
                                        select.select([process.stdout], [], [], remaining)[0],
                                        "owned fixture still held its stdout pipe after closing the gates",
                                    )
                                    row = process.stdout.readline()
                                    if not row:
                                        break
                                    record_pid(row)

                            for pid in dict.fromkeys(pids.get(role) for role in ("host", "spawned_server", "server")):
                                if pid is None:
                                    continue
                                while True:
                                    try:
                                        if os.waitpid(pid, os.WNOHANG)[0] == pid:
                                            break
                                    except ChildProcessError:
                                        try:
                                            if os.getpgid(pid) != process.pid:
                                                break
                                        except ProcessLookupError:
                                            break
                                    if time.monotonic() >= cleanup_deadline:
                                        self.fail(f"owned fixture PID {pid} did not retire after closing the gates")
                                    time.sleep(0.001)
                        finally:
                            if process.stdout is not None:
                                process.stdout.close()
                            for generation in generations.values():
                                os.close(generation.pidfd)
        finally:
            self.assertEqual(libc.prctl(36, previous_subreaper.value, 0, 0, 0), 0)

    def test_parent_change_during_retained_sample_discards_image_and_recovers(self) -> None:
        import ctypes

        self.assertTrue(hasattr(os, "pidfd_open"), "the Linux observer owner requires pidfd support")

        libc = ctypes.CDLL(None, use_errno=True)
        previous_subreaper = ctypes.c_int()

        self.assertEqual(libc.prctl(37, ctypes.byref(previous_subreaper), 0, 0, 0), 0)

        self.assertEqual(libc.prctl(36, 1, 0, 0, 0), 0)

        helper_script = r'''import os, sys
release_fd, child_gate_fd = map(int, sys.argv[1:])
child_pid = os.fork()
if child_pid == 0:
    os.close(release_fd)
    os.close(1)
    os.read(child_gate_fd, 1)
    os._exit(0)
os.close(child_gate_fd)
os.write(1, f"{child_pid}\n".encode())
os.read(release_fd, 1)
os._exit(0)
'''

        try:
            for release_bracket in ("before-sample", "after-sample"):
                with self.subTest(release_bracket=release_bracket):
                    process: subprocess.Popen[bytes] | None = None
                    helper_release_read: int | None = None
                    helper_release_write: int | None = None
                    child_gate_read: int | None = None
                    child_gate_write: int | None = None
                    cleanup_pidfd: int | None = None
                    generation: observer.Generation | None = None
                    child_pid: int | None = None
                    helper_released = False
                    parent_fds: list[int] = []

                    def release_helper_and_wait() -> None:
                        nonlocal helper_release_write, helper_released

                        if process is None:
                            raise AssertionError("fixture helper was not started")

                        if not helper_released:
                            self.assertIsNotNone(helper_release_write)

                            os.write(helper_release_write, b"x")

                            os.close(helper_release_write)

                            parent_fds.remove(helper_release_write)

                            helper_release_write = None
                            helper_released = True

                        self.assertEqual(process.wait(timeout=5), 0)

                    def wait_for_adoption() -> dict[str, int | str]:
                        self.assertIsNotNone(child_pid)

                        deadline = time.monotonic() + 5

                        while True:
                            identity = observer.parse_proc(child_pid)

                            if identity["ppid"] == os.getpid():
                                return identity

                            if time.monotonic() >= deadline:
                                self.fail(f"child did not adopt to the test subreaper: {identity!r}")

                            time.sleep(0.001)

                    try:
                        helper_release_read, helper_release_write = os.pipe()
                        child_gate_read, child_gate_write = os.pipe()

                        parent_fds.extend(
                            (helper_release_read, helper_release_write, child_gate_read, child_gate_write)
                        )

                        process = subprocess.Popen(
                            [
                                sys.executable,
                                "-c",
                                helper_script,
                                str(helper_release_read),
                                str(child_gate_read),
                            ],
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE,
                            pass_fds=(helper_release_read, child_gate_read),
                        )

                        for fd in (helper_release_read, child_gate_read):
                            os.close(fd)

                            parent_fds.remove(fd)

                        helper_release_read = None
                        child_gate_read = None

                        self.assertIsNotNone(process.stdout)

                        self.assertTrue(select.select([process.stdout], [], [], 5)[0])

                        child_pid = int(process.stdout.readline().strip())

                        self.assertGreater(child_pid, 0)

                        helper_pid = process.pid
                        cleanup_pidfd = os.pidfd_open(child_pid, 0)
                        initial_identity = observer.parse_proc(child_pid)

                        self.assertEqual(initial_identity["pid"], child_pid)

                        self.assertEqual(initial_identity["tgid"], child_pid)

                        self.assertGreater(initial_identity["startTicks"], 0)

                        self.assertEqual(initial_identity["ppid"], helper_pid)

                        self.assertFalse(observer.pidfd_ready(cleanup_pidfd))

                        generation = observer.open_generation(child_pid, {})

                        self.assertIsNotNone(generation, "the gated child was not admitted through the real pidfd path")

                        self.assertEqual(generation.ppid, helper_pid)

                        self.assertEqual(generation.start_ticks, initial_identity["startTicks"])

                        self.assertTrue(generation.current_image_complete)

                        self.assertIsNotNone(generation.current_proc)

                        self.assertIsNotNone(generation.sample_started_ns)

                        self.assertIsNotNone(generation.sample_finished_ns)

                        previous_executions = [dict(item) for item in generation.executions]
                        previous_parents = [dict(item) for item in generation.parents]
                        original_sample_proc = observer.sample_proc

                        def sample_across_adoption(*args: object, **kwargs: object):
                            if release_bracket == "before-sample":
                                release_helper_and_wait()

                                wait_for_adoption()

                                return original_sample_proc(*args, **kwargs)

                            genuine_sample = original_sample_proc(*args, **kwargs)

                            release_helper_and_wait()

                            wait_for_adoption()

                            return genuine_sample

                        with mock.patch.object(observer, "sample_proc", side_effect=sample_across_adoption):
                            observer.observe_retained_generation(generation)

                        adopted_identity = wait_for_adoption()

                        self.assertEqual(adopted_identity["pid"], child_pid)

                        self.assertEqual(adopted_identity["tgid"], child_pid)

                        self.assertEqual(adopted_identity["startTicks"], initial_identity["startTicks"])

                        self.assertFalse(observer.pidfd_ready(cleanup_pidfd))

                        self.assertFalse(generation.current_image_complete)

                        self.assertIsNone(generation.current_proc)

                        self.assertIsNone(generation.sample_started_ns)

                        self.assertIsNone(generation.sample_finished_ns)

                        self.assertEqual(generation.executions, previous_executions)

                        self.assertEqual(generation.parents, previous_parents)

                        observer.observe_retained_generation(generation)

                        self.assertFalse(observer.pidfd_ready(cleanup_pidfd))

                        self.assertTrue(generation.current_image_complete)

                        self.assertIsNotNone(generation.current_proc)

                        self.assertIsNotNone(generation.sample_started_ns)

                        self.assertIsNotNone(generation.sample_finished_ns)

                        self.assertLessEqual(generation.sample_started_ns, generation.sample_finished_ns)

                        self.assertEqual(generation.executions, previous_executions)

                        self.assertEqual(generation.parents[:-1], previous_parents)

                        self.assertEqual(generation.parents[-1]["pid"], os.getpid())

                        self.assertEqual(generation.current_proc["pid"], child_pid)

                        self.assertEqual(generation.current_proc["tgid"], child_pid)

                        self.assertEqual(generation.current_proc["startTicks"], initial_identity["startTicks"])
                    finally:
                        try:
                            if process is not None and not helper_released:
                                try:
                                    release_helper_and_wait()
                                except (AssertionError, OSError, subprocess.TimeoutExpired):
                                    if process.poll() is None:
                                        process.kill()

                                        process.wait(timeout=5)

                            if child_gate_write is not None:
                                try:
                                    os.write(child_gate_write, b"x")
                                except OSError:
                                    pass

                                try:
                                    os.close(child_gate_write)
                                except OSError:
                                    pass

                                if child_gate_write in parent_fds:
                                    parent_fds.remove(child_gate_write)

                                child_gate_write = None

                            if process is not None and process.poll() is None:
                                process.kill()

                                process.wait(timeout=5)

                            if child_pid is not None:
                                deadline = time.monotonic() + 5
                                cleanup_signal_sent = False

                                while True:
                                    try:
                                        reaped_pid, _ = os.waitpid(child_pid, os.WNOHANG)
                                    except ChildProcessError:
                                        break

                                    if reaped_pid == child_pid:
                                        break

                                    if time.monotonic() >= deadline:
                                        if cleanup_pidfd is None or cleanup_signal_sent:
                                            raise AssertionError("gated fixture child did not exit during bounded cleanup")

                                        signal.pidfd_send_signal(cleanup_pidfd, signal.SIGKILL)

                                        cleanup_signal_sent = True
                                        deadline = time.monotonic() + 5

                                    time.sleep(0.001)
                        finally:
                            if process is not None:
                                for stream in (process.stdin, process.stdout, process.stderr):
                                    if stream is not None:
                                        stream.close()

                            if generation is not None:
                                os.close(generation.pidfd)

                            if cleanup_pidfd is not None:
                                os.close(cleanup_pidfd)

                            for fd in parent_fds:
                                try:
                                    os.close(fd)
                                except OSError:
                                    pass
        finally:
            self.assertEqual(libc.prctl(36, previous_subreaper.value, 0, 0, 0), 0)

    def test_incomplete_attachment_waits_for_original_traced_exit(self) -> None:
        strace = shutil.which("strace")
        self.assertIsNotNone(strace)

        source = r'''import ctypes, os, sys
pid = os.fork()
if pid:
    os.waitpid(pid, 0)
    raise SystemExit(0)
libc = ctypes.CDLL(None)
worker_fd = int(sys.argv[1])
START = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p)
def worker(_):
    buffer = ctypes.create_string_buffer(1)
    libc.read(worker_fd, buffer, 1)
    return None
callback = START(worker)
thread = ctypes.c_ulong()
if libc.pthread_create(ctypes.byref(thread), None, callback, None):
    os._exit(1)
print(os.getpid(), flush=True)
sys.stdin.buffer.read(1)
libc.pthread_exit(None)
'''
        for exit_stage in ("attachment", "retry", "retry-missing", "second-unverified"):
            with self.subTest(exit_stage=exit_stage), tempfile.TemporaryDirectory() as temporary:
                directory = pathlib.Path(temporary)
                script = directory / "fixture.py"
                script.write_text(source, encoding="utf-8")
                prefix = "native-process-trace"
                worker_read, worker_write = os.pipe()
                process = None
                cleanup_fd = None
                pending: dict[int, observer.PendingTraceGeneration] = {}
                admitted: dict[int, observer.Generation] = {}

                try:
                    process = subprocess.Popen(
                        [strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                         "-o", str(directory / prefix), "--", sys.executable, "-u", str(script), str(worker_read)],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                        pass_fds=(worker_read,),
                    )
                    os.close(worker_read)
                    worker_read = -1
                    self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                    pid = int(process.stdout.readline())
                    cleanup_fd = os.pidfd_open(pid, 0)
                    exe_path = pathlib.Path("/proc") / str(pid) / "exe"
                    original_readlink = os.readlink
                    original_identity = observer.read_proc_kernel_identity
                    released = False
                    executable_reads = 0

                    def missing_executable(path: object, *args: object, **kwargs: object) -> str:
                        nonlocal executable_reads
                        if pathlib.Path(path) == exe_path:
                            executable_reads += 1
                            if exit_stage != "second-unverified" or executable_reads > 1:
                                raise FileNotFoundError(errno.ENOENT, "fixture incomplete executable", str(path))
                        return original_readlink(path, *args, **kwargs)

                    def identity(target: int, stage: str, **kwargs: object) -> dict[str, int | str]:
                        nonlocal released
                        if exit_stage == "second-unverified" and stage == "incomplete second /proc sample pidfd recheck":
                            raise FileNotFoundError(errno.ENOENT, "fixture missing identity")
                        target_stage = (
                            "incomplete argv pidfd attachment" if exit_stage == "attachment"
                            else "pending traced process before full /proc sample"
                        )
                        if target == pid and stage == target_stage and not released:
                            if exit_stage == "retry-missing":
                                released = True
                                raise FileNotFoundError(errno.ENOENT, "fixture missing identity")
                            process.stdin.write(b"x")
                            process.stdin.flush()
                            deadline = time.monotonic() + 5
                            while True:
                                current = original_identity(pid, "fixture zombie", allow_zombie=True)
                                if current["state"] == "Z":
                                    break
                                self.assertLess(time.monotonic(), deadline)
                                time.sleep(0.001)
                            self.assertFalse(observer.pidfd_ready(cleanup_fd))
                            released = True
                        return original_identity(target, stage, **kwargs)

                    with mock.patch.object(os, "readlink", side_effect=missing_executable), mock.patch.object(
                        observer, "read_proc_kernel_identity", side_effect=identity
                    ):
                        if exit_stage == "second-unverified":
                            with self.assertRaisesRegex(observer.CaptureError, "Could not recheck incomplete"):
                                observer.open_generation(pid, pending)
                            self.assertEqual(pending, {})
                            self.assertFalse(observer.pidfd_ready(cleanup_fd))
                            process.stdin.write(b"x")
                            process.stdin.flush()
                            os.write(worker_write, b"x")
                            process.wait(timeout=5)
                            continue
                        self.assertIsNone(observer.open_generation(pid, pending))
                        if exit_stage != "attachment":
                            original_ticks = pending[pid].start_ticks
                            pending[pid].start_ticks += 1
                            with mock.patch.object(observer, "read_proc_kernel_identity", side_effect=original_identity):
                                with self.assertRaisesRegex(observer.CaptureError, "PID generation changed"):
                                    observer.retry_pending_trace_generation(pid, pending, admitted, None)
                            pending[pid].start_ticks = original_ticks
                            self.assertFalse(observer.retry_pending_trace_generation(pid, pending, admitted, None))

                    self.assertTrue(released)
                    attachment = pending[pid]
                    self.assertTrue(attachment.exit_only)
                    self.assertFalse(observer.pidfd_ready(attachment.pidfd))
                    self.assertFalse(observer.retry_pending_trace_generation(pid, pending, admitted, None))
                    self.assertEqual(admitted, {})
                    if exit_stage == "retry-missing":
                        process.stdin.write(b"x")
                        process.stdin.flush()
                    os.write(worker_write, b"x")
                    process.wait(timeout=5)
                    self.assertTrue(observer.pidfd_ready(attachment.pidfd))
                    self.assertFalse(observer.retry_pending_trace_generation(pid, pending, admitted, None))
                    trace = observer.scan_trace(directory, prefix, final=True)
                    incomplete = dict(trace)
                    incomplete["creations"] = {**trace["creations"], pid: []}
                    self.assertFalse(observer.retry_pending_trace_generation(pid, pending, admitted, incomplete))
                    self.assertTrue(observer.retry_pending_trace_generation(pid, pending, admitted, trace))
                    self.assertEqual(admitted, {})
                finally:
                    with contextlib.suppress(OSError):
                        os.write(worker_write, b"x")
                    if process is not None and process.poll() is None:
                        process.kill()
                        process.wait(timeout=5)
                    if process is not None:
                        for stream in (process.stdin, process.stdout):
                            if stream is not None:
                                stream.close()
                    for fd in (worker_read, worker_write, cleanup_fd):
                        if fd is not None and fd >= 0:
                            with contextlib.suppress(OSError):
                                os.close(fd)
                    for attachment in pending.values():
                        with contextlib.suppress(OSError):
                            os.close(attachment.pidfd)

    def test_initial_incomplete_sample_exit_before_pidfd_does_not_admit_generation(self) -> None:
        import errno

        self.assertTrue(hasattr(os, "pidfd_open"), "the Linux observer owner requires pidfd support")

        child_script = r'''import sys
sys.stdout.buffer.write(b"ready\n")
sys.stdout.buffer.flush()
sys.stdin.buffer.read(1)
'''
        process: subprocess.Popen[bytes] | None = None
        cleanup_pidfd: int | None = None

        try:
            process = subprocess.Popen(
                [sys.executable, "-c", child_script],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

            self.assertIsNotNone(process.stdin)

            self.assertIsNotNone(process.stdout)

            self.assertTrue(select.select([process.stdout], [], [], 5)[0])

            self.assertEqual(process.stdout.readline(), b"ready\n")

            pid = process.pid
            cleanup_pidfd = os.pidfd_open(pid, 0)
            initial_proc = observer.parse_proc(pid)
            initial_identity = observer.read_proc_kernel_identity(pid, "incomplete attachment fixture setup")

            self.assertEqual(initial_proc["pid"], pid)

            self.assertEqual(initial_proc["tgid"], pid)

            self.assertGreater(initial_proc["startTicks"], 0)

            self.assertEqual(initial_identity["startTicks"], initial_proc["startTicks"])

            self.assertFalse(observer.pidfd_ready(cleanup_pidfd))

            cmdline_path = pathlib.Path("/proc") / str(pid) / "cmdline"
            exe_path = pathlib.Path("/proc") / str(pid) / "exe"
            original_read_bytes = pathlib.Path.read_bytes
            original_readlink = os.readlink
            original_pidfd_open = os.pidfd_open
            zombie_identities: list[dict[str, int | str]] = []
            cmdline_samples: list[bytes] = []
            exe_readlink_errnos: list[int | None] = []
            pidfd_open_errnos: list[int | None] = []
            reap_result: int | None = None

            def wait_for_cleanup_pidfd_ready() -> None:
                deadline = time.monotonic() + 5

                while not observer.pidfd_ready(cleanup_pidfd):
                    if time.monotonic() >= deadline:
                        self.fail("single-thread fixture pidfd did not become ready for its zombie")

                    time.sleep(0.001)

            def read_bytes(path: pathlib.Path) -> bytes:
                if path == cmdline_path:
                    self.assertIsNotNone(process.stdin)

                    process.stdin.write(b"x")

                    process.stdin.flush()

                    deadline = time.monotonic() + 5

                    while True:
                        identity = observer.read_proc_kernel_identity(
                            pid,
                            "incomplete attachment fixture zombie transition",
                            allow_zombie=True,
                        )

                        if identity["state"] == "Z":
                            zombie_identities.append(identity)

                            break

                        if time.monotonic() >= deadline:
                            self.fail(f"fixture child did not reach a real zombie state: {identity!r}")

                        time.sleep(0.001)

                    wait_for_cleanup_pidfd_ready()

                content = original_read_bytes(path)

                if path == cmdline_path:
                    cmdline_samples.append(content)

                return content

            def readlink(path: str | os.PathLike[str], *args: object, **kwargs: object) -> str:
                try:
                    return original_readlink(path, *args, **kwargs)
                except FileNotFoundError as error:
                    if pathlib.Path(path) == exe_path:
                        exe_readlink_errnos.append(error.errno)

                    raise

            def pidfd_open(target_pid: int, *args: object, **kwargs: object) -> int:
                nonlocal reap_result

                if target_pid == pid:
                    self.assertTrue(zombie_identities)

                    wait_for_cleanup_pidfd_ready()

                    self.assertIsNotNone(process)

                    reap_result = process.wait(timeout=5)

                try:
                    return original_pidfd_open(target_pid, *args, **kwargs)
                except ProcessLookupError as error:
                    if target_pid == pid:
                        pidfd_open_errnos.append(error.errno)

                    raise

            pending: dict[int, observer.PendingTraceGeneration] = {}
            with (
                mock.patch.object(pathlib.Path, "read_bytes", new=read_bytes),
                mock.patch.object(os, "readlink", side_effect=readlink),
                mock.patch.object(os, "pidfd_open", side_effect=pidfd_open),
            ):
                generation = observer.open_generation(pid, pending)

            self.assertIsNone(generation)

            self.assertFalse(pending)

            self.assertEqual(zombie_identities[0]["state"], "Z")

            self.assertEqual(zombie_identities[0]["pid"], pid)

            self.assertEqual(zombie_identities[0]["tgid"], pid)

            self.assertEqual(zombie_identities[0]["startTicks"], initial_proc["startTicks"])

            self.assertEqual(zombie_identities[0]["ppid"], initial_proc["ppid"])

            self.assertIn(b"", cmdline_samples)

            self.assertIn(errno.ENOENT, exe_readlink_errnos)

            self.assertIn(errno.ESRCH, pidfd_open_errnos)

            self.assertEqual(reap_result, 0)

            self.assertTrue(observer.pidfd_ready(cleanup_pidfd))

            self.assertEqual(process.wait(timeout=5), 0)
        finally:
            try:
                if process is not None and process.stdin is not None:
                    try:
                        process.stdin.write(b"x")

                        process.stdin.flush()
                    except OSError:
                        pass

                if process is not None:
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        if cleanup_pidfd is not None:
                            try:
                                signal.pidfd_send_signal(cleanup_pidfd, signal.SIGKILL)
                            except ProcessLookupError:
                                pass
                        else:
                            process.kill()

                        process.wait(timeout=5)
            finally:
                try:
                    if process is not None:
                        for stream in (process.stdin, process.stdout, process.stderr):
                            if stream is not None:
                                try:
                                    stream.close()
                                except BrokenPipeError:
                                    pass
                finally:
                    if cleanup_pidfd is not None:
                        os.close(cleanup_pidfd)

    def test_failure_cleanup_drains_late_traced_children_without_signaling_foreign_generations(self) -> None:
        for authority in (
            "retained-tracer", "changed-generation", "foreign-tracer",
            "exit-only-retained", "exit-only-foreign", "missing-identity-retained", "pending-retained",
        ):
            with self.subTest(authority=authority):
                self.check_failure_cleanup_late_child(authority)

    def test_failure_cleanup_reconciles_terminal_trace_after_supervisor_exits(self) -> None:
        for boundary in (
            "after-scan", "after-attachment", "detached-live-child", "missing-thread-terminal",
            "pending-trace", "changed-exited-tracer", "changed-recorded-parent", "changed-invocation",
            "changed-trace-prefix", "changed-trace-filter", "tracer-ready-before-terminal",
            "completed-exec-after-terminal", "nonmonotonic-record", "unterminated-tail",
        ):
            with self.subTest(boundary=boundary):
                self.check_failure_cleanup_late_child("retained-tracer", boundary=boundary)

    def check_failure_cleanup_late_child(self, authority: str, *, boundary: str | None = None) -> None:
        strace = shutil.which("strace")

        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")

        child_source = r'''import json, os, sys, threading
print(json.dumps({"phase": "parent", "pid": os.getpid()}), flush=True)
sys.stdin.buffer.read(1)
if os.fork() == 0:
    entered = threading.Event()
    release = threading.Event()
    tids = []
    def worker():
        tids.append(threading.get_native_id())
        entered.set()
        release.wait()
    threading.Thread(target=worker).start()
    entered.wait()
    print(json.dumps({"phase": "child", "pid": os.getpid(), "tid": tids[0]}), flush=True)
    release.wait()
else:
    sys.stdin.buffer.read(1)
'''

        if boundary is not None:
            child_source = child_source.replace(
                "    release.wait()\nelse:",
                "    os.read(int(sys.argv[1]), 1)\n    release.set()\nelse:",
            )

        with tempfile.TemporaryDirectory(prefix="hesperia-late-traced-cleanup-") as temporary:
            directory = pathlib.Path(temporary)
            script = directory / "creator.py"

            script.write_text(child_source, encoding="utf-8")

            trace_directory = directory / "trace"

            trace_directory.mkdir()

            prefix = "native-process-trace"
            supervisor: subprocess.Popen[bytes] | None = None
            unrelated: subprocess.Popen[bytes] | None = None
            child_fd: int | None = None
            parent_generation: observer.Generation | None = None
            supervisor_generation: observer.Generation | None = None
            unrelated_generation: observer.Generation | None = None
            generations: dict[int, observer.Generation] = {}
            pending: dict[int, observer.PendingTraceGeneration] = {}
            pending_popen: dict[int, observer.PendingPopenGeneration] = {}
            startup_diagnostics: list[str] = []
            supervisor_ticks: int | None = None
            release_read_fd, release_write_fd = os.pipe() if boundary is not None else (None, None)

            def receive() -> dict[str, object]:
                self.assertIsNotNone(supervisor)

                self.assertIsNotNone(supervisor.stdout)

                self.assertTrue(select.select([supervisor.stdout], [], [], 5)[0])

                return json.loads(supervisor.stdout.readline())

            with (directory / "strace-stderr.log").open("wb") as stderr:
                try:
                    unrelated = subprocess.Popen(
                        [sys.executable, "-c", "import sys; print('ready', flush=True); sys.stdin.buffer.read(1)"],
                        stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,
                    )

                    self.assertIsNotNone(unrelated.stdout)

                    self.assertTrue(select.select([unrelated.stdout], [], [], 5)[0])

                    self.assertEqual(unrelated.stdout.readline(), b"ready\n")

                    unrelated_generation = observer.open_popen_generation(
                        unrelated, "unrelated test child", pending_popen, startup_diagnostics
                    )
                    supervisor = subprocess.Popen(
                        [strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                         "-o", str(trace_directory / prefix), "--", sys.executable, "-u", str(script),
                         *([str(release_read_fd)] if release_read_fd is not None else [])],
                        stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,
                        stderr=stderr,
                        pass_fds=(release_read_fd,) if release_read_fd is not None else (),
                    )

                    if release_read_fd is not None:
                        os.close(release_read_fd)

                        release_read_fd = None

                    parent = receive()
                    supervisor_generation = observer.open_popen_generation(
                        supervisor, "strace supervisor", pending_popen, startup_diagnostics,
                        directory / "strace-stderr.log",
                    )
                    supervisor_ticks = supervisor_generation.start_ticks
                    self.assertEqual(parent["phase"], "parent")

                    parent_pid = int(parent["pid"])
                    parent_generation = observer.open_generation(parent_pid, pending)

                    self.assertIsNotNone(parent_generation)

                    generations[parent_pid] = parent_generation
                    before = observer.scan_trace(trace_directory, prefix)

                    self.assertIn(parent_pid, before["files"])

                    self.assertFalse(pending)

                    supervisor.stdin.write(b"f")

                    supervisor.stdin.flush()

                    child = receive()

                    self.assertEqual(child["phase"], "child")

                    child_pid = int(child["pid"])
                    child_tid = int(child["tid"])
                    child_fd = os.pidfd_open(child_pid, 0)
                    identity = observer.read_proc_kernel_identity(child_pid, "late cleanup regression")

                    self.assertEqual(identity["ppid"], parent_pid)

                    self.assertNotIn(child_pid, generations)

                    self.assertNotIn(child_pid, pending)

                    self.assertNotIn(child_pid, before["files"])

                    forced: list[int] = []
                    errors: list[dict[str, object]] = []

                    if authority == "pending-retained":
                        pending[child_pid] = observer.PendingTraceGeneration(
                            child_pid, int(identity["ppid"]), int(identity["startTicks"]),
                            os.pidfd_open(child_pid, 0), observer.utc_now(),
                        )
                        observer.cleanup_pending_traced_generations(pending, forced, errors)
                        self.assertEqual(errors, [])
                        self.assertNotIn(child_pid, pending)
                        self.assertIn(child_pid, forced)
                        self.assertTrue(observer.pidfd_ready(child_fd))
                        return

                    if authority in ("exit-only-retained", "exit-only-foreign", "missing-identity-retained"):
                        pending[child_pid] = observer.PendingTraceGeneration(
                            child_pid, int(identity["ppid"]), int(identity["startTicks"]),
                            os.pidfd_open(child_pid, 0), observer.utc_now(),
                            exit_only=authority != "missing-identity-retained",
                        )
                        if authority == "missing-identity-retained":
                            with mock.patch.object(observer, "read_proc_kernel_identity", side_effect=FileNotFoundError):
                                observer.cleanup_pending_traced_generations(pending, forced, errors)
                            self.assertTrue(errors)
                            errors.clear()
                        else:
                            observer.cleanup_pending_traced_generations(pending, forced, errors)
                        self.assertTrue(pending[child_pid].exit_only)
                        self.assertNotIn(child_pid, forced)
                        self.assertFalse(observer.pidfd_ready(child_fd))

                    if boundary is None:
                        observer.terminate_retained_generation(parent_generation, forced)
                    else:
                        supervisor.stdin.write(b"x")

                        supervisor.stdin.flush()

                        self.assertTrue(select.select([parent_generation.pidfd], [], [], 5)[0])

                        self.assertTrue(parent_generation.check_exit())

                    selected_supervisor = supervisor
                    selected_generation = supervisor_generation

                    if authority == "changed-generation":
                        supervisor_generation.start_ticks += 1
                    elif authority in ("foreign-tracer", "exit-only-foreign"):
                        selected_supervisor = unrelated
                        selected_generation = unrelated_generation

                    original_scan = observer.scan_trace
                    original_open = observer.open_generation
                    boundary_crossed = False

                    def cross_boundary() -> None:
                        nonlocal boundary_crossed

                        self.assertFalse(supervisor_generation.check_exit())

                        boundary_crossed = True

                        if boundary == "detached-live-child":
                            supervisor.terminate()
                        else:
                            os.write(release_write_fd, b"x")

                        supervisor.wait(timeout=5)

                        self.assertTrue(supervisor_generation.check_exit())

                        if boundary == "detached-live-child":
                            self.assertFalse(observer.pidfd_ready(child_fd))
                        else:
                            self.assertEqual(supervisor.returncode, 0)

                            self.assertTrue(observer.pidfd_ready(child_fd))

                        if boundary == "missing-thread-terminal":
                            path = trace_directory / f"{prefix}.{child_tid}"
                            lines = path.read_text(encoding="utf-8").splitlines(keepends=True)

                            path.write_text("".join(line for line in lines if "+++ exited with" not in line), encoding="utf-8")
                        elif boundary == "pending-trace":
                            with (trace_directory / f"{prefix}.{child_pid}").open("a", encoding="utf-8") as trace_file:
                                trace_file.write(f'{time.time():.6f} execve("/unknown", ["/unknown"], 0x0 <unfinished ...>\n')
                        elif boundary == "completed-exec-after-terminal":
                            with (trace_directory / f"{prefix}.{child_pid}").open("a", encoding="utf-8") as trace_file:
                                trace_file.write(
                                    f'{time.time():.6f} execve({json.dumps(sys.executable)}, '
                                    f'{json.dumps([sys.executable, "-c", "pass"])}, 0x0) = 0\n'
                                )
                        elif boundary == "nonmonotonic-record":
                            path = trace_directory / f"{prefix}.{child_pid}"
                            lines = path.read_text(encoding="utf-8").splitlines(keepends=True)

                            lines.insert(-1, f"1.000000 getpid() = {child_pid}\n")

                            path.write_text("".join(lines), encoding="utf-8")
                        elif boundary == "unterminated-tail":
                            with (trace_directory / f"{prefix}.{child_pid}").open("a", encoding="utf-8") as trace_file:
                                trace_file.write("incomplete trailing record")
                        elif boundary == "changed-exited-tracer":
                            supervisor_generation.start_ticks += 1
                        elif boundary == "changed-recorded-parent":
                            supervisor_generation.ppid += 1
                        elif boundary == "changed-invocation":
                            supervisor.args = [*supervisor.args, "--foreign"]
                        elif boundary in ("changed-trace-prefix", "changed-trace-filter"):
                            argv = list(supervisor_generation.current_proc["argv"])
                            option = "-o" if boundary == "changed-trace-prefix" else "-e"
                            argv[argv.index(option) + 1] = str(directory / "foreign-trace") if option == "-o" else "trace=none"
                            supervisor.args = argv
                            supervisor_generation.current_proc["argv"] = argv
                        elif boundary == "tracer-ready-before-terminal":
                            supervisor_generation.ready_at = supervisor_generation.attached_at

                    def scan_at_boundary(*args: object, **kwargs: object):
                        trace = original_scan(*args, **kwargs)

                        if boundary is not None and boundary != "after-attachment" and not boundary_crossed:
                            self.assertIn(child_pid, trace["files"])

                            self.assertNotIn(child_pid, trace["exits"])

                            cross_boundary()

                        return trace

                    def open_at_boundary(*args: object, **kwargs: object):
                        generation = original_open(*args, **kwargs)

                        if boundary == "after-attachment" and not boundary_crossed and args[0] == child_pid:
                            self.assertIsNotNone(generation)

                            cross_boundary()

                        return generation

                    with mock.patch.object(observer, "scan_trace", side_effect=scan_at_boundary), mock.patch.object(
                        observer, "open_generation", side_effect=open_at_boundary
                    ):
                        remaining = observer.drain_late_traced_generations(
                            selected_supervisor, selected_generation, generations, pending,
                            trace_directory, prefix, {}, forced, errors,
                        )

                    self.assertFalse(unrelated_generation.check_exit())

                    if boundary is not None:
                        self.assertTrue(boundary_crossed)

                        self.assertNotIn(child_pid, forced)

                        self.assertNotIn(child_tid, forced)

                        final = original_scan(trace_directory, prefix)

                        if boundary not in ("detached-live-child", "missing-thread-terminal", "pending-trace"):
                            closure = observer.raw_process_group_if_complete(child_pid, final, {})

                            self.assertIsNotNone(closure)

                            self.assertEqual(closure[0], {child_pid, child_tid})

                        if boundary in ("after-scan", "after-attachment"):
                            self.assertEqual(errors, [])

                            self.assertTrue(observer.pidfd_ready(child_fd))
                        else:
                            self.assertTrue(errors)

                            if boundary == "changed-exited-tracer":
                                self.assertNotEqual(supervisor_generation.start_ticks, supervisor_ticks)
                            elif boundary in ("detached-live-child", "missing-thread-terminal", "pending-trace"):
                                self.assertIsNone(observer.raw_process_group_if_complete(child_pid, final, {}))

                        return

                    if authority in ("changed-generation", "foreign-tracer", "exit-only-foreign"):
                        expected_error = (
                            "PID generation changed while its pidfd was retained"
                            if authority == "changed-generation"
                            else "does not belong to the retained tracer"
                        )

                        self.assertTrue(any(expected_error in str(error["error"]) for error in errors))

                        self.assertNotIn(child_pid, forced)

                        self.assertFalse(observer.pidfd_ready(child_fd))

                        return

                    self.assertEqual(errors, [])

                    self.assertTrue(observer.pidfd_ready(child_fd))

                    self.assertIn(child_pid, forced)

                    self.assertNotIn(child_tid, forced)

                    supervisor.wait(timeout=remaining)

                    self.assertTrue(supervisor_generation.check_exit())

                    final = observer.scan_trace(trace_directory, prefix, final=True)
                    manifest, _ = observer.trace_files_manifest(trace_directory, prefix)

                    self.assertIn(child_pid, final["exits"])

                    self.assertIn(child_tid, final["exits"])

                    self.assertTrue(all(item["bytes"] > 0 for item in manifest))
                finally:
                    for descriptor in (release_read_fd, release_write_fd):
                        if descriptor is not None:
                            os.close(descriptor)

                    if supervisor_generation is not None and supervisor_ticks is not None:
                        supervisor_generation.start_ticks = supervisor_ticks

                    if child_fd is not None:
                        if not observer.pidfd_ready(child_fd):
                            signal.pidfd_send_signal(child_fd, signal.SIGKILL)

                        self.assertTrue(select.select([child_fd], [], [], 5)[0])

                        os.close(child_fd)

                    if parent_generation is not None and not parent_generation.check_exit():
                        signal.pidfd_send_signal(parent_generation.pidfd, signal.SIGKILL)

                    for process in (supervisor, unrelated):
                        if process is not None:
                            if process.poll() is None:
                                process.kill()

                            process.wait(timeout=5)

                            for stream in (process.stdin, process.stdout, process.stderr):
                                if stream is not None:
                                    stream.close()

                    descriptors = {value.pidfd for value in generations.values()}
                    descriptors.update(value.pidfd for value in pending.values())
                    descriptors.update(value.pidfd for value in pending_popen.values())

                    for generation in (parent_generation, supervisor_generation, unrelated_generation):
                        if generation is not None:
                            descriptors.add(generation.pidfd)

                    for descriptor in descriptors:
                        with contextlib.suppress(OSError):
                            os.close(descriptor)

    def test_adopted_self_exec_retains_ordered_elf_proof_and_rejects_early_creator_readiness(self) -> None:
        strace = shutil.which("strace")

        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")

        executable = str(pathlib.Path(sys.executable).resolve(strict=True))

        self.assertEqual(observer.verify_code_elf(executable), executable)

        source = r'''import json, os, sys
if sys.argv[1] == "launcher":
    pid = os.fork()
    if pid == 0:
        os.execv(sys.executable, [sys.executable, "-u", __file__, "parent"])
    os.waitpid(pid, 0)
elif sys.argv[1] == "child":
    print(json.dumps({"phase": "child", "pid": os.getpid()}), flush=True)
    sys.stdin.buffer.read(1)
else:
    print(json.dumps({"phase": "parent", "pid": os.getpid()}), flush=True)
    sys.stdin.buffer.read(1)
    if os.fork() == 0:
        os.execv("/proc/self/exe", [sys.executable, "-u", __file__, "child"])
    sys.stdin.buffer.read(1)
'''
        with tempfile.TemporaryDirectory(prefix="hesperia-adopted-self-exec-") as temporary:
            directory = pathlib.Path(temporary)
            script = directory / "fixture.py"

            script.write_text(source, encoding="utf-8")

            trace_directory = directory / "trace"

            trace_directory.mkdir()

            prefix = "native-process-trace"
            process: subprocess.Popen[bytes] | None = None
            parent_generation: observer.Generation | None = None
            child_generation: observer.Generation | None = None
            child_fd: int | None = None
            generations: dict[int, observer.Generation] = {}
            pending: dict[int, observer.PendingTraceGeneration] = {}

            with (directory / "strace-stderr.log").open("wb") as stderr:
                try:
                    process = subprocess.Popen(
                        [strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                         "-o", str(trace_directory / prefix), "--", executable, "-u", str(script), "launcher"],
                        stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,
                        stderr=stderr,
                    )

                    def receive() -> dict[str, object]:
                        self.assertTrue(select.select([process.stdout], [], [], 5)[0])

                        return json.loads(process.stdout.readline())

                    parent = receive()

                    self.assertEqual(parent["phase"], "parent")

                    parent_pid = int(parent["pid"])
                    parent_generation = observer.open_generation(parent_pid, pending)

                    self.assertIsNotNone(parent_generation)

                    generations[parent_pid] = parent_generation

                    self.assertEqual(parent_generation.current_proc["executablePath"], executable)

                    process.stdin.write(b"f")

                    process.stdin.flush()

                    child = receive()

                    self.assertEqual(child["phase"], "child")

                    child_pid = int(child["pid"])
                    child_fd = os.pidfd_open(child_pid, 0)
                    before = observer.read_proc_kernel_identity(child_pid, "self-exec child before adoption")

                    self.assertEqual(before["ppid"], parent_pid)

                    observer.terminate_retained_generation(parent_generation, [])

                    deadline = time.monotonic() + 5

                    while True:
                        trace = observer.scan_trace(trace_directory, prefix)

                        if observer.confirm_traced_exit(parent_generation, trace, {}):
                            break

                        self.assertLess(time.monotonic(), deadline, "creator raw closure timed out")

                        time.sleep(observer.PROCESS_POLL_SECONDS)

                    child_generation = observer.open_generation(child_pid, pending, trace)

                    self.assertIsNotNone(child_generation)

                    generations[child_pid] = child_generation

                    self.assertNotEqual(child_generation.ppid, parent_pid)

                    self.assertEqual(child_generation.current_proc["executablePath"], executable)

                    observer.terminate_retained_generation(child_generation, [])

                    process.wait(timeout=5)

                    trace = observer.scan_trace(trace_directory, prefix, final=True)

                    self.assertTrue(observer.confirm_traced_exit(parent_generation, trace, {}))

                    self.assertTrue(observer.confirm_traced_exit(child_generation, trace, {}))

                    manifest, raw_files = observer.trace_files_manifest(trace_directory, prefix)
                    trace_hashes = {entry["file"]: entry["sha256"] for entry in manifest}
                    original_ready = parent_generation.ready_at
                    terminal_ns = observer.raw_process_group_closure(parent_pid, trace, {})[1]
                    parent_generation.ready_at = observer.utc_at_ns(terminal_ns - 1)

                    try:
                        with self.assertRaisesRegex(observer.CaptureError, "does not prove reparenting"):
                            observer.process_event(
                                child_generation, trace, {}, raw_files, generations, executable, None
                            )
                    finally:
                        parent_generation.ready_at = original_ready

                    event = observer.process_event(
                        child_generation, trace, {}, raw_files, generations, executable, None
                    )
                    transitions = [item for item in event["execEvents"] if item["path"] == "/proc/self/exe"]

                    self.assertEqual(len(transitions), 1)

                    self.assertEqual(transitions[0]["resolvedPath"], executable)

                    self.assertEqual(event["creator"]["parentPid"], parent_pid)

                    after_manifest, _ = observer.trace_files_manifest(trace_directory, prefix)

                    self.assertEqual(
                        {entry["file"]: entry["sha256"] for entry in after_manifest}, trace_hashes
                    )
                finally:
                    if child_fd is not None:
                        if not observer.pidfd_ready(child_fd):
                            signal.pidfd_send_signal(child_fd, signal.SIGKILL)

                        self.assertTrue(select.select([child_fd], [], [], 5)[0])

                        os.close(child_fd)

                    if parent_generation is not None and not parent_generation.check_exit():
                        signal.pidfd_send_signal(parent_generation.pidfd, signal.SIGKILL)

                    if process is not None:
                        if process.poll() is None:
                            process.kill()

                        process.wait(timeout=5)

                        for stream in (process.stdin, process.stdout, process.stderr):
                            if stream is not None:
                                stream.close()

                    descriptors = {generation.pidfd for generation in generations.values()}
                    descriptors.update(attachment.pidfd for attachment in pending.values())

                    for generation in (parent_generation, child_generation):
                        if generation is not None:
                            descriptors.add(generation.pidfd)

                    for descriptor in descriptors:
                        with contextlib.suppress(OSError):
                            os.close(descriptor)

    def test_raw_only_creator_reparenting_uses_real_pidfd_and_strace_evidence(self) -> None:
        self.check_raw_only_creator_reparenting("fork")

    def test_spawned_raw_only_creator_child_uses_real_pidfd_and_strace_evidence(self) -> None:
        self.check_raw_only_creator_reparenting("posix-spawn")

    def test_retained_creator_sampled_after_child_birth_proves_reparenting(self) -> None:
        self.check_raw_only_creator_reparenting("posix-spawn", retain_creator=True)

    def test_retained_child_parent_change_requires_live_sample_and_raw_order(self) -> None:
        self.check_raw_only_creator_reparenting(
            "posix-spawn", retain_creator=True, retain_child_before_reparent=True
        )

    def check_raw_only_creator_reparenting(
        self,
        creation: str,
        *,
        retain_creator: bool = False,
        retain_child_before_reparent: bool = False,
    ) -> None:
        import ctypes

        strace = shutil.which("strace")

        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")

        self.assertTrue(hasattr(os, "pidfd_open"), "the Linux observer owner requires pidfd support")

        libc = ctypes.CDLL(None, use_errno=True)
        previous_subreaper = ctypes.c_int()

        self.assertEqual(libc.prctl(37, ctypes.byref(previous_subreaper), 0, 0, 0), 0)

        self.assertEqual(libc.prctl(36, 1, 0, 0, 0), 0)

        process: subprocess.Popen[bytes] | None = None
        root_pidfd: int | None = None
        child_pidfd: int | None = None
        helper_pidfd: int | None = None
        cleanup_pidfds: list[int] = []
        parent_fds: list[int] = []
        root_pid: int | None = None
        helper_pid: int | None = None
        child_pid: int | None = None
        child_generation = None
        late_parent_transition = None
        root_gate_write: int | None = None
        child_gate_write: int | None = None
        helper_gate_write: int | None = None

        try:
            with tempfile.TemporaryDirectory(prefix="hesperia-raw-only-creator-") as temporary:
                directory = pathlib.Path(temporary)
                trace_directory = directory / "trace"

                trace_directory.mkdir()

                protocol_read, protocol_write = os.pipe()

                parent_fds.extend((protocol_read, protocol_write))

                root_gate_read, root_gate_write = os.pipe()

                parent_fds.extend((root_gate_read, root_gate_write))

                child_gate_read, child_gate_write = os.pipe()

                parent_fds.extend((child_gate_read, child_gate_write))

                helper_gate_read, helper_gate_write = os.pipe()

                parent_fds.extend((helper_gate_read, helper_gate_write))

                anchor_script = r'''import os, sys
protocol_fd, root_gate_fd, child_gate_fd, helper_gate_fd = map(int, sys.argv[1:5])
creation = sys.argv[5]
retain_creator = sys.argv[6] == "1"
os.write(protocol_fd, f"anchor {os.getpid()}\n".encode())
helper_pid = os.fork()
if helper_pid == 0:
    if creation == "posix-spawn":
        child_script = "import os,sys; protocol_fd,gate_fd=map(int,sys.argv[1:]); os.write(protocol_fd,f'child {os.getpid()}\\n'.encode()); os.read(gate_fd,1); os._exit(0)"
        child_pid = os.posix_spawn(sys.executable, [sys.executable, "-c", child_script, str(protocol_fd), str(child_gate_fd)], os.environ)
    else:
        child_pid = os.fork()
    if creation == "fork" and child_pid == 0:
        os.write(protocol_fd, f"child {os.getpid()}\n".encode())
        os.read(child_gate_fd, 1)
        os._exit(0)
    os.write(protocol_fd, f"helper {os.getpid()}\n".encode())
    if retain_creator or creation == "fork":
        os.read(helper_gate_fd, 1)
    os._exit(0)
os.read(root_gate_fd, 1)
os._exit(0)
'''
                launcher_script = r'''import os, sys
anchor = os.fork()
if anchor == 0:
    os.execv(sys.executable, [sys.executable, sys.argv[1], *sys.argv[2:]])
os.waitpid(anchor, 0)
'''
                launcher_path = directory / "launcher.py"
                anchor_path = directory / "anchor.py"

                launcher_path.write_text(launcher_script, encoding="utf-8")

                anchor_path.write_text(anchor_script, encoding="utf-8")

                trace_prefix = trace_directory / "native-process-trace"
                process = subprocess.Popen(
                    [
                        strace,
                        "-ff",
                        "-ttt",
                        "-v",
                        "-s",
                        "8192",
                        "-e",
                        "trace=%process",
                        "-o",
                        str(trace_prefix),
                        "--",
                        sys.executable,
                        str(launcher_path),
                        str(anchor_path),
                        str(protocol_write),
                        str(root_gate_read),
                        str(child_gate_read),
                        str(helper_gate_read),
                        creation,
                        "1" if retain_creator else "0",
                    ],
                    cwd=directory,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    pass_fds=(protocol_write, root_gate_read, child_gate_read, helper_gate_read),
                    start_new_session=True,
                )

                for fd in (protocol_write, root_gate_read, child_gate_read, helper_gate_read):
                    os.close(fd)

                    parent_fds.remove(fd)

                protocol_buffer = b""
                identities: dict[str, int] = {}
                deadline = time.monotonic() + 5

                while not {"anchor", "helper", "child"} <= identities.keys():
                    remaining = deadline - time.monotonic()

                    if remaining <= 0:
                        self.fail(f"traced process tree did not publish identities: {identities!r}")

                    readable, _, _ = select.select([protocol_read], [], [], remaining)

                    if not readable:
                        self.fail(f"traced process tree did not publish identities: {identities!r}")

                    chunk = os.read(protocol_read, 256)

                    if not chunk:
                        self.fail(f"traced process tree closed its identity pipe: {identities!r}")

                    protocol_buffer += chunk

                    while b"\n" in protocol_buffer:
                        raw_line, protocol_buffer = protocol_buffer.split(b"\n", 1)
                        role, raw_pid = raw_line.decode("ascii").split(" ", 1)

                        self.assertIn(role, {"anchor", "helper", "child"})

                        self.assertNotIn(role, identities)

                        identities[role] = int(raw_pid)

                root_pid = identities["anchor"]
                helper_pid = identities["helper"]
                child_pid = identities["child"]

                self.assertEqual(len(set(identities.values())), 3)

                self.assertNotEqual(root_pid, process.pid)

                cleanup_pidfds.append(os.pidfd_open(root_pid, 0))

                cleanup_pidfds.append(os.pidfd_open(child_pid, 0))

                helper_generation = None
                pre_adoption_trace = None
                pre_parent_close_trace = None

                if retain_creator:
                    helper_generation = observer.open_generation(helper_pid, {})

                    self.assertIsNotNone(helper_generation, "the live creator was not retained")

                    helper_pidfd = helper_generation.pidfd

                    if retain_child_before_reparent:
                        child_generation = observer.open_generation(child_pid, {})

                        self.assertIsNotNone(child_generation, "the live creator child was not retained")

                        child_pidfd = child_generation.pidfd

                        self.assertEqual(child_generation.ppid, helper_pid)
                        pre_parent_close_trace = observer.scan_trace(
                            trace_directory, "native-process-trace"
                        )
                        self.assertFalse(
                            installed_eslint.original_host_group_closed_before_sample(
                                observer, helper_pid, pre_parent_close_trace, {}, time.time_ns()
                            ),
                            "a live retained creator must not have a completed raw group closure",
                        )

                    os.write(helper_gate_write, b"x")
                elif creation == "fork":
                    trace_deadline = time.monotonic() + 5

                    while time.monotonic() < trace_deadline:
                        candidate_trace = observer.scan_trace(trace_directory, "native-process-trace")

                        if candidate_trace["creations"].get(child_pid):
                            pre_adoption_trace = candidate_trace
                            break

                        time.sleep(0.001)

                    self.assertIsNotNone(pre_adoption_trace, "the live helper child birth was not traced")

                    self.assertNotIn(helper_pid, pre_adoption_trace["exits"])

                    os.write(helper_gate_write, b"x")

                helper_trace = trace_directory / f"native-process-trace.{helper_pid}"
                helper_terminal_ns: int | None = None
                adopted_identity: dict[str, int | str] | None = None
                adopted_after_close: dict[str, int | str] | None = None
                closed_parent_trace = None
                adoption_deadline = time.monotonic() + 5

                while time.monotonic() < adoption_deadline:
                    if helper_trace.exists():
                        for raw_line in observer.raw_lines(helper_trace):
                            line = raw_line.decode("utf-8", errors="strict").rstrip("\r\n")

                            if observer.EXIT_RE.search(line) or observer.SIGNAL_RE.search(line):
                                helper_terminal_ns = observer.trace_time_ns(line)

                    try:
                        current = observer.parse_proc(child_pid)
                    except (FileNotFoundError, ProcessLookupError):
                        current = None

                    if current is not None and current["ppid"] == os.getpid():
                        if adopted_identity is None:
                            adopted_identity = current

                            if retain_child_before_reparent:
                                self.assertEqual(
                                    current["startTicks"], child_generation.start_ticks
                                )
                                self.assertTrue(helper_generation.check_exit())
                                self.assertFalse(child_generation.check_exit())
                                self.assertIsNotNone(pre_parent_close_trace)
                                self.assertFalse(
                                    installed_eslint.original_host_group_closed_before_sample(
                                        observer,
                                        helper_pid,
                                        pre_parent_close_trace,
                                        {},
                                        time.time_ns(),
                                    ),
                                    "a stale pre-retirement trace cannot authorize adoption",
                                )

                        if not retain_child_before_reparent and helper_terminal_ns is not None:
                            break

                        candidate_trace = observer.scan_trace(
                            trace_directory, "native-process-trace"
                        )
                        helper_exit = candidate_trace["exits"].get(helper_pid)
                        if helper_terminal_ns is None and helper_exit is not None:
                            helper_terminal_ns = observer.trace_time_ns(helper_exit["line"])
                        sample_started_ns = time.time_ns()

                        if (
                            retain_child_before_reparent
                            and installed_eslint.original_host_group_closed_before_sample(
                                observer, helper_pid, candidate_trace, {}, sample_started_ns
                            )
                        ):
                            closed_parent_trace = candidate_trace
                            adopted_after_close, _, _ = observer.sample_proc(
                                child_pid, "late parent regression post-closure child sample"
                            )
                            break

                    time.sleep(0.001)

                self.assertIsNotNone(helper_terminal_ns, "raw trace did not record the helper terminal")

                self.assertIsNotNone(adopted_identity, "child did not reparent to the test subreaper")

                self.assertNotEqual(adopted_identity["ppid"], helper_pid)

                if retain_child_before_reparent:
                    self.assertIsNotNone(adopted_after_close)
                    self.assertIsNotNone(closed_parent_trace)
                    self.assertEqual(adopted_after_close["pid"], child_pid)
                    self.assertEqual(
                        adopted_after_close["startTicks"], child_generation.start_ticks
                    )
                    self.assertEqual(adopted_after_close["ppid"], os.getpid())
                    self.assertFalse(child_generation.check_exit())
                    self.assertTrue(
                        installed_eslint.original_host_group_closed_before_sample(
                            observer, helper_pid, closed_parent_trace, {}, time.time_ns()
                        ),
                        "the fresh child sample follows complete original creator closure",
                    )

                pending: dict[int, observer.PendingTraceGeneration] = {}
                root_generation = observer.open_generation(root_pid, pending)

                if child_generation is None:
                    child_generation = observer.open_generation(child_pid, pending, pre_adoption_trace)

                if retain_child_before_reparent:
                    self.assertIsNotNone(child_generation)
                    self.assertEqual(child_generation.ppid, helper_pid)
                    self.assertTrue(helper_generation.check_exit())
                    capture_started_ns = time.time_ns()
                    parent_first, _, _ = observer.sample_proc(os.getpid(), "late parent regression reaper sample")
                    parent_first_stat = pathlib.Path("/proc/self/stat").read_text(encoding="utf-8")
                    first_proc, _, _ = observer.sample_proc(
                        child_pid, "late parent regression first child sample"
                    )
                    second_proc, second_started_ns, second_finished_ns = observer.sample_proc(
                        child_pid, "late parent regression second child sample"
                    )
                    parent_second, _, _ = observer.sample_proc(
                        os.getpid(), "late parent regression reaper stability sample"
                    )
                    parent_second_stat = pathlib.Path("/proc/self/stat").read_text(encoding="utf-8")
                    capture_finished_ns = time.time_ns()
                    parent_first_identity = {
                        "pid": os.getpid(),
                        "tgid": os.getpid(),
                        "startTicks": parent_first["startTicks"],
                        "ppid": parent_first["ppid"],
                        "nspid": parent_first["nspid"],
                        "nstgid": parent_first["nstgid"],
                        "state": parent_first_stat[parent_first_stat.rfind(")") + 1 :].split()[0],
                    }
                    parent_second_identity = {
                        "pid": os.getpid(),
                        "tgid": os.getpid(),
                        "startTicks": parent_second["startTicks"],
                        "ppid": parent_second["ppid"],
                        "nspid": parent_second["nspid"],
                        "nstgid": parent_second["nstgid"],
                        "state": parent_second_stat[parent_second_stat.rfind(")") + 1 :].split()[0],
                    }
                    init_status = {}

                    for line in pathlib.Path("/proc/1/status").read_text(encoding="utf-8").splitlines():
                        key, separator, value = line.partition(":")

                        if separator:
                            init_status[key] = value.strip()

                    init_stat = pathlib.Path("/proc/1/stat").read_text(encoding="utf-8")
                    init_fields = init_stat[init_stat.rfind(")") + 1 :].split()
                    namespace = {
                        "observerPid": os.getpid(),
                        "observerNspid": parent_first["nspid"],
                        "observerNstgid": parent_first["nstgid"],
                        "initNspid": [int(value) for value in init_status["NSpid"].split()],
                        "initNstgid": [int(value) for value in init_status["NStgid"].split()],
                        "initStartTicks": int(init_fields[19]),
                    }

                    self.assertEqual(first_proc["ppid"], os.getpid())
                    self.assertEqual(second_proc["ppid"], os.getpid())
                    self.assertEqual(first_proc["startTicks"], child_generation.start_ticks)
                    self.assertEqual(second_proc["startTicks"], child_generation.start_ticks)
                    self.assertEqual(parent_first["startTicks"], parent_second["startTicks"])
                    self.assertFalse(child_generation.check_exit())

                    previous = child_generation.current_proc
                    self.assertIsNotNone(previous)
                    child_generation.observe(second_proc, second_started_ns, second_finished_ns)
                    late_parent_transition = {
                        "childPid": child_pid,
                        "childStartTicks": child_generation.start_ticks,
                        "originalParentPid": helper_pid,
                        "newParentPid": os.getpid(),
                        "sampleStartedAt": observer.utc_at_ns(capture_started_ns),
                        "sampleFinishedAt": observer.utc_at_ns(capture_finished_ns),
                        "before": {
                            key: previous[key]
                            for key in ("pid", "tgid", "startTicks", "ppid", "nspid", "nstgid")
                        },
                        "after": {
                            key: second_proc[key]
                            for key in ("pid", "tgid", "startTicks", "ppid", "nspid", "nstgid")
                        },
                        "newParentIdentitySamples": [parent_first_identity, parent_second_identity],
                        "pidNamespace": namespace,
                    }
                    child_generation.parent_transitions.append(late_parent_transition)
                elif pre_adoption_trace is not None:
                    self.assertIsNone(child_generation, "an adopted child was admitted before raw creator closure")

                    attachment = pending[child_pid]
                    child_pidfd = attachment.pidfd
                    deferred_at = time.time_ns()
                    retry_trace = observer.scan_trace(trace_directory, "native-process-trace")
                    admitted: dict[int, observer.Generation] = {}

                    observer.retry_pending_trace_generation(child_pid, pending, admitted, pre_adoption_trace)

                    self.assertNotIn(child_pid, admitted, "a stale raw snapshot admitted the adopted child on retry")

                    self.assertIs(pending[child_pid], attachment)

                    observer.retry_pending_trace_generation(child_pid, pending, admitted, retry_trace)

                    child_generation = admitted.get(child_pid)

                    self.assertIsNotNone(child_generation, "the fresh post-closure parent sample was not admitted")

                    self.assertEqual(child_generation.pidfd, attachment.pidfd)

                    self.assertEqual(child_generation.start_ticks, attachment.start_ticks)

                    self.assertEqual(child_generation.attached_at, attachment.attached_at)

                    self.assertGreaterEqual(
                        observer.utc_time_ns(child_generation.parents[0]["observedAt"]), deferred_at
                    )

                self.assertIsNotNone(root_generation, "the retained anchor was not admitted")

                self.assertIsNotNone(child_generation, "the reparented child was not admitted")

                self.assertFalse(pending, "the retained fixture left pending PID generations")

                root_pidfd = root_generation.pidfd
                child_pidfd = child_generation.pidfd

                self.assertEqual(
                    child_generation.ppid,
                    helper_pid if retain_child_before_reparent else os.getpid(),
                )

                self.assertEqual(child_generation.start_ticks, adopted_identity["startTicks"])

                first_parent_ns = observer.utc_time_ns(child_generation.parents[0]["observedAt"])

                if retain_child_before_reparent:
                    self.assertLess(first_parent_ns, helper_terminal_ns)
                else:
                    self.assertGreater(first_parent_ns, helper_terminal_ns)

                generations = {root_pid: root_generation, child_pid: child_generation}

                if helper_generation is not None:
                    generations[helper_pid] = helper_generation

                    self.assertTrue(helper_generation.check_exit())

                os.write(child_gate_write, b"x")

                os.write(root_gate_write, b"x")

                for pidfd in (root_pidfd, child_pidfd):
                    readiness_deadline = time.monotonic() + 5

                    while not observer.pidfd_ready(pidfd):
                        if time.monotonic() >= readiness_deadline:
                            self.fail("a retained process pidfd did not become ready after its gate opened")

                        time.sleep(0.001)

                self.assertTrue(root_generation.check_exit())

                self.assertTrue(child_generation.check_exit())

                first_ready_at = {pid: generation.ready_at for pid, generation in generations.items()}

                self.assertEqual(process.wait(timeout=10), 0)

                try:
                    os.waitpid(child_pid, 0)
                except ChildProcessError:
                    pass

                try:
                    os.waitpid(helper_pid, os.WNOHANG)
                except ChildProcessError:
                    pass

                trace = observer.scan_trace(trace_directory, "native-process-trace", final=True)
                _, raw_files = observer.trace_files_manifest(trace_directory, "native-process-trace")

                for generation in generations.values():
                    self.assertTrue(observer.confirm_traced_exit(generation, trace, {}))

                    self.assertGreaterEqual(
                        observer.utc_time_ns(generation.ready_at),
                        observer.utc_time_ns(first_ready_at[generation.pid]),
                    )

                closed_pidfd = os.dup(child_generation.pidfd)
                os.close(closed_pidfd)

                with self.assertRaises(ValueError):
                    observer.confirm_traced_exit(replace(child_generation, pidfd=-1), trace, {})

                with self.assertRaisesRegex(observer.CaptureError, "readiness descriptor is invalid"):
                    observer.confirm_traced_exit(replace(child_generation, pidfd=closed_pidfd), trace, {})

                event = observer.process_event(
                    child_generation,
                    trace,
                    {},
                    raw_files,
                    generations,
                    os.path.realpath(sys.executable),
                    root_pid,
                )

                if retain_child_before_reparent:
                    self.assertEqual(event["parentPid"], helper_pid)
                    accepted = observer.validate_late_parent_transition(
                        child_generation,
                        helper_generation,
                        late_parent_transition,
                        trace,
                        {},
                        raw_files,
                    )
                    self.assertEqual(accepted["newParentPid"], os.getpid())
                    self.assertLess(
                        accepted["creatorGroup"]["terminalNs"],
                        observer.utc_time_ns(accepted["sampleStartedAt"]),
                    )
                    self.assertGreater(
                        accepted["childGroup"]["terminalNs"],
                        observer.utc_time_ns(accepted["sampleFinishedAt"]),
                    )

                    child_generation.parent_transitions = []

                    with self.assertRaisesRegex(observer.CaptureError, "no live PPID sample"):
                        observer.require_late_parent_sample_if_needed(
                            child_generation, helper_generation, trace, {}
                        )

                    with self.assertRaisesRegex(observer.CaptureError, "no unique late parent transition sample"):
                        observer.validate_late_parent_transition(
                            child_generation,
                            helper_generation,
                            None,
                            trace,
                            {},
                            raw_files,
                        )

                    child_generation.parent_transitions = [late_parent_transition]
                    false_transition = {**late_parent_transition, "newParentPid": helper_pid}
                    child_generation.parent_transitions = [false_transition]

                    with self.assertRaisesRegex(observer.CaptureError, "disagrees with its retained generations"):
                        observer.validate_late_parent_transition(
                            child_generation, helper_generation, false_transition, trace, {}, raw_files
                        )

                    child_generation.parent_transitions = [late_parent_transition]
                else:
                    self.assertEqual(event["parentPid"], os.getpid())

                self.assertEqual(event["creator"]["parentPid"], helper_pid)

                if creation == "fork":
                    self.assertEqual(event["execEvents"], [])
                else:
                    self.assertEqual(len(event["execEvents"]), 1)

                    self.assertEqual(event["execEvents"][0]["resolvedPath"], os.path.realpath(sys.executable))

                if helper_generation is None:
                    self.assertNotIn(helper_pid, generations)

                    _, child_terminal_ns = observer.raw_process_group_closure(child_pid, trace, {})
                    confirmed_ready_at = child_generation.ready_at
                    child_generation.ready_at = observer.utc_at_ns(child_terminal_ns - 1)

                    try:
                        with self.assertRaisesRegex(observer.CaptureError, "pidfd and parent sample do not bind"):
                            observer.process_event(
                                child_generation, trace, {}, raw_files, generations,
                                os.path.realpath(sys.executable), root_pid,
                            )
                    finally:
                        child_generation.ready_at = confirmed_ready_at
                elif not retain_child_before_reparent:
                    birth = trace["creations"][child_pid][0]

                    self.assertGreater(
                        observer.utc_time_ns(helper_generation.parents[0]["observedAt"]), birth["startNs"]
                    )

                    original_attached_at = helper_generation.attached_at
                    original_parent_sample = helper_generation.parents[0]["observedAt"]
                    original_ready_at = helper_generation.ready_at
                    helper_birth_ns = trace["creations"][helper_pid][0]["startNs"]

                    for field, invalid_time in (
                        ("attached_at", helper_birth_ns),
                        ("parent_sample", helper_terminal_ns),
                        ("ready_at", helper_terminal_ns - 1),
                    ):
                        with self.subTest(invalid_creator_time=field):
                            helper_generation.attached_at = original_attached_at
                            helper_generation.parents[0]["observedAt"] = original_parent_sample
                            helper_generation.ready_at = original_ready_at

                            if field == "parent_sample":
                                helper_generation.parents[0]["observedAt"] = observer.utc_at_ns(invalid_time)
                            else:
                                setattr(helper_generation, field, observer.utc_at_ns(invalid_time))

                            with self.assertRaisesRegex(observer.CaptureError, "Raw creator group does not prove reparenting"):
                                observer.process_event(
                                    child_generation, trace, {}, raw_files, generations,
                                    os.path.realpath(sys.executable), root_pid,
                                )

                    helper_generation.attached_at = original_attached_at
                    helper_generation.parents[0]["observedAt"] = original_parent_sample
                    helper_generation.ready_at = original_ready_at
        finally:
            for fd in (child_gate_write, root_gate_write, helper_gate_write):
                if fd is not None and fd in parent_fds:
                    try:
                        os.write(fd, b"x")
                    except OSError:
                        pass

                    try:
                        os.close(fd)
                    except OSError:
                        pass

                    parent_fds.remove(fd)

            try:
                if process is not None and process.poll() is None:
                    for pidfd in (*cleanup_pidfds, child_pidfd, root_pidfd, helper_pidfd):
                        if pidfd is not None and not observer.pidfd_ready(pidfd):
                            try:
                                signal.pidfd_send_signal(pidfd, signal.SIGKILL)
                            except ProcessLookupError:
                                pass

                    readiness_deadline = time.monotonic() + 5

                    while any(not observer.pidfd_ready(pidfd) for pidfd in cleanup_pidfds):
                        if time.monotonic() >= readiness_deadline:
                            try:
                                os.killpg(process.pid, signal.SIGKILL)
                            except ProcessLookupError:
                                pass

                            break

                        time.sleep(0.001)

                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        try:
                            os.killpg(process.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass

                        process.wait(timeout=5)

                if child_pid is not None:
                    try:
                        if cleanup_pidfds and all(observer.pidfd_ready(pidfd) for pidfd in cleanup_pidfds):
                            os.waitpid(child_pid, 0)
                    except ChildProcessError:
                        pass
                if helper_pid is not None:
                    try:
                        os.waitpid(helper_pid, os.WNOHANG)
                    except ChildProcessError:
                        pass
            finally:
                for pidfd in (*cleanup_pidfds, child_pidfd, root_pidfd, helper_pidfd):
                    if pidfd is not None:
                        try:
                            os.close(pidfd)
                        except OSError:
                            pass

                for fd in parent_fds:
                    try:
                        os.close(fd)
                    except OSError:
                        pass

                self.assertEqual(libc.prctl(36, previous_subreaper.value, 0, 0, 0), 0)


class InstalledEslintAdmissionTests(unittest.TestCase):
    def test_inherited_eslint_arguments_require_the_direct_marked_generation(self) -> None:
        server_script = r"""import os, sys

helper = os.fork()
if helper == 0:
    if os.read(0, 1) != b"e":
        os._exit(0)
    os.execl(
        sys.executable, sys.executable, "-c",
        "import os; print('helper-exec', flush=True); os.read(0, 1)",
    )
print(helper, flush=True)
_, status = os.waitpid(helper, 0)
if status:
    sys.exit(1)
os.read(0, 1)
"""

        def reap(process: subprocess.Popen[bytes]) -> None:
            if process.stdin is not None:
                process.stdin.close()

            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
            finally:
                if process.stdout is not None:
                    process.stdout.close()

        with tempfile.TemporaryDirectory() as temporary, contextlib.ExitStack() as cleanup:
            root = pathlib.Path(temporary)
            marker = root / "host-generation.txt"
            host_pid = os.getpid()
            host = observer.read_proc_kernel_identity(host_pid, "ESLint admission fixture host")
            host_ticks = host["startTicks"]
            host_generation = (host_pid, host_ticks)
            marker.write_text(f"{host_pid} {host_ticks}\n", encoding="ascii")
            entry = str(root / "eslintServer.js")
            expected = {
                "hostPidFile": str(marker),
                "codeExecutable": str(root / "code"),
                "languageServerEntry": str(root / "hesperia-server.js"),
                "eslintServerEntry": entry,
            }

            generations = {}
            roles = {}
            tid_groups = {}
            server = subprocess.Popen(
                [sys.executable, "-c", server_script, entry],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                bufsize=0,
            )
            cleanup.callback(reap, server)
            self.assertIsNotNone(server.stdin)
            self.assertIsNotNone(server.stdout)
            self.assertTrue(select.select([server.stdout], [], [], 5)[0])
            helper_pid = int(server.stdout.readline())

            direct, _, _ = observer.sample_proc(server.pid, "direct ESLint fixture")
            inherited, _, _ = observer.sample_proc(helper_pid, "before helper exec")
            self.assertEqual(direct["ppid"], host_pid)
            self.assertEqual(inherited["ppid"], server.pid)
            self.assertEqual(inherited["argv"], direct["argv"])
            self.assertEqual(inherited["executablePath"], direct["executablePath"])
            self.assertEqual(
                installed_eslint.role_for(inherited, expected, host_generation),
                "eslint-language-server",
            )

            try:
                with mock.patch.object(
                    installed_eslint, "observation_pids", return_value=(server.pid, helper_pid)
                ):
                    installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)

                self.assertEqual(roles, {"eslint-language-server": server.pid})
                self.assertEqual(set(generations), {server.pid})
                server.stdin.write(b"e")
                self.assertTrue(select.select([server.stdout], [], [], 5)[0])
                self.assertEqual(server.stdout.readline(), b"helper-exec\n")
                executed, _, _ = observer.sample_proc(helper_pid, "after helper exec")
                self.assertEqual(executed["startTicks"], inherited["startTicks"])
                self.assertEqual(executed["ppid"], server.pid)
                self.assertNotIn(entry, executed["argv"])
                server.stdin.write(b"x")

                duplicate = subprocess.Popen(
                    [sys.executable, "-c", "import os; os.read(0, 1)", entry],
                    stdin=subprocess.PIPE,
                )
                cleanup.callback(reap, duplicate)
                second, _, _ = observer.sample_proc(duplicate.pid, "second direct ESLint fixture")
                self.assertEqual(second["ppid"], host_pid)
                self.assertEqual(installed_eslint.role_for(second, expected, host_generation), "eslint-language-server")

                with mock.patch.object(
                    installed_eslint, "observation_pids", return_value=(duplicate.pid,)
                ):
                    marker.write_text(f"{host_pid} {host_ticks + 1}\n", encoding="ascii")
                    installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)
                    self.assertEqual(set(generations), {server.pid})

                    marker.write_text(f"{host_pid} {host_ticks}\n", encoding="ascii")
                    with self.assertRaisesRegex(
                        observer.CaptureError,
                        f"More than one eslint-language-server generation.*PIDs {server.pid} and {duplicate.pid}",
                    ):
                        installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)
            finally:
                for generation in generations.values():
                    os.close(generation.pidfd)


    def test_eslint_parent_reparent_wait_requires_a_fresh_live_child(self) -> None:
        strace = shutil.which("strace")
        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")
        host_script = r"""import os, sys

host_fd, child_fd = map(int, sys.argv[1:3])
if os.fork() == 0:
    os.execv(
        sys.executable,
        [sys.executable, "-c",
         "import os, sys; print(os.getppid(), os.getpid(), flush=True); os.read(int(sys.argv[1]), 1)",
         str(child_fd), sys.argv[3]],
    )
os.read(host_fd, 1)
"""

        for retire_child_while_pending in (False, True):
            with (
                self.subTest(retire_child_while_pending=retire_child_while_pending),
                tempfile.TemporaryDirectory() as temporary,
                contextlib.ExitStack() as cleanup,
            ):
                root = pathlib.Path(temporary)
                host_read, host_release = os.pipe()
                child_read, child_release = os.pipe()
                for fd in (host_read, host_release, child_read, child_release):
                    cleanup.callback(os.close, fd)

                executable = os.path.realpath(sys.executable)
                marker = root / "host-generation.txt"
                entry = str(root / "eslintServer.js")
                prefix = installed_eslint.TRACE_PREFIX
                process = subprocess.Popen(
                    [
                        strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                        "-o", str(root / prefix), "--",
                        executable, "-c", host_script, str(host_read), str(child_read), entry,
                    ],
                    pass_fds=(host_read, child_read),
                    stdout=subprocess.PIPE,
                    start_new_session=True,
                )
                expected = {
                    "codeExecutable": executable,
                    "codeCliScript": str(root / "code-cli.js"),
                    "acceptanceDriver": str(root / "driver"),
                    "host": str(root / "host.js"),
                    "userData": str(root / "user"),
                    "extensions": str(root / "extensions"),
                    "hostPidFile": str(marker),
                    "languageServerEntry": str(root / "language-server.js"),
                    "eslintServerEntry": entry,
                }
                generations, roles, tid_groups = {}, {}, {}

                def sample_roles(pids: tuple[int, ...]) -> None:
                    with mock.patch.object(installed_eslint, "observation_pids", return_value=pids):
                        installed_eslint.observe_roles(
                            observer, expected, generations, roles, tid_groups, trace_directory=root,
                        )

                try:
                    self.assertIsNotNone(process.stdout)
                    self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                    host_pid, child_pid = map(int, process.stdout.readline().split())
                    identity = observer.read_proc_kernel_identity(host_pid, "ESLint deferred fixture Host")
                    marker.write_text(f"{host_pid} {identity['startTicks']}\n", encoding="ascii")

                    sample_roles((host_pid, child_pid))
                    self.assertEqual(roles, {"extension-host": host_pid, "eslint-language-server": child_pid})
                    host = generations[host_pid]
                    child = generations[child_pid]
                    original = child.current_proc
                    self.assertIsNotNone(original)
                    self.assertEqual(original["ppid"], host_pid)
                    open_host_trace = observer.scan_trace(root, prefix)
                    self.assertIsNone(observer.raw_process_group_if_complete(host_pid, open_host_trace, tid_groups))

                    os.write(host_release, b"x")
                    deadline = time.monotonic() + 5
                    while True:
                        current = observer.read_proc_kernel_identity(child_pid, "retained ESLint fixture server")
                        trace = observer.scan_trace(root, prefix)
                        closed = observer.raw_process_group_if_complete(host_pid, trace, tid_groups)
                        if current["ppid"] == 1 and closed is not None and host.check_exit():
                            break

                        if time.monotonic() >= deadline:
                            self.fail("The traced Host did not close while its retained server was live under PID 1")

                        time.sleep(0.001)

                    self.assertFalse(child.check_exit())

                    # Delay only the retained Host's first readiness result.
                    with mock.patch.object(host, "check_exit", return_value=False):
                        sample_roles((child_pid,))

                    self.assertFalse(child.parent_transitions)
                    self.assertIs(child.current_proc, original)
                    self.assertEqual(child.installedEslintDeferredParentSample["ppid"], 1)

                    if retire_child_while_pending:
                        os.write(child_release, b"x")
                        self.assertEqual(process.wait(timeout=5), 0)
                        with self.assertRaisesRegex(
                            observer.CaptureError, "exited before its fresh parent sample",
                        ):
                            sample_roles((child_pid,))

                        self.assertFalse(child.parent_transitions)
                        self.assertIs(child.current_proc, original)
                        continue

                    with mock.patch.object(observer, "scan_trace", return_value=open_host_trace):
                        sample_roles((child_pid,))

                    self.assertFalse(child.parent_transitions)
                    self.assertIs(child.current_proc, original)
                    sample_roles((child_pid,))
                    self.assertFalse(hasattr(child, "installedEslintDeferredParentSample"))
                    transition, = child.parent_transitions
                    self.assertEqual(transition["childPid"], child_pid)
                    self.assertEqual(transition["originalParentPid"], host_pid)
                    self.assertEqual(transition["newParentPid"], 1)
                    self.assertEqual(child.current_proc["startTicks"], original["startTicks"])

                    os.write(child_release, b"x")
                    self.assertEqual(process.wait(timeout=5), 0)
                    final_trace = observer.scan_trace(root, prefix, final=True)
                    _, raw_files = observer.trace_files_manifest(root, prefix)
                    self.assertTrue(observer.confirm_traced_exit(host, final_trace, tid_groups))
                    self.assertTrue(observer.confirm_traced_exit(child, final_trace, tid_groups))
                    verified = observer.validate_late_parent_transition(
                        child, host, transition, final_trace, tid_groups, raw_files,
                    )
                    self.assertEqual(verified["creator"]["parentPid"], host_pid)
                    self.assertLess(
                        verified["creatorGroup"]["terminalNs"],
                        observer.utc_time_ns(verified["sampleStartedAt"]),
                    )
                finally:
                    for fd in (host_release, child_release):
                        os.write(fd, b"x")

                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait(timeout=5)
                    finally:
                        for generation in generations.values():
                            os.close(generation.pidfd)
                        if process.stdout is not None:
                            process.stdout.close()


class InstalledHesperiaRoleTests(unittest.TestCase):
    def test_inherited_server_argv_requires_the_marked_direct_parent(self) -> None:
        expected = {
            "codeExecutable": "/editor/code",
            "codeCliScript": "/editor/cli.js",
            "languageServerEntry": "/app/node_modules/@hesperia/language-server/dist/cli.js",
            "nativeRole": "oxlint-language-server",
            "oxlintNodeExecutable": "/node",
            "oxlintBin": "/app/node_modules/oxlint/bin/oxlint",
        }
        process = {"executablePath": "/bun", "argv": ["/bun", expected["languageServerEntry"]], "ppid": 3292}

        self.assertEqual(installed_eslint.role_for(process, expected, (3292, 6803)), "hesperia-language-server")
        self.assertIsNone(installed_eslint.role_for(process, expected, None))
        self.assertIsNone(installed_eslint.role_for({**process, "ppid": 3366}, expected, (3292, 6803)))

    def test_raw_server_exec_is_unique_and_created_by_marked_host(self) -> None:
        entry = "/app/node_modules/@hesperia/language-server/dist/cli.js"
        event = {"path": "/bun", "argv": ["/bun", entry], "trace": {"file": "trace.3366"}, "startNs": 120, "completionNs": 125}
        creator = {"parentTid": 3292, "thread": False, "startNs": 110, "completionNs": 130}
        trace = {
            "execs": {3366: [event], 3420: [{"path": "/tsc", "argv": ["/tsc", "--api"]}]},
            "creations": {3366: [creator], 3420: [{"parentTid": 3366, "thread": False}]},
        }

        # The child's exec may complete before a vfork-style creator returns.
        self.assertIs(installed_eslint.require_unique_hesperia_exec(observer, trace, entry, 3292, 3366, 100, 200), event)

        with self.assertRaisesRegex(observer.CaptureError, "direct marked host"):
            installed_eslint.require_unique_hesperia_exec(observer, trace, entry, 4000, 3366, 100, 200)

        duplicate = {**trace, "execs": {**trace["execs"], 3500: [event]}}

        with self.assertRaisesRegex(observer.CaptureError, "not unique"):
            installed_eslint.require_unique_hesperia_exec(observer, duplicate, entry, 3292, 3366, 100, 200)

        for bad_event, host_exec_end, host_end in (
            ({**event, "startNs": 109}, 100, 200),
            (event, 110, 200),
            (event, 100, 110),
        ):
            with self.subTest(bad_event=bad_event, host_exec_end=host_exec_end, host_end=host_end):
                wrong = {**trace, "execs": {**trace["execs"], 3366: [bad_event]}}

                with self.assertRaisesRegex(observer.CaptureError, "impossible creator timing"):
                    installed_eslint.require_unique_hesperia_exec(observer, wrong, entry, 3292, 3366, host_exec_end, host_end)


    def test_installed_gui_zombie_reparent_requires_a_clean_original_creator_exit(self) -> None:
        base = 1_700_000_000_000_000_000

        def at(offset: int) -> str:
            return f"{(base + offset) // 1_000_000_000}.{(base + offset) % 1_000_000_000:09d}"

        creator_pid, gui_pid, creator_thread, new_parent_pid = 10, 11, 12, 13
        executable = os.path.realpath(pathlib.Path(__file__).parent / "synthetic-code")
        raw_executable = json.dumps(pathlib.Path(executable).as_posix())
        old_parent = {
            "pid": creator_pid,
            "tgid": creator_pid,
            "ppid": 8,
            "startTicks": 500,
            "executablePath": executable,
            "argv": [executable, "/editor/cli.js", "--wait"],
        }
        original_image = {
            "pid": gui_pid,
            "tgid": gui_pid,
            "ppid": creator_pid,
            "startTicks": 501,
            "executablePath": executable,
            "argv": [executable, "--wait"],
        }
        changed = {"pid": gui_pid, "tgid": gui_pid, "ppid": new_parent_pid, "startTicks": 501, "state": "Z"}

        def trace_lines(directory: pathlib.Path, name: str, creator_thread_exit: int, status: int) -> None:
            source = {
                8: [
                    f'{at(1)} execve("/launcher", ["launcher"], []) = 0',
                    f"{at(10)} clone(child_stack=NULL, flags=SIGCHLD) = {creator_pid}",
                    f"{at(240)} +++ exited with 0 +++",
                ],
                creator_pid: [
                    f'{at(20)} execve({raw_executable}, ["code", "/editor/cli.js", "--wait"], []) = 0',
                    f"{at(35)} clone(child_stack=NULL, flags=SIGCHLD) = {gui_pid}",
                    f"{at(40)} clone(child_stack=NULL, flags=CLONE_VM|CLONE_THREAD) = {creator_thread}",
                    f"{at(110)} +++ exited with 0 +++",
                ],
                creator_thread: [f"{at(creator_thread_exit)} +++ exited with {status} +++"],
                gui_pid: [
                    f'{at(45)} execve({raw_executable}, ["code", "--wait"], []) = 0',
                    f"{at(180)} +++ exited with 0 +++",
                ],
            }

            for pid, rows in source.items():
                (directory / f"{name}.{pid}").write_text("\n".join(rows) + "\n", encoding="utf-8")

        def observe(
            proc: dict[str, object], *, live: bool = False, repeat: bool = False
        ) -> observer.Generation:
            generation = observer.Generation(gui_pid, creator_pid, 501, gui_pid, observer.utc_at_ns(base + 60))
            generation.observe(original_image, base + 61, base + 65)
            generation.installedGuiWaitingCreator = {
                "identity": old_parent,
                "sampleStartedNs": base + 66,
                "sampleFinishedNs": base + 67,
            }

            sample = (
                {"return_value": (proc, base + 130, base + 131)}
                if live else
                {"side_effect": observer.ZombieProcSample(gui_pid, "resample", proc)}
            )

            with (
                mock.patch.object(installed_eslint, "read_host_generation", return_value=None),
                mock.patch.object(installed_eslint, "observation_pids", return_value=[gui_pid]),
                mock.patch.object(observer, "pidfd_ready", return_value=False),
                mock.patch.object(observer, "remember_tid_groups"),
                mock.patch.object(time, "time_ns", side_effect=[base + 130, base + 131, base + 160, base + 161]),
                mock.patch.object(observer, "read_proc_kernel_identity", return_value=proc),
                mock.patch.object(observer, "sample_proc", **sample),
            ):
                for _ in range(2 if repeat else 1):
                    installed_eslint.observe_roles(
                        observer, {"hostPidFile": "unused"}, {gui_pid: generation}, {"code-gui": gui_pid}, {}
                    )

            self.assertEqual(generation.ppid, creator_pid)
            self.assertEqual([parent["pid"] for parent in generation.parents], [creator_pid])
            self.assertEqual(generation._terminal_sample[0], original_image)

            return generation

        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)

            for name, terminal, status in (("valid", 120, 0), ("late", 145, 0), ("failed", 120, 1)):
                trace_lines(directory, name, terminal, status)
                trace = observer.scan_trace(directory, name, final=True)
                observer.validate_complete_raw_process_tree(trace)
                generation = observe(changed, repeat=name == "late")
                cli_exec = observer.latest_native_exec(creator_pid, trace, {}, {}, executable)
                gui_exec = observer.latest_native_exec(gui_pid, trace, {}, {}, executable)

                def verify() -> dict[str, object]:
                    return installed_eslint.verify_gui_terminal_parent_change(
                        observer, generation, trace["creations"][gui_pid][0], cli_exec, gui_exec, trace, {}
                    )

                with (
                    self.subTest(name=name),
                    mock.patch.object(observer, "pidfd_ready", return_value=True),
                    mock.patch.object(observer, "utc_now", return_value=observer.utc_at_ns(base + 250)),
                ):
                    if name != "valid":
                        with self.assertRaisesRegex(observer.CaptureError, "clean original CLI exit"):
                            verify()

                        continue

                    evidence = verify()

                    self.assertEqual(evidence["identity"], changed)
                    self.assertEqual(evidence["originalCreator"]["pid"], creator_pid)
                    self.assertEqual(evidence["originalCreator"]["startTicks"], 500)
                    self.assertEqual(evidence["originalCreator"]["retiredTids"], [creator_pid, creator_thread])
                    self.assertEqual(evidence["originalCreator"]["rawTerminalNs"], base + terminal)

        with self.assertRaisesRegex(observer.CaptureError, "PID generation changed"):
            observe({**changed, "startTicks": 502})

        with self.assertRaisesRegex(observer.CaptureError, "changed parent without supported live evidence"):
            observe({**original_image, "ppid": new_parent_pid}, live=True)


    def test_installed_gui_live_parent_sample_stays_unadmitted_until_traced_exit(self) -> None:
        strace = shutil.which("strace")
        self.assertIsNotNone(strace, "the Linux observer owner requires the prepared strace runtime")

        with tempfile.TemporaryDirectory() as temporary, contextlib.ExitStack() as descriptors:
            root = pathlib.Path(temporary)
            cli = root / "waiting-cli.py"
            gui_script = root / "gui.py"
            executable = os.path.realpath(sys.executable)
            expected = {
                "codeExecutable": executable,
                "codeCliScript": str(cli),
                "acceptanceDriver": str(root / "driver"),
                "host": str(root / "host.js"),
                "userData": str(root / "user"),
                "extensions": str(root / "extensions"),
                "hostPidFile": str(root / "no-host-pid"),
                "languageServerEntry": str(root / "language-server.js"),
                "eslintServerEntry": str(root / "eslint-server.js"),
            }
            flags = [
                "--wait",
                f"--extensionDevelopmentPath={expected['acceptanceDriver']}",
                f"--extensionTestsPath={expected['host']}",
                f"--user-data-dir={expected['userData']}",
                f"--extensions-dir={expected['extensions']}",
            ]
            cli_read, cli_release = os.pipe()
            gui_read, gui_release = os.pipe()

            for fd in (cli_read, cli_release, gui_read, gui_release):
                descriptors.callback(os.close, fd)

            cli.write_text(
                "import os, sys\n"
                "cli_read, gui_read = map(int, sys.argv[1:3])\n"
                "if os.fork() == 0:\n"
                "    os.execv(sys.executable, [sys.executable, sys.argv[3], "
                "str(os.getppid()), str(gui_read), *sys.argv[4:]])\n"
                "os.read(cli_read, 1)\n",
                encoding="utf-8",
            )
            gui_script.write_text(
                "import os, sys\n"
                "os.write(1, f'{sys.argv[1]} {os.getpid()}\\n'.encode())\n"
                "os.read(int(sys.argv[2]), 1)\n",
                encoding="utf-8",
            )
            launcher = root / "launcher.py"
            launcher.write_text(
                "import os, sys\n"
                "child = os.fork()\n"
                "if child == 0:\n"
                "    os.execv(sys.executable, [sys.executable, *sys.argv[1:]])\n"
                "_, status = os.waitpid(child, 0)\n"
                "sys.exit(os.waitstatus_to_exitcode(status))\n",
                encoding="utf-8",
            )
            prefix = installed_eslint.TRACE_PREFIX
            process = subprocess.Popen(
                [
                    strace, "-ff", "-ttt", "-v", "-s", "8192", "-e", "trace=%process",
                    "-o", str(root / prefix), "--",
                    executable, str(launcher), str(cli), str(cli_read), str(gui_read), str(gui_script), *flags,
                ],
                pass_fds=(cli_read, gui_read),
                stdout=subprocess.PIPE,
                start_new_session=True,
            )

            try:
                self.assertIsNotNone(process.stdout)
                self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                cli_pid, gui_pid = map(int, process.stdout.readline().split())
                generations, roles, tid_groups = {}, {}, {}

                def observe_gui() -> None:
                    with mock.patch.object(installed_eslint, "observation_pids", return_value=(gui_pid,)):
                        installed_eslint.observe_roles(observer, expected, generations, roles, tid_groups)

                observe_gui()
                self.assertEqual(roles, {"code-gui": gui_pid})
                generation = generations[gui_pid]
                descriptors.callback(os.close, generation.pidfd)
                initial = generation._complete_sample()
                self.assertIsNotNone(initial)
                self.assertEqual(generation.ppid, cli_pid)
                os.write(cli_release, b"x")

                deadline = time.monotonic() + 5

                while True:
                    trace = observer.scan_trace(root, prefix)
                    creator_closed = observer.raw_process_group_if_complete(cli_pid, trace, tid_groups)
                    adopted = observer.read_proc_kernel_identity(gui_pid, "live installed GUI fixture")

                    if creator_closed is not None and adopted["ppid"] == 1:
                        break

                    if time.monotonic() >= deadline:
                        self.fail("The waiting CLI did not produce a traced exit and live PID 1 adoption")

                    time.sleep(0.001)

                self.assertFalse(generation.check_exit())
                observe_gui()
                observe_gui()
                self.assertFalse(generation.check_exit())
                self.assertEqual(generation.ppid, cli_pid)
                self.assertEqual([parent["pid"] for parent in generation.parents], [cli_pid])
                self.assertIsNone(generation._complete_sample())
                self.assertEqual(generation._terminal_sample, initial)
                pending = generation.installedGuiDeferredParentSample
                self.assertEqual(pending["identity"]["ppid"], 1)
                self.assertEqual(pending["namespaceInit"]["pid"], 1)

                def verify(trace: dict[str, Any]) -> dict[str, Any]:
                    creator, = trace["creations"][gui_pid]
                    cli_exec = observer.latest_native_exec(cli_pid, trace, tid_groups, generations, executable)
                    gui_exec = observer.latest_native_exec(gui_pid, trace, tid_groups, generations, executable)
                    self.assertIsNotNone(cli_exec)
                    self.assertIsNotNone(gui_exec)
                    cli_creator, = trace["creations"][cli_pid]
                    self.assertFalse(cli_creator["thread"])
                    self.assertTrue(observer.raw_process_creation_is_supported(cli_creator))
                    self.assertLess(observer.raw_trace_tid_birth_ns(cli_pid, trace), cli_exec["completionNs"])
                    return installed_eslint.verify_gui_terminal_parent_change(
                        observer, generation, creator, cli_exec, gui_exec, trace, tid_groups,
                        deferred_live=pending,
                    )

                with self.assertRaisesRegex(observer.CaptureError, "incomplete traced TID closure"):
                    verify(observer.scan_trace(root, prefix))

                os.write(gui_release, b"x")
                self.assertEqual(process.wait(timeout=5), 0)
                self.assertTrue(observer.pidfd_ready(generation.pidfd))
                trace = observer.scan_trace(root, prefix, final=True)
                trace_root = observer.validate_complete_raw_process_tree(trace)
                cli_creator, = trace["creations"][cli_pid]
                self.assertEqual(observer.raw_trace_tgid(cli_creator["parentTid"], trace), trace_root)
                proof = verify(trace)
                self.assertEqual(proof["originalCreator"]["pid"], cli_pid)
                self.assertEqual(proof["identity"]["pid"], gui_pid)
            finally:
                if process.poll() is None:
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(process.pid, signal.SIGKILL)

                    process.wait(timeout=5)

                if process.stdout is not None:
                    process.stdout.close()


class TracedFilesTests(unittest.TestCase):
    def test_same_lexical_path_repeated_by_one_glob_is_one_pid(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            path = directory / "native-process-trace.99"

            path.write_bytes(b"1790956887.385730 +++ killed by SIGKILL +++\n")

            original_glob = pathlib.Path.glob

            def repeat_real_target(path_directory: pathlib.Path, pattern: str):
                entries = list(original_glob(path_directory, pattern))

                if path_directory == directory and pattern == "native-process-trace.*":
                    return iter(entries + entries)

                return iter(entries)

            with mock.patch.object(pathlib.Path, "glob", repeat_real_target):
                result = observer.scan_trace(directory, "native-process-trace", final=True)

        self.assertEqual(len(result["files"]), 1)

        self.assertEqual(result["exits"][99]["outcome"], {"kind": "signal", "signal": "SIGKILL"})

    def test_distinct_spellings_for_one_pid_remain_ambiguous(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            first = directory / "native-process-trace.99"
            second = directory / "native-process-trace.099"

            first.touch()

            second.touch()

            with self.assertRaisesRegex(observer.CaptureError, "Ambiguous strace output PID: 99"):
                observer.traced_files(directory, "native-process-trace")

    def test_invalid_suffix_and_nonpositive_pid_remain_rejected(self) -> None:
        for name, expected in (
            ("native-process-trace.nope", "Unexpected strace output name"),
            ("native-process-trace.0", "Ambiguous strace output PID: 0"),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                directory = pathlib.Path(temporary)

                (directory / name).touch()

                with self.assertRaisesRegex(observer.CaptureError, expected):
                    observer.traced_files(directory, "native-process-trace")


class RawProcessCreationParsingTests(unittest.TestCase):
    def test_cancelled_process_creator_keeps_original_group_unproved(self) -> None:
        creators = (
            "clone(child_stack=NULL, flags=SIGCHLD)",
            "clone3({flags=CLONE_VM|CLONE_VFORK}, 88)",
            "fork()",
            "vfork()",
        )

        for syscall in (*creators, "read(3, NULL, 1)"):
            with self.subTest(syscall=syscall), tempfile.TemporaryDirectory() as temporary:
                directory = pathlib.Path(temporary)
                prefix = "native-process-trace"
                (directory / f"{prefix}.4100").write_text(
                    "100.000000 clone(child_stack=NULL, flags=CLONE_VM|CLONE_THREAD|SIGCHLD) = 4101\n"
                    "100.005000 +++ exited with 0 +++\n",
                    encoding="utf-8",
                )
                (directory / f"{prefix}.4101").write_text(
                    f"100.001000 {syscall} <unfinished ...>\n"
                    "100.003000 +++ exited with 0 +++\n",
                    encoding="utf-8",
                )
                (directory / f"{prefix}.4200").write_text(
                    "100.002000 exit_group(0) <unfinished ...>\n"
                    "100.004000 +++ exited with 0 +++\n",
                    encoding="utf-8",
                )
                (directory / f"{prefix}.4300").write_text(
                    "100.002500 clone3({flags=CLONE_VM|CLONE_VFORK}, 88) <unfinished ...>\n"
                    "100.004500 +++ exited with 0 +++\n",
                    encoding="utf-8",
                )

                trace = observer.scan_trace(directory, prefix, final=True)
                closure = observer.raw_process_group_if_complete(4100, trace, {})

                self.assertIsNotNone(closure)
                self.assertEqual(closure, ({4100, 4101}, 100_005_000_000))
                self.assertFalse(
                    installed_eslint.original_host_group_closed_before_sample(
                        observer, 4100, trace, {}, closure[1]
                    )
                )

                creator_cancelled = syscall in creators
                self.assertEqual(
                    installed_eslint.cancelled_process_creator_in_group(
                        observer, 4100, trace, {}
                    ),
                    creator_cancelled,
                )
                self.assertEqual(
                    installed_eslint.original_host_group_closed_before_sample(
                        observer, 4100, trace, {}, 101_000_000_000
                    ),
                    not creator_cancelled,
                )
                self.assertTrue(
                    installed_eslint.cancelled_process_creator_in_group(
                        observer, 4100, trace, {4300: 4100}
                    )
                )

    def test_exec_payload_does_not_create_process_edges(self) -> None:
        argv = ["/fixture", "literal fork()", "clone(child_stack=NULL) = 999"]
        environment = ["FIXTURE=vfork()"]

        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            (directory / "native-process-trace.4100").write_text(
                '100.000000 execve("/launcher", ["launcher"], []) = 0\n'
                "100.001000 clone(child_stack=NULL, flags=SIGCHLD <unfinished ...>\n"
                "100.003000 <... clone resumed>) = 4101\n"
                "100.007000 +++ exited with 0 +++\n",
                encoding="utf-8",
            )
            (directory / "native-process-trace.4101").write_text(
                f'100.004000 execve("/fixture", {json.dumps(argv)}, {json.dumps(environment)}) = 0\n'
                "100.005000 +++ exited with 0 +++\n",
                encoding="utf-8",
            )
            trace = observer.scan_trace(directory, "native-process-trace", final=True)
            self.assertEqual(observer.validate_complete_raw_process_tree(trace), 4100)

        self.assertEqual(set(trace["creations"]), {4101})
        edge, = trace["creations"][4101]
        self.assertEqual(edge["parentTid"], 4100)
        self.assertEqual((edge["startNs"], edge["completionNs"]), (100_001_000_000, 100_003_000_000))
        self.assertTrue(observer.raw_process_creation_is_supported(edge))
        event, = trace["execs"][4101]
        self.assertEqual(event["argv"], argv)

    def test_zero_result_on_an_actual_creation_record_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            (directory / "native-process-trace.4100").write_text(
                "100.001000 clone(child_stack=NULL, flags=SIGCHLD) = 0\n",
                encoding="utf-8",
            )

            with self.assertRaisesRegex(observer.CaptureError, "Invalid traced child PID"):
                observer.scan_trace(directory, "native-process-trace", final=True)

    def test_final_clone_flags_are_admitted_without_widening_image_inheritance(self) -> None:
        """Parser-format fixtures only; these do not prove native provenance or admission."""
        trace_lines = (
            "1791049502.153915 clone(child_stack=0x7d870af99ff0, flags=CLONE_VM|CLONE_VFORK|SIGCHLD) = 1499",
            "1791049502.153916 clone(child_stack=0x7d870af99ff0, flags=SIGCHLD) = 1500",
            "1791049502.153917 clone(child_stack=0x7d870af99ff0, flags=CLONE_PARENT|SIGCHLD) = 1501",
            "1791945357.564154 clone3({flags=CLONE_VM|CLONE_VFORK|CLONE_CLEAR_SIGHAND, exit_signal=SIGCHLD, stack=0x7f71f84f9000, stack_size=0x9000}, 88) = 32166",
            *(
                f"1791945357.565000 clone3({{flags=CLONE_VM|CLONE_VFORK|CLONE_CLEAR_SIGHAND|{flag}, exit_signal=SIGCHLD}}, 88) = {pid}"
                for pid, flag in enumerate(
                    ("CLONE_SIGHAND", "CLONE_PARENT", "CLONE_NEWPID", "CLONE_THREAD", "0x80000000"),
                    start=32167,
                )
            ),
        )
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)

            (directory / "native-process-trace.1498").write_text(
                "\n".join(trace_lines) + "\n",
                encoding="utf-8",
            )

            trace = observer.scan_trace(directory, "native-process-trace", final=True)

        vm_vfork_edge = trace["creations"][1499][0]

        self.assertTrue(observer.raw_process_creation_is_supported(vm_vfork_edge))

        self.assertFalse(vm_vfork_edge["imageInheritanceSafe"])

        image_safe_edge = trace["creations"][1500][0]

        self.assertTrue(observer.raw_process_creation_is_supported(image_safe_edge))

        self.assertTrue(image_safe_edge["imageInheritanceSafe"])

        parent_changing_edge = trace["creations"][1501][0]

        self.assertFalse(observer.raw_process_creation_is_supported(parent_changing_edge))

        clear_sighand_edge = trace["creations"][32166][0]

        self.assertTrue(observer.raw_process_creation_is_supported(clear_sighand_edge))

        self.assertFalse(clear_sighand_edge["imageInheritanceSafe"])

        for pid in range(32167, 32172):
            with self.subTest(pid=pid):
                self.assertFalse(observer.raw_process_creation_is_supported(trace["creations"][pid][0]))


class EditorResultCopyTests(unittest.TestCase):
    def test_report_copy_does_not_depend_on_metadata_and_rejects_content_changes(self) -> None:
        payload = b'{"passed":true,"checks":["binary report bytes"]}\n'
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)

            def report_paths(name: str) -> tuple[pathlib.Path, pathlib.Path]:
                case = root / name
                source = case / "workspace" / "editor-result.json"
                destination = case / "output" / "editor-result.json"

                source.parent.mkdir(parents=True)

                destination.parent.mkdir()

                source.write_bytes(payload)

                return source, destination

            with self.subTest(case="old copy2 exposes the metadata fault"):
                source, destination = report_paths("old-copy2")
                metadata_calls: list[tuple[str, str]] = []

                def deny_metadata(src, dst, **kwargs) -> None:
                    metadata_calls.append((str(src), str(dst)))

                    raise PermissionError(1, "injected report metadata denial", str(src), str(dst))

                with mock.patch.object(observer.shutil, "copystat", side_effect=deny_metadata):
                    with self.assertRaises(PermissionError) as raised:
                        observer.shutil.copy2(source, destination)

                self.assertEqual(raised.exception.errno, 1)

                self.assertTrue(metadata_calls)

                self.assertEqual(destination.read_bytes(), payload)

            with self.subTest(case="content copy survives metadata fault"):
                source, destination = report_paths("verified-copy")
                with mock.patch.object(
                    observer.shutil,
                    "copystat",
                    side_effect=PermissionError(1, "metadata must not be required"),
                ):
                    identity = observer._copy_editor_result(source, destination)

                self.assertEqual(destination.read_bytes(), payload)

                self.assertEqual(identity["sourceBefore"], identity["sourceAfter"])

                self.assertEqual(identity["sourceBefore"], identity["destinationIdentity"])

            with self.subTest(case="destination corruption is rejected"):
                source, destination = report_paths("corrupt-copy")
                copyfile = observer.shutil.copyfile

                def corrupt_destination(src, dst):
                    result = copyfile(src, dst)

                    pathlib.Path(dst).write_bytes(pathlib.Path(dst).read_bytes() + b"corrupt")

                    return result

                with mock.patch.object(observer.shutil, "copyfile", side_effect=corrupt_destination):
                    with self.assertRaisesRegex(observer.CaptureError, "does not match its source"):
                        observer._copy_editor_result(source, destination)

            with self.subTest(case="source drift during copy is rejected"):
                source, destination = report_paths("source-drift")
                copyfile = observer.shutil.copyfile

                def change_source(src, dst):
                    result = copyfile(src, dst)
                    with pathlib.Path(src).open("ab") as stream:
                        stream.write(b"changed")
                    return result

                with mock.patch.object(observer.shutil, "copyfile", side_effect=change_source):
                    with self.assertRaisesRegex(observer.CaptureError, "changed while copying"):
                        observer._copy_editor_result(source, destination)


class EditorLogRetentionTests(unittest.TestCase):
    def make_inputs(self):
        temporary = tempfile.TemporaryDirectory()
        root = pathlib.Path(temporary.name)
        user_data = root / "user-data"

        user_data.mkdir()

        extension_directory = root / "extension"

        extension_directory.mkdir()

        extension_path = extension_directory / "extension.cjs"

        extension_path.write_bytes(b"extension")

        stdout_path = root / "editor-stdout.log"
        stderr_path = root / "editor-stderr.log"

        stdout_path.write_bytes(b"stdout\x00with\r\nbytes\xff")

        stderr_path.write_bytes(b"stderr\x00with\r\nbytes\xfe")

        return temporary, user_data, stdout_path, stderr_path, extension_path

    def retention(
        self,
        user_data: pathlib.Path,
        stdout_path: pathlib.Path,
        stderr_path: pathlib.Path,
        extension_path: pathlib.Path,
        *,
        primary_passed: bool = True,
        primary_failure: str = "",
    ) -> dict[str, object]:
        return observer._retain_editor_logs(
            user_data,
            stdout_path,
            stderr_path,
            extension_path,
            primary_passed=primary_passed,
            primary_failure=primary_failure,
        )

    def evidence_directory(self, extension_path: pathlib.Path) -> pathlib.Path:
        return extension_path.parent / "editor-evidence" / "logs"

    def test_nonempty_binary_streams_are_content_verified_without_metadata_copy(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        with mock.patch.object(observer.shutil, "copystat", side_effect=PermissionError("metadata copy denied")):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        evidence = self.evidence_directory(extension_path)

        self.assertEqual(result["rawStreamErrors"], [])

        self.assertTrue(result["retentionPassed"])

        for source in (stdout_path, stderr_path):
            destination = evidence / source.name

            self.assertEqual(destination.read_bytes(), source.read_bytes())

            stream = result["streams"][source.name]

            self.assertTrue(stream["verified"])

            self.assertEqual(stream["sourceBefore"], stream["sourceAfter"])

            self.assertEqual(stream["sourceBefore"], stream["destinationIdentity"])

        receipt_path = evidence / "editor-log-retention.json"
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))

        self.assertEqual(receipt["retentionPassed"], result["retentionPassed"])

        self.assertEqual(receipt["streams"][stdout_path.name], result["streams"][stdout_path.name])

    def test_optional_log_tree_is_copied_before_raw_streams_overwrite_members(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        (user_data / "logs").mkdir()

        (user_data / "logs" / "renderer.log").write_bytes(b"optional VS Code log")

        (user_data / "logs" / stdout_path.name).write_bytes(b"old tree stdout")

        (user_data / "logs" / stderr_path.name).write_bytes(b"old tree stderr")

        result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        evidence = self.evidence_directory(extension_path)

        self.assertIsNone(result["optionalLogTree"]["error"])

        self.assertTrue(result["optionalLogTree"]["attempted"])

        self.assertEqual((evidence / stdout_path.name).read_bytes(), stdout_path.read_bytes())

        self.assertEqual((evidence / stderr_path.name).read_bytes(), stderr_path.read_bytes())

        self.assertEqual((evidence / "renderer.log").read_bytes(), b"optional VS Code log")

    def test_optional_log_tree_error_does_not_skip_raw_streams(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        (user_data / "logs").mkdir()

        (user_data / "logs" / "renderer.log").write_bytes(b"optional VS Code log")

        with mock.patch.object(observer.shutil, "copytree", side_effect=PermissionError("optional tree denied")):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        evidence = self.evidence_directory(extension_path)

        self.assertEqual(result["optionalLogTree"]["error"], "optional tree denied")

        self.assertEqual(result["rawStreamErrors"], [])

        self.assertTrue(result["retentionPassed"])

        self.assertEqual((evidence / stdout_path.name).read_bytes(), stdout_path.read_bytes())

        self.assertEqual((evidence / stderr_path.name).read_bytes(), stderr_path.read_bytes())

    def test_first_stream_failure_does_not_skip_second_stream_and_fails_required_retention(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        copyfile = observer.shutil.copyfile

        def fail_stdout(source: pathlib.Path, destination: pathlib.Path) -> str:
            if pathlib.Path(source) == stdout_path:
                raise PermissionError("stdout copy denied")

            return copyfile(source, destination)

        with mock.patch.object(observer.shutil, "copyfile", side_effect=fail_stdout):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        evidence = self.evidence_directory(extension_path)

        self.assertFalse((evidence / stdout_path.name).exists())

        self.assertEqual((evidence / stderr_path.name).read_bytes(), stderr_path.read_bytes())

        self.assertFalse(result["retentionPassed"])

        self.assertEqual(len(result["rawStreamErrors"]), 1)

        self.assertIn("stdout copy denied", result["rawStreamErrors"][0])

    def test_destination_corruption_fails_content_verification(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        copyfile = observer.shutil.copyfile

        def corrupt_stdout(source: pathlib.Path, destination: pathlib.Path) -> str:
            result = copyfile(source, destination)

            if pathlib.Path(source) == stdout_path:
                pathlib.Path(destination).write_bytes(pathlib.Path(destination).read_bytes() + b"corrupt")

            return result

        with mock.patch.object(observer.shutil, "copyfile", side_effect=corrupt_stdout):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        stdout = result["streams"][stdout_path.name]

        self.assertFalse(stdout["verified"])

        self.assertIn("does not match", stdout["error"])

        self.assertFalse(result["retentionPassed"])

        self.assertTrue(result["rawStreamErrors"])

    def test_source_change_during_copy_fails_content_verification(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        copyfile = observer.shutil.copyfile

        def change_stdout(source: pathlib.Path, destination: pathlib.Path) -> str:
            result = copyfile(source, destination)

            if pathlib.Path(source) == stdout_path:
                with stdout_path.open("ab") as stream:
                    stream.write(b"changed")

            return result

        with mock.patch.object(observer.shutil, "copyfile", side_effect=change_stdout):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        stdout = result["streams"][stdout_path.name]

        self.assertFalse(stdout["verified"])

        self.assertNotEqual(stdout["sourceBefore"], stdout["sourceAfter"])

        self.assertFalse(result["retentionPassed"])

        self.assertTrue(result["rawStreamErrors"])

    def test_primary_failure_is_preserved_when_raw_retention_also_fails(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        copyfile = observer.shutil.copyfile

        def fail_stdout(source: pathlib.Path, destination: pathlib.Path) -> str:
            if pathlib.Path(source) == stdout_path:
                raise PermissionError("stdout copy denied")

            return copyfile(source, destination)

        with mock.patch.object(observer.shutil, "copyfile", side_effect=fail_stdout):
            result = self.retention(
                user_data,
                stdout_path,
                stderr_path,
                extension_path,
                primary_passed=False,
                primary_failure="original editor assertion failed",
            )

        self.assertFalse(result["primaryPassed"])

        self.assertEqual(result["primaryFailure"], "original editor assertion failed")

        self.assertFalse(result["retentionPassed"])

        self.assertTrue(result["rawStreamErrors"])

        self.assertIn("stdout copy denied", result["streams"][stdout_path.name]["error"])

        self.assertTrue((self.evidence_directory(extension_path) / stderr_path.name).is_file())

        receipt = json.loads(
            (self.evidence_directory(extension_path) / "editor-log-retention.json").read_text(encoding="utf-8")
        )

        self.assertEqual(receipt["primaryFailure"], "original editor assertion failed")

        self.assertFalse(receipt["retentionPassed"])

    def test_receipt_write_error_is_secondary_to_verified_streams(self) -> None:
        temporary, user_data, stdout_path, stderr_path, extension_path = self.make_inputs()

        self.addCleanup(temporary.cleanup)

        stderr = io.StringIO()
        with (
            mock.patch.object(observer, "write_json", side_effect=PermissionError("receipt denied")),
            contextlib.redirect_stderr(stderr),
        ):
            result = self.retention(user_data, stdout_path, stderr_path, extension_path)

        self.assertEqual(result["rawStreamErrors"], [])

        self.assertTrue(result["retentionPassed"])

        self.assertTrue(result["streams"][stdout_path.name]["verified"])

        self.assertTrue(result["streams"][stderr_path.name]["verified"])

        self.assertIn("editorLogRetentionReceiptFailure", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
