"""Linux-only supervisor for the installed Workerd shutdown refusal control."""

import ctypes
import hashlib
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import selectors
import signal
import socket
import stat
import subprocess
import sys
import time


READINESS = re.compile(rb"^Hesperia preview: http://127\.0\.0\.1:([0-9]+)/(?=\r?\n)", re.M)
SHUTDOWN_FAILURE = (
    b"Workerd preview shutdown failed; staging is retained if process exit was not confirmed"
)
PR_SET_CHILD_SUBREAPER = 36
PR_SET_PDEATHSIG = 1
SHUTDOWN_WAIT_SECONDS = 5
RECOVERY_TIMEOUT_SECONDS = 32
supervisor_termination_requested = False
ancestor_termination_requested = False


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def process_record(pid):
    source = Path(f"/proc/{pid}/stat").read_text()
    fields = source[source.rindex(") ") + 2 :].split()
    return fields[0], int(fields[1]), int(fields[19])


def all_threads_stopped(pid):
    tasks = list(Path(f"/proc/{pid}/task").iterdir())
    if not tasks:
        return False
    for task in tasks:
        try:
            source = (task / "stat").read_text()
        except FileNotFoundError:
            return False
        if source[source.rindex(") ") + 2] != "T":
            return False
    return True


def child_of(cli_pid):
    children = direct_children(cli_pid)
    require(len(children) == 1, "The original CLI does not own exactly one live child")
    return children.pop()


def check_command(pid, executable, arguments, cwd):
    proc = Path(f"/proc/{pid}")
    require((proc / "exe").resolve(strict=True) == executable, "Unexpected process executable")
    require((proc / "cwd").resolve(strict=True) == cwd, "Unexpected process working directory")
    expected = b"".join(os.fsencode(arg) + b"\0" for arg in arguments)
    require((proc / "cmdline").read_bytes() == expected, "Unexpected process arguments")


def digest(path):
    with path.open("rb") as contents:
        return hashlib.file_digest(contents, "sha256").hexdigest()


def stage_record(stage):
    root = stage.lstat()
    require(stat.S_ISDIR(root.st_mode), "The stage is not the original real directory")
    require({path.name for path in stage.iterdir()} == {"modules", "workerd.capnp"}, "Stage roster changed")
    config = stage / "workerd.capnp"
    modules = stage / "modules"
    module_root = modules.lstat()
    require(stat.S_ISDIR(module_root.st_mode), "The stage modules escaped their directory")
    entries = sorted(modules.iterdir())
    require(entries, "The installed stage has no application registrations")
    rows = {}
    for path in [config, *entries]:
        entry = path.lstat()
        require(stat.S_ISREG(entry.st_mode), "Unexpected non-file in the Workerd stage")
        rows[str(path.relative_to(stage))] = (entry.st_dev, entry.st_ino, digest(path))
    return root.st_dev, root.st_ino, rows, (module_root.st_dev, module_root.st_ino)


def bound_workerd(cli, worker_fd, pid, start, worker, args, stage, before, paused):
    require(not exited(worker_fd, 0), "The original Workerd already exited")
    state, parent, generation = process_record(pid)
    adopted = paused and parent == os.getpid() and cli.poll() is not None
    require(generation == start and (parent == cli.pid or adopted), "Workerd generation or owner changed")
    require((state == "T") == paused, "Workerd did not have the expected execution state")
    if paused:
        require(all_threads_stopped(pid), "A thread of the original Workerd was active")
    check_command(pid, worker, args, stage)
    require(stage_record(stage) == before, "The original Workerd staging changed")


def exited(pidfd, timeout):
    with selectors.DefaultSelector() as selector:
        selector.register(pidfd, selectors.EVENT_READ)
        return bool(selector.select(timeout))


def pending_termination(pid):
    # SIGTERM is process-directed. It cannot have run a handler in a group-stopped process.
    status = Path(f"/proc/{pid}/status").read_text()
    pending = next(line for line in status.splitlines() if line.startswith("ShdPnd:"))
    return bool(int(pending.split()[1], 16) & (1 << (signal.SIGTERM - 1)))


def read_cli(cli, selector, streams, until, timeout):
    deadline = time.monotonic() + timeout
    while not until():
        check_supervisor_current()
        remaining = deadline - time.monotonic()
        require(remaining > 0, "The installed CLI did not reach the expected observation")
        for key, _ in selector.select(min(remaining, 0.05)):
            chunk = os.read(key.fd, 65536)
            if not chunk:
                selector.unregister(key.fileobj)
                continue
            output = streams[key.data]
            output.extend(chunk)
            require(len(output) <= 1024 * 1024, "Installed CLI output exceeded the fixture bound")
        cli.poll()
    check_supervisor_current()


def send_if_live(pidfd, kind):
    if exited(pidfd, 0):
        return
    try:
        signal.pidfd_send_signal(pidfd, kind)
    except ProcessLookupError:
        # The exact pidfd target exited between polling and signaling.
        return


def reap_worker(worker_fd, worker_pid):
    if not exited(worker_fd, 7):
        send_if_live(worker_fd, signal.SIGTERM)
    if not exited(worker_fd, 3):
        # This exact, verified disposable child is the only emergency target.
        send_if_live(worker_fd, signal.SIGKILL)
        require(exited(worker_fd, 3), "The original Workerd did not retire")
        forced = True
    else:
        forced = False
    try:
        result = os.waitid(os.P_PIDFD, worker_fd, os.WEXITED | os.WNOHANG)
        require(result is not None and result.si_pid == worker_pid, "Could not reap adopted Workerd")
    except ChildProcessError:
        require(not Path(f"/proc/{worker_pid}").exists(), "Workerd still exists without reaping proof")
    require(not forced, "The original Workerd required emergency retirement")


def check_origin(output):
    port = int(READINESS.search(output).group(1))
    connection = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request("GET", "/dashboard/raw?action=state&id=workerd-shutdown-control")
        response = connection.getresponse()
        require(
            response.status == 200 and response.read(64) == b"unobserved",
            "The original Workerd did not serve the mounted route",
        )
    finally:
        connection.close()


def enable_subreaper():
    require(sys.platform == "linux" and os.uname().machine == "x86_64", "Linux x64 is required")
    libc = ctypes.CDLL(None, use_errno=True)
    require(libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) == 0, "Could not become a child subreaper")
    require(hasattr(os, "P_PIDFD") and hasattr(signal, "pidfd_send_signal"), "Linux pidfds are required")
    os.close(os.pidfd_open(os.getpid()))
    return libc


def start_waiting_cli(argv, application):
    launch_read, launch_write = os.pipe()
    try:
        cli = subprocess.Popen(
            [
                sys.executable, "-I", "-B", __file__, "--release-cli",
                str(launch_read), *argv,
            ],
            cwd=application,
            pass_fds=(launch_read,),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except BaseException:
        os.close(launch_write)
        raise
    finally:
        os.close(launch_read)
    return cli, launch_write


def publish_handle(channel, phase, pidfd):
    channel.settimeout(2)
    require(socket.send_fds(channel, [phase], [pidfd]) == len(phase), "Incomplete recovery handoff")
    require(channel.recv(len(phase)) == phase, "The ancestor did not acknowledge the process handle")


def receive_handle(channel, phase, timeout):
    deadline = time.monotonic() + timeout
    while not ancestor_termination_requested:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        channel.settimeout(min(remaining, 0.05))
        try:
            message, descriptors, flags, _ = socket.recv_fds(channel, len(phase), 1)
        except TimeoutError:
            continue
        except ConnectionResetError:
            return None
        if message == phase and len(descriptors) == 1 and not flags & (socket.MSG_CTRUNC | socket.MSG_TRUNC):
            return descriptors[0]
        for fd in descriptors:
            os.close(fd)
        if not message:
            return None
        raise RuntimeError("Unexpected original process handoff")
    return None


def acknowledge_handle(channel, phase):
    try:
        channel.sendall(phase)
    except (BrokenPipeError, ConnectionResetError):
        # The recovery ancestor still owns the received handle after peer loss.
        return False
    return True


def release_cli(arguments):
    launch_read = int(arguments[0])
    argv = arguments[1:]
    try:
        admitted = os.read(launch_read, 1) == b"1"
    finally:
        os.close(launch_read)
    require(admitted, "The recovery ancestor did not admit the original CLI launch")
    os.execv(argv[0], argv)


def reap_if_adopted(pidfd):
    require(exited(pidfd, 0), "Original fixture process is still running")
    try:
        status = os.waitid(os.P_PIDFD, pidfd, os.WEXITED | os.WNOHANG)
        require(status is not None, "The adopted fixture process is not waitable")
    except ChildProcessError:
        info = Path(f"/proc/self/fdinfo/{pidfd}").read_text().splitlines()
        reaped = any(line.split() == ["Pid:", "-1"] for line in info)
        require(reaped, "The original process was neither adopted nor reaped")


def recover_originals(cli_fd, worker_fd):
    errors = []
    requests = (
        (worker_fd, signal.SIGCONT),
        (worker_fd, signal.SIGTERM),
        (cli_fd, signal.SIGTERM),
    )
    for pidfd, requested in requests:
        if pidfd is None:
            continue
        try:
            send_if_live(pidfd, requested)
        except Exception as error:
            errors.append(error)

    for pidfd in (cli_fd, worker_fd):
        if pidfd is None:
            continue
        try:
            if not exited(pidfd, 4):
                send_if_live(pidfd, signal.SIGKILL)
                require(exited(pidfd, 3), "A fixture process survived emergency retirement")
            reap_if_adopted(pidfd)
        except Exception as error:
            errors.append(error)

    if errors:
        raise ExceptionGroup("Original Workerd process recovery remains unproved", errors)


def wait_supervisor(pid, pidfd, timeout):
    deadline = time.monotonic() + timeout
    completed_within_deadline = False
    while not ancestor_termination_requested:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        if exited(pidfd, min(remaining, 0.05)):
            completed_within_deadline = time.monotonic() < deadline
            break
    if not completed_within_deadline and not exited(pidfd, 0):
        send_if_live(pidfd, signal.SIGTERM)
        if not exited(pidfd, 2):
            send_if_live(pidfd, signal.SIGKILL)
            require(exited(pidfd, 3), "The fixture supervisor did not retire")
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status), not completed_within_deadline


def pidfd_target_pid(pidfd):
    """Read the positive PID still associated with an open Linux pidfd."""
    rows = Path(f"/proc/self/fdinfo/{pidfd}").read_text().splitlines()
    matches = [row.split() for row in rows if row.startswith("Pid:")]
    require(len(matches) == 1 and len(matches[0]) == 2, "The original process handle is not a pidfd")
    pid = int(matches[0][1])
    require(pid > 0, "The original process handle no longer names a live generation")
    return pid


def direct_children(parent_pid):
    """Enumerate only children of the known CLI or this recovery subreaper."""
    children = set()
    task_root = Path(f"/proc/{parent_pid}/task")
    try:
        tasks = list(task_root.iterdir())
    except FileNotFoundError:
        return children

    for task in tasks:
        try:
            source = (task / "children").read_text()
        except FileNotFoundError:
            continue
        for value in source.split():
            pid = int(value)
            require(pid > 0, "The kernel returned an invalid child PID")
            children.add(pid)

    return children


def find_startup_worker(cli_fd, supervisor_fd, supervisor_pid, cli_pid, application, worker, sha256):
    """Recover one original Workerd that failed startup before the verified handoff.

    Returns an owned pidfd for one authenticated direct child, or None when no
    live candidate exists. Any Workerd-shaped but mismatched candidate fails
    closed. This function does not signal any process.
    """
    application = Path(application).resolve(strict=True)
    worker = Path(worker).resolve(strict=True)
    live_cli_pid = None if exited(cli_fd, 0) else pidfd_target_pid(cli_fd)
    require(live_cli_pid in {None, cli_pid}, "CLI PID does not match the launch-latched pidfd")
    require(worker.is_file() and digest(worker) == sha256, "Pinned Workerd bytes changed")
    worker_stat = worker.stat()
    output_root = application / ".hesperia"
    try:
        output_identity = output_root.lstat()
    except FileNotFoundError:
        output_identity = None
    if output_identity is not None:
        require(stat.S_ISDIR(output_identity.st_mode), "Workerd output root is not a real directory")
        require(output_root.resolve(strict=True) == output_root, "Workerd output root escaped the application")

    current_supervisor = os.getpid()
    require(current_supervisor != cli_pid and current_supervisor != supervisor_pid,
            "Recovery owner identities are inconsistent")
    owners = []
    if not exited(cli_fd, 0):
        _, cli_parent, _ = process_record(cli_pid)
        require(cli_parent in {supervisor_pid, current_supervisor},
                "Original CLI is outside its test supervisor")
        owners.append(cli_pid)
    if supervisor_fd is not None and not exited(supervisor_fd, 0):
        require(pidfd_target_pid(supervisor_fd) == supervisor_pid, "Supervisor pidfd names another process")
        _, parent, _ = process_record(supervisor_pid)
        require(parent == current_supervisor, "The live fixture supervisor changed owner")
        owners.append(supervisor_pid)
    owners.append(current_supervisor)

    suspected = set()
    for owner_pid in owners:
        suspected.update(direct_children(owner_pid))
    suspected.difference_update({cli_pid, supervisor_pid, current_supervisor})

    matches = []
    try:
        for pid in suspected:
            try:
                first_state, first_parent, first_start = process_record(pid)
            except FileNotFoundError:
                continue
            if first_state in {"Z", "X"}:
                continue
            if first_parent not in owners:
                # Reparenting can occur between the task/children read and this read.
                continue

            proc = Path(f"/proc/{pid}")
            try:
                executable_stat = (proc / "exe").stat()
                command = (proc / "cmdline").read_bytes()
                command_arguments = [part for part in command.split(b"\0") if part]
                process_name = (proc / "comm").read_text().strip()
                observed_cwd = os.readlink(proc / "cwd")
                working_directory = Path(observed_cwd.removesuffix(" (deleted)"))
            except FileNotFoundError:
                continue

            same_executable = (
                executable_stat.st_dev == worker_stat.st_dev
                and executable_stat.st_ino == worker_stat.st_ino
            )
            looks_like_worker = (
                same_executable
                or process_name == worker.name
                or bool(command_arguments and command_arguments[0] == os.fsencode(worker))
                or working_directory.name.startswith("hesperia-workerd-")
            )
            if not looks_like_worker:
                continue

            require(same_executable, "A Workerd-shaped startup child used another executable")
            require(digest(proc / "exe") == sha256, "A Workerd-shaped startup child used different bytes")
            require(
                working_directory.parent == output_root
                and working_directory.name.startswith("hesperia-workerd-"),
                "A Workerd-shaped startup child used an unexpected staging directory",
            )
            expected_argv = [
                worker,
                "serve",
                "--control-fd=1",
                "--socket-addr=hesperia-http=127.0.0.1:0",
                working_directory / "workerd.capnp",
            ]
            expected_command = b"".join(os.fsencode(arg) + b"\0" for arg in expected_argv)
            require(command == expected_command, "The startup Workerd used unexpected arguments")

            try:
                worker_fd = os.pidfd_open(pid)
            except ProcessLookupError:
                continue
            try:
                require(not exited(worker_fd, 0), "The startup Workerd exited during handle binding")
                second_state, second_parent, second_start = process_record(pid)
                require(
                    second_start == first_start
                    and second_parent in owners
                    and second_state not in {"Z", "X"},
                    "The startup Workerd generation or owner changed during handle binding",
                )
                current_executable = (proc / "exe").stat()
                require(
                    current_executable.st_dev == worker_stat.st_dev
                    and current_executable.st_ino == worker_stat.st_ino,
                    "The startup Workerd executable changed during handle binding",
                )
                require(digest(proc / "exe") == sha256, "The startup Workerd bytes changed during handle binding")
                require(pidfd_target_pid(worker_fd) == pid, "Startup pidfd names another generation")
                require(
                    os.readlink(proc / "cwd") == observed_cwd
                    and (proc / "cmdline").read_bytes() == expected_command,
                    "The startup Workerd command changed during handle binding",
                )
                matches.append((worker_fd, pid, second_start))
            except BaseException:
                os.close(worker_fd)
                raise

        require(len(matches) <= 1, "More than one original Workerd startup child was found")
        if not matches:
            return None
        return matches[0][0]
    except BaseException:
        for worker_fd, _, _ in matches:
            os.close(worker_fd)
        raise


def recover_supervisor_startup_worker(cli_fd, cli_pid, application, executable, sha256):
    adopted = find_startup_worker(cli_fd, None, None, cli_pid, application, executable, sha256)
    if adopted is not None:
        try:
            recover_originals(None, adopted)
        finally:
            os.close(adopted)


def require_no_adopted_children():
    deadline = time.monotonic() + 1
    while time.monotonic() < deadline:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            time.sleep(0.01)
    raise RuntimeError("Adopted fixture descendants did not settle")

def recover_fixture(cli_fd, worker_fd, cli_pid, supervisor_fd, supervisor_pid, paths, sha256):
    application, _, _, executable = paths
    failures = []
    startup_fd = None
    if worker_fd is None and cli_pid is not None:
        try:
            startup_fd = find_startup_worker(
                cli_fd, supervisor_fd, supervisor_pid, cli_pid, application, executable, sha256
            )
        except Exception as error:
            failures.append(error)

    try:
        recover_originals(cli_fd, worker_fd if worker_fd is not None else startup_fd)
    except Exception as error:
        failures.append(error)
    finally:
        if startup_fd is not None:
            os.close(startup_fd)

    if worker_fd is None and startup_fd is None and cli_pid is not None:
        # A worker may have been reparented while the original CLI was retiring.
        try:
            adopted = find_startup_worker(
                cli_fd, supervisor_fd, supervisor_pid, cli_pid, application, executable, sha256
            )
            if adopted is not None:
                try:
                    recover_originals(None, adopted)
                finally:
                    os.close(adopted)
        except Exception as error:
            failures.append(error)

    try:
        require_no_adopted_children()
    except Exception as error:
        failures.append(error)

    if failures:
        raise ExceptionGroup("Original Workerd startup recovery remains unproved", failures)


def ancestor_terminated(_signal, _frame):
    global ancestor_termination_requested
    ancestor_termination_requested = True


def run_with_recovery(paths, sha):
    # Defer termination until this subreaper has joined the processes it owns.
    signal.signal(signal.SIGTERM, ancestor_terminated)
    libc = enable_subreaper()
    require(not ancestor_termination_requested, "The Workerd recovery ancestor was stopped before launch")
    ancestor_pid = os.getpid()
    owner, child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    supervisor_pid = os.fork()
    if supervisor_pid == 0:
        owner.close()
        signal.signal(signal.SIGTERM, supervisor_terminated)
        require(libc.prctl(PR_SET_PDEATHSIG, signal.SIGTERM, 0, 0, 0) == 0, "Could not guard ancestor loss")
        require(os.getppid() == ancestor_pid, "The recovery ancestor disappeared before launch")
        require(not ancestor_termination_requested, "The Workerd recovery ancestor was stopped before launch")
        with child:
            result = supervise(*paths, sha, child)
        print(json.dumps(result, sort_keys=True), flush=True)
        return 0

    child.close()
    supervisor_fd = os.pidfd_open(supervisor_pid)
    cli_fd = worker_fd = None
    cli_pid = None
    status = None
    timed_out = False
    failures = []
    try:
        try:
            with owner:
                cli_fd = receive_handle(owner, b"launch", 8)
                if cli_fd is not None:
                    cli_pid = pidfd_target_pid(cli_fd)
                    require(cli_pid > 0, "The launch-latched CLI already exited")
                    if not ancestor_termination_requested and acknowledge_handle(owner, b"launch"):
                        worker_fd = receive_handle(owner, b"worker", 34)
                        if worker_fd is not None and not ancestor_termination_requested:
                            acknowledge_handle(owner, b"worker")
        except BaseException as error:
            failures.append(error)

        try:
            timeout = RECOVERY_TIMEOUT_SECONDS if worker_fd is not None and not failures else 1
            status, timed_out = wait_supervisor(supervisor_pid, supervisor_fd, timeout)
        except BaseException as error:
            failures.append(error)

        if ancestor_termination_requested and not failures:
            failures.append(InterruptedError("The installed test stopped its Workerd recovery ancestor"))

        confirmed = (
            not failures and status == 0 and not timed_out
            and cli_fd is not None and worker_fd is not None
            and exited(cli_fd, 0) and exited(worker_fd, 0)
        )
        if confirmed:
            reap_if_adopted(cli_fd)
            reap_if_adopted(worker_fd)
            require_no_adopted_children()
            require(not ancestor_termination_requested, "The Workerd recovery ancestor was stopped during retirement")
            return status

        try:
            if cli_fd is None:
                require_no_adopted_children()
            else:
                recover_fixture(cli_fd, worker_fd, cli_pid, supervisor_fd, supervisor_pid, paths, sha)
        except BaseException as error:
            failures.append(error)
        if failures:
            raise BaseExceptionGroup("Original fixture processes did not retire cleanly", failures)
        require(status != 0, "The supervisor did not prove original process retirement")
        return status
    finally:
        for fd in (cli_fd, worker_fd, supervisor_fd):
            if fd is not None:
                os.close(fd)


def supervisor_terminated(_signal, _frame):
    global supervisor_termination_requested
    supervisor_termination_requested = True


def check_supervisor_current():
    if supervisor_termination_requested:
        raise InterruptedError("The installed test terminated its Workerd supervisor")


def shutdown_reported(stderr):
    return any(
        line.rstrip(b"\r\n") == SHUTDOWN_FAILURE and line.endswith(b"\n")
        for line in stderr.splitlines(keepends=True)
    )


def supervise(application, executable, cli_script, worker, sha256, recovery_channel):
    enable_subreaper()
    require(digest(worker) == sha256, "The selected Workerd bytes changed")

    check_supervisor_current()
    argv = [executable, cli_script, "preview", "--port", "0"]
    cli, launch_gate = start_waiting_cli(argv, application)
    cli_fd = None
    worker_fd = None
    worker_pid = None
    worker_bound = False
    hold_requested = False
    original_retired = False
    primary = None
    cleanup_errors = []
    streams = {"stdout": bytearray(), "stderr": bytearray()}
    try:
        cli_fd = os.pidfd_open(cli.pid)
        publish_handle(recovery_channel, b"launch", cli_fd)
        check_supervisor_current()
        os.write(launch_gate, b"1")
        os.close(launch_gate)
        launch_gate = None
        with selectors.DefaultSelector() as selector:
            selector.register(cli.stdout, selectors.EVENT_READ, "stdout")
            selector.register(cli.stderr, selectors.EVENT_READ, "stderr")
            read_cli(cli, selector, streams, lambda: READINESS.search(streams["stdout"]), 20)
            require(cli.returncode is None, "CLI exited before Workerd could be bound")
            check_command(cli.pid, executable, argv, application)

            stages = list((application / ".hesperia").glob("hesperia-workerd-*"))
            require(len(stages) == 1, "Expected exactly one original Workerd stage")
            stage = stages[0]
            before = stage_record(stage)
            worker_pid = child_of(cli.pid)
            _, parent, generation = process_record(worker_pid)
            require(parent == cli.pid, "Workerd is outside the original CLI")
            worker_fd = os.pidfd_open(worker_pid)
            worker_argv = [
                worker, "serve", "--control-fd=1", "--socket-addr=hesperia-http=127.0.0.1:0",
                stage / "workerd.capnp",
            ]
            worker_proc_exe = Path(f"/proc/{worker_pid}/exe")
            require(os.path.samefile(worker_proc_exe, worker), "Unexpected live Workerd image")
            require(digest(worker_proc_exe) == sha256, "Unexpected live Workerd bytes")
            bound_workerd(
                cli, worker_fd, worker_pid, generation, worker, worker_argv, stage, before, False
            )

            worker_bound = True
            publish_handle(recovery_channel, b"worker", worker_fd)
            check_origin(streams["stdout"])
            require(not pending_termination(worker_pid), "Workerd already had a pending SIGTERM")

            check_supervisor_current()
            hold_requested = True
            signal.pidfd_send_signal(worker_fd, signal.SIGSTOP)
            stopped_deadline = time.monotonic() + 2
            while not all_threads_stopped(worker_pid):
                check_supervisor_current()
                require(time.monotonic() < stopped_deadline, "The exact Workerd did not stop")
                time.sleep(0.01)
            require(
                process_record(worker_pid)[1:] == (cli.pid, generation),
                "The stopped worker is outside the original preview generation",
            )
            check_supervisor_current()
            started_shutdown = time.monotonic()
            signal.pidfd_send_signal(cli_fd, signal.SIGTERM)
            read_cli(
                cli, selector, streams,
                lambda: shutdown_reported(streams["stderr"]) or not selector.get_map(),
                11,
            )
            elapsed = time.monotonic() - started_shutdown
            require(shutdown_reported(streams["stderr"]), "Missing CLI shutdown failure")
            require(elapsed >= SHUTDOWN_WAIT_SECONDS, "CLI returned before the Workerd shutdown timeout")
            bound_workerd(
                cli, worker_fd, worker_pid, generation, worker, worker_argv, stage, before, True
            )
            require(pending_termination(worker_pid), "Workerd did not retain the CLI's pending SIGTERM")
            require(all_threads_stopped(worker_pid), "Workerd resumed before stage retention was observed")
            check_supervisor_current()
            inventory_bytes = json.dumps(before, sort_keys=True).encode()
            stage_inventory_sha256 = hashlib.sha256(inventory_bytes).hexdigest()
            signal.pidfd_send_signal(worker_fd, signal.SIGCONT)
            hold_requested = False
            read_cli(
                cli, selector, streams,
                lambda: cli.returncode is not None and not selector.get_map(),
                8,
            )
            require(cli.returncode == 1, "Expected the CLI to refuse unconfirmed shutdown")
            require(exited(worker_fd, 1), "Workerd did not retire after its original pending SIGTERM")
            reap_worker(worker_fd, worker_pid)
            original_retired = True
            result = {
                "cliPid": cli.pid, "cliExitCode": cli.returncode, "pipesSettled": True,
                "workerdPid": worker_pid, "workerdStartTicks": generation,
                "stageDevice": before[0], "stageInode": before[1],
                "configSha256": before[2]["workerd.capnp"][2],
                "stageEntries": len(before[2]), "heldShutdownSeconds": elapsed,
                "workerdSha256": sha256, "stageInventorySha256": stage_inventory_sha256,
                "modulesDevice": before[3][0], "modulesInode": before[3][1],
            }
    except BaseException as error:
        primary = error
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        if launch_gate is not None:
            os.close(launch_gate)
        try:
            if hold_requested:
                send_if_live(worker_fd, signal.SIGCONT)
        except BaseException as error:
            cleanup_errors.append(error)
        try:
            if cli.poll() is None:
                if cli_fd is None:
                    cli.terminate()
                else:
                    send_if_live(cli_fd, signal.SIGTERM)
                try:
                    cli.communicate(timeout=8)
                except subprocess.TimeoutExpired as error:
                    if cli_fd is None:
                        cli.kill()
                    else:
                        send_if_live(cli_fd, signal.SIGKILL)
                    cli.communicate(timeout=3)
                    raise RuntimeError("The original CLI required emergency retirement") from error
        except BaseException as error:
            cleanup_errors.append(error)
        try:
            if worker_bound and not original_retired:
                reap_worker(worker_fd, worker_pid)
            elif not worker_bound and cli_fd is not None:
                recover_supervisor_startup_worker(cli_fd, cli.pid, application, worker, sha256)
        except BaseException as error:
            cleanup_errors.append(error)
        try:
            require_no_adopted_children()
        except BaseException as error:
            cleanup_errors.append(error)
        if worker_fd is not None:
            os.close(worker_fd)
        if cli_fd is not None:
            os.close(cli_fd)
        cli.stdout.close()
        cli.stderr.close()
    if cleanup_errors:
        failures = cleanup_errors if primary is None else [primary, *cleanup_errors]
        raise BaseExceptionGroup("Workerd retirement remains unproved; retain staging", failures)
    if primary is not None:
        raise primary
    require(stage_record(stage) == before, "The retained stage changed after original Workerd retirement")
    return {**result, "workerdRetired": True}


if __name__ == "__main__":
    if sys.argv[1] == "--release-cli":
        release_cli(sys.argv[2:])

    application, executable, script, image, sha = sys.argv[1:]
    paths = [Path(value).resolve(strict=True) for value in (application, executable, script, image)]
    sys.exit(run_with_recovery(paths, sha))
