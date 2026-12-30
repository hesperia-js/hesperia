#!/usr/bin/env python3
"""Run installed Linux VS Code and native ESLint acceptance in isolated profiles."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import pathlib
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timezone
from typing import Any

ESLINT_VSIX_SHA256 = "ca708f1739dee184b858d8d04a61a4cbe7b621a13748bc63e859232b22cf700b"
ESLINT_VERSION = "3.0.34"
ESLINT_MANIFEST_SHA256 = "68ef0bc333860faf5de164c0dbf3934b6fffd62a15246ad849411d8e30f263f4"
ESLINT_CLIENT_SHA256 = "f469d381f799033c679a59513165916ba051c17a4db6052d76c093be39a0710b"
ESLINT_SERVER_SHA256 = "baf39a57d3e04d63140a1d606b76042ccca304309846b2b0374c60d1caacbdb2"
OXC_VSIX_SHA256 = "71ee8da00a2d4c5d6ee6f17387c4a59b383a3c865c8003eb31ce88b07ecc85d0"
OXC_VERSION = "1.64.1"
OXC_MANIFEST_SHA256 = "1eecde58f77df8c4b44f1442613742e02e61e6d9f84f334f9dd7a9ea78ea9d31"
OXC_CLIENT_SHA256 = "5f3c096e099dd7854358b2278bf0dc7bc64d74296cc6812999294fff2a1930ef"
COLD_HOST_SHA256 = "a704f0f36d07004396d49084312c05871dd911fe156a416e4f5de462ceda1712"
PAGE_BEFORE_SHA256 = "02a1ff39c54db3d07af65389d14fceda08fec00cd2269a02d9f97534cd50d7f7"
PAGE_AFTER_SHA256 = "2d7caf8104734e502bd33cbaea1252e436a331ff5833172ecda5902115a37ba5"
ESLINT_CONFIG_SHA256 = "77e9af6851fadbb4f05a9a1569410c3b011af83c0e5b0ac2943cf93208d315a4"
OBSERVER_SHA256 = "af4a85e6d889b45f3f4bf7cbb3551607db9ccaef279d11cb8f204827a68b2f6b"
TRACE_PREFIX = "installed-native-eslint-trace"
INSTALL_TIMEOUT_SECONDS = 60
EDITOR_TIMEOUT_SECONDS = 120
POLL_SECONDS = 0.02
OXLINT_STOP_CLOCK_SKEW_NS = 1_000_000
OXLINT_STOP_MS_NS = 1_000_000
OXLINT_STOP_TRACE_QUANTUM_NS = 1_000


def sha256_bytes(contents: bytes) -> str:
    return hashlib.sha256(contents).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    digest = hashlib.sha256()

    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)

    return digest.hexdigest()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def read_json(path: pathlib.Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: pathlib.Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def import_linux_observer(root: pathlib.Path) -> Any:
    source = root / "editors" / "vscode" / "test-linux.py"

    if sha256_file(source) != OBSERVER_SHA256:
        raise RuntimeError("Unexpected retained Linux process observer source")

    spec = importlib.util.spec_from_file_location("hesperia_test_linux_observer", source)

    if spec is None or spec.loader is None:
        raise RuntimeError("Could not load the retained Linux process observer")

    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)

    return module


def normalized(path: str | pathlib.Path) -> str:
    return os.path.realpath(os.fspath(path))


def arg_value(argv: list[str], key: str) -> str | None:
    prefix = f"--{key}="

    for index, value in enumerate(argv):
        if value.startswith(prefix):
            return value[len(prefix) :]

        if value == f"--{key}" and index + 1 < len(argv):
            return argv[index + 1]

    return None


def process_cmdline(pid: int) -> list[str] | None:
    try:
        raw = (pathlib.Path("/proc") / str(pid) / "cmdline").read_bytes()
    except OSError:
        return None

    parts = raw.split(b"\0") if raw else []

    if parts and not parts[-1]:
        parts.pop()

    return [os.fsdecode(part) for part in parts]


def read_host_generation(path: pathlib.Path) -> tuple[int, int] | None:
    try:
        with path.open("rb") as stream:
            record = stream.read(65)
    except FileNotFoundError:
        return None

    if len(record) > 64:
        raise ValueError("Installed test host generation record is oversized")
    if not record.endswith(b"\n"):
        return None
    if not re.fullmatch(rb"[1-9][0-9]* [1-9][0-9]*\n", record):
        raise ValueError("Installed test host generation record is invalid")

    pid, start_ticks = record.split()
    return int(pid), int(start_ticks)


def read_namespace_init(observer: Any) -> dict[str, Any]:
    def read_status(path: pathlib.Path, stage: str) -> dict[str, Any]:
        fields = {}

        for line in path.read_text(encoding="utf-8").splitlines():
            key, separator, value = line.partition(":")

            if separator:
                fields[key] = value.strip()

        try:
            identity = {
                "pid": int(fields["Pid"]),
                "tgid": int(fields["Tgid"]),
                "ppid": int(fields["PPid"]),
                "nspid": [int(value) for value in fields["NSpid"].split()],
                "nstgid": [int(value) for value in fields["NStgid"].split()],
            }
        except (KeyError, ValueError) as error:
            raise observer.CaptureError(
                f"{stage} lacks complete PID namespace status fields: "
                + json.dumps(
                    {
                        key: fields.get(key)
                        for key in ("Pid", "Tgid", "PPid", "NSpid", "NStgid")
                    },
                    separators=(",", ":"),
                )
            ) from error

        if (
            identity["pid"] <= 0
            or identity["tgid"] <= 0
            or not identity["nspid"]
            or not identity["nstgid"]
            or any(value <= 0 for value in (*identity["nspid"], *identity["nstgid"]))
        ):
            raise observer.CaptureError(
                f"{stage} has invalid PID namespace status fields: "
                + json.dumps(identity, separators=(",", ":"))
            )

        return identity

    def read_identity() -> dict[str, Any]:
        root = pathlib.Path("/proc/1")
        stat_text = (root / "stat").read_text(encoding="utf-8")
        close = stat_text.rfind(")")

        if close < 0:
            raise observer.CaptureError("Namespace init has a malformed /proc stat identity")

        prefix = stat_text[: stat_text.find(" ")]
        fields = stat_text[close + 1 :].split()

        try:
            pid = int(prefix)
            state = fields[0]
            start_ticks = int(fields[19])
            status = read_status(root / "status", "PID namespace init")
        except (IndexError, OSError, ValueError) as error:
            raise observer.CaptureError("Namespace init has an incomplete /proc identity") from error

        if (
            pid != 1
            or status["pid"] != 1
            or status["tgid"] != 1
            or status["nspid"] != [1]
            or status["nstgid"] != [1]
            or start_ticks <= 0
            or state in {"Z", "X", "x"}
        ):
            raise observer.CaptureError(
                "PID 1 is not a live leader in the process's visible PID namespace: "
                + json.dumps(
                    {"procPid": pid, "startTicks": start_ticks, "state": state, "status": status},
                    separators=(",", ":"),
                )
            )

        return {
            "pid": 1,
            "tgid": 1,
            "startTicks": start_ticks,
            "ppid": status["ppid"],
            "nspid": status["nspid"],
            "nstgid": status["nstgid"],
            "state": state,
        }

    current_pid = os.getpid()
    self_before = read_status(pathlib.Path("/proc/self/status"), "Observer process")
    first = read_identity()
    second = read_identity()
    self_after = read_status(pathlib.Path("/proc/self/status"), "Observer process")
    stable_keys = ("pid", "tgid", "startTicks", "ppid", "nspid", "nstgid")

    if (
        self_before["pid"] != current_pid
        or self_before["tgid"] != current_pid
        or self_before["nspid"] != [current_pid]
        or self_before["nstgid"] != [current_pid]
        or any(self_before[key] != self_after[key] for key in ("pid", "tgid", "nspid", "nstgid"))
        or any(first[key] != second[key] for key in stable_keys)
    ):
        raise observer.CaptureError(
            "PID 1 was not read-stable as this process's visible namespace init: "
            + json.dumps(
                {
                    "observerPid": current_pid,
                    "observerBefore": self_before,
                    "observerAfter": self_after,
                    "initBefore": first,
                    "initAfter": second,
                },
                separators=(",", ":"),
            )
        )

    return {
        **first,
        "identitySamples": [first, second],
        "pidNamespace": {
            "observerPid": current_pid,
            "observerNspid": self_before["nspid"],
            "observerNstgid": self_before["nstgid"],
            "initNspid": first["nspid"],
            "initNstgid": first["nstgid"],
            "initStartTicks": first["startTicks"],
        },
    }

def cancelled_process_creator_in_group(
    observer: Any,
    host_pid: int,
    trace: dict[str, Any],
    tid_groups: dict[int, int],
) -> bool:
    return any(
        tid_groups.get(tid) == host_pid or observer.raw_trace_tgid(tid, trace) == host_pid
        for tid in trace["cancelledProcessCreatorTids"]
    )


def original_host_group_closed_before_sample(
    observer: Any,
    host_pid: int,
    trace: dict[str, Any],
    tid_groups: dict[int, int],
    sample_started_ns: int,
) -> bool:
    if cancelled_process_creator_in_group(observer, host_pid, trace, tid_groups):
        return False

    closure = observer.raw_process_group_if_complete(host_pid, trace, tid_groups)
    return closure is not None and closure[1] < sample_started_ns


def record_late_eslint_parent_transition(
    observer: Any,
    generation: Any,
    roles: dict[str, int],
    generations: dict[int, Any],
    host_marker: tuple[int, int] | None,
    observed_proc: dict[str, Any],
    trace_directory: pathlib.Path | None,
    tid_groups: dict[int, int],
) -> dict[str, Any] | None:
    previous = generation.current_proc
    host_pid = roles.get("extension-host")
    host = generations.get(host_pid) if host_pid is not None else None
    facts: dict[str, Any] = {
        "child": {
            "pid": generation.pid,
            "startTicks": generation.start_ticks,
            "originalParentPid": generation.ppid,
            "previousSample": previous,
            "observedSample": observed_proc,
        },
        "hostMarker": host_marker,
        "hostPid": host_pid,
        "retainedHost": (
            {
                "pid": host.pid,
                "startTicks": host.start_ticks,
                "pidfdReadyAt": host.ready_at,
            }
            if host is not None
            else None
        ),
        "namespaceInit": None,
    }

    def refuse(reason: str) -> None:
        raise observer.CaptureError(
            f"Installed ESLint process {generation.pid} changed parent without supported live evidence: "
            + json.dumps({"reason": reason, **facts}, separators=(",", ":"), default=str)
        )

    if (
        roles.get("eslint-language-server", roles.get("oxlint-language-server")) != generation.pid
        or previous is None
        or generation.parent_transitions
        or previous.get("pid") != generation.pid
        or previous.get("tgid") != generation.pid
        or previous.get("startTicks") != generation.start_ticks
        or previous.get("ppid") != generation.ppid
        or previous.get("nspid") != [generation.pid]
        or previous.get("nstgid") != [generation.pid]
        or observed_proc.get("pid") != generation.pid
        or observed_proc.get("tgid") != generation.pid
        or observed_proc.get("startTicks") != generation.start_ticks
        or observed_proc.get("ppid") != 1
        or observed_proc.get("nspid") != [generation.pid]
        or observed_proc.get("nstgid") != [generation.pid]
        or host_pid != generation.ppid
        or host is None
        or host.pid != generation.ppid
        or host_marker != (host.pid, host.start_ticks)
    ):
        refuse("transition is outside the one retained ESLint child from the marked extension host to PID 1")

    deferred = getattr(generation, "installedEslintDeferredParentSample", None)
    if deferred is not None and deferred != observed_proc:
        refuse("the retained ESLint child changed while its parent sample was pending")

    def defer_parent_sample() -> None:
        if (
            previous["executablePath"] != observed_proc["executablePath"]
            or previous["argv"] != observed_proc["argv"]
        ):
            refuse("the retained ESLint child image changed before its original Host closure")

        generation.installedEslintDeferredParentSample = {
            **observed_proc, "argv": list(observed_proc["argv"])
        }

    is_eslint = roles.get("eslint-language-server") == generation.pid
    host_ready = host.check_exit()
    if is_eslint and host_ready is False and trace_directory is not None:
        defer_parent_sample()
        return None

    if host_ready is not True or host.ready_at is None or generation.check_exit():
        refuse("original host was not retired or the same ESLint PIDFD was not live at the transition")

    if trace_directory is None:
        refuse("the original host raw process-group closure has no live trace source")

    trace = observer.scan_trace(trace_directory, TRACE_PREFIX)
    if not original_host_group_closed_before_sample(
        observer, host.pid, trace, tid_groups, time.time_ns(),
    ):
        if is_eslint:
            defer_parent_sample()

        return None

    try:
        capture_started_ns = time.time_ns()
        namespace_before = read_namespace_init(observer)
        first_proc, _, _ = observer.sample_proc(
            generation.pid, "installed ESLint late parent first stable sample"
        )
        after_proc, after_started_ns, after_finished_ns = observer.sample_proc(
            generation.pid, "installed ESLint late parent second stable sample"
        )
        namespace_after = read_namespace_init(observer)
        capture_finished_ns = time.time_ns()
    except (OSError, observer.CaptureError) as error:
        facts["sampleError"] = f"{type(error).__name__}: {error}"
        refuse("PID 1 namespace identity or stable child samples were unavailable")

    namespace_init = namespace_before
    facts["namespaceInit"] = namespace_init
    facts["stableChildSamples"] = [first_proc, after_proc]

    if (
        any(
            namespace_before[key] != namespace_after[key]
            for key in ("pid", "tgid", "startTicks", "ppid", "pidNamespace")
        )
        or any(
            namespace_before["identitySamples"][index][key]
            != namespace_after["identitySamples"][index][key]
            for index in range(2)
            for key in ("pid", "tgid", "startTicks", "ppid", "nspid", "nstgid")
        )
        or namespace_init["pid"] != 1
        or namespace_init["tgid"] != 1
        or namespace_init["pidNamespace"]["observerPid"] != os.getpid()
        or namespace_init["pidNamespace"]["observerNspid"] != [os.getpid()]
        or namespace_init["pidNamespace"]["observerNstgid"] != [os.getpid()]
        or namespace_init["pidNamespace"]["initNspid"] != [1]
        or namespace_init["pidNamespace"]["initNstgid"] != [1]
        or any(
            first_proc.get(key) != after_proc.get(key)
            or first_proc.get(key) != observed_proc.get(key)
            for key in ("pid", "tgid", "startTicks", "ppid")
        )
        or first_proc["ppid"] != 1
        or (deferred is not None and any(
            sample != deferred for sample in (first_proc, after_proc)
        ))
        or generation.check_exit()
    ):
        refuse("child or namespace init identity changed during the live parent sample")

    transition = {
        "childPid": generation.pid,
        "childStartTicks": generation.start_ticks,
        "originalParentPid": generation.ppid,
        "newParentPid": 1,
        "sampleStartedAt": observer.utc_at_ns(capture_started_ns),
        "sampleFinishedAt": observer.utc_at_ns(capture_finished_ns),
        "before": {
            "pid": previous["pid"],
            "tgid": previous["tgid"],
            "startTicks": previous["startTicks"],
            "ppid": previous["ppid"],
            "nspid": previous["nspid"],
            "nstgid": previous["nstgid"],
        },
        "after": {
            "pid": after_proc["pid"],
            "tgid": after_proc["tgid"],
            "startTicks": after_proc["startTicks"],
            "ppid": after_proc["ppid"],
            "nspid": after_proc["nspid"],
            "nstgid": after_proc["nstgid"],
        },
        "newParentIdentitySamples": [
            {
                key: namespace_init[key]
                for key in ("pid", "tgid", "startTicks", "ppid", "nspid", "nstgid", "state")
            }
            for namespace_init in namespace_init["identitySamples"]
        ],
        "pidNamespace": namespace_init["pidNamespace"],
    }
    generation.observe(after_proc, after_started_ns, after_finished_ns)
    generation.parent_transitions.append(transition)
    if deferred is not None:
        del generation.installedEslintDeferredParentSample

    return transition


def has_installed_editor_flags(argv: list[str], expected: dict[str, str]) -> bool:
    return all(
        arg_value(argv, flag) == expected[key]
        for flag, key in (
            ("extensionDevelopmentPath", "acceptanceDriver"),
            ("extensionTestsPath", "host"),
            ("user-data-dir", "userData"),
            ("extensions-dir", "extensions"),
        )
    )


def is_waiting_code_cli(executable: str, argv: list[str], expected: dict[str, str]) -> bool:
    return (
        normalized(executable) == expected["codeExecutable"]
        and "--wait" in argv
        and has_installed_editor_flags(argv, expected)
        and any(
            os.path.isabs(value) and normalized(value) == expected["codeCliScript"]
            for value in argv[1:]
        )
    )


def role_for(
    proc: dict[str, Any], expected: dict[str, str], host_generation: tuple[int, int] | None
) -> str | None:
    argv = proc["argv"]
    executable = normalized(proc["executablePath"])
    code_executable = expected["codeExecutable"]

    if (
        executable == code_executable
        and not any(
            os.path.isabs(value) and normalized(value) == expected["codeCliScript"]
            for value in argv[1:]
        )
        and has_installed_editor_flags(argv, expected)
        and arg_value(argv, "type") in (None, "browser")
    ):
        return "code-gui"

    if (
        host_generation is not None
        and executable == code_executable
        and (proc["pid"], proc["startTicks"]) == host_generation
    ):
        return "extension-host"

    if (
        host_generation is not None
        and proc.get("ppid") == host_generation[0]
        and any(normalized(value) == expected["languageServerEntry"] for value in argv if os.path.isabs(value))
    ):
        return "hesperia-language-server"

    if expected.get("nativeRole") == "oxlint-language-server":
        if (
            executable == expected["oxlintNodeExecutable"]
            and any(os.path.isabs(value) and normalized(value) == expected["oxlintBin"] for value in argv[1:])
            and "--lsp" in argv[1:]
        ):
            return "oxlint-language-server"
    elif any(normalized(value) == expected["eslintServerEntry"] for value in argv if os.path.isabs(value)):
        return "eslint-language-server"

    return None


def defer_gui_terminal_parent_change(
    observer: Any,
    generation: Any,
    proc: dict[str, Any],
    prior_sample: tuple[dict[str, Any], int, int],
    sample_started_ns: int,
) -> dict[str, Any]:
    sample_finished_ns = time.time_ns()
    observer.validate_retained_generation(
        proc, generation.pid, generation.start_ticks, "installed Code GUI terminal parent sample"
    )
    creator = getattr(generation, "installedGuiWaitingCreator", None)

    if (
        creator is None
        or creator["identity"]["pid"] != generation.ppid
        or proc["state"] != "Z"
        or proc["ppid"] <= 0
        or proc["ppid"] in (generation.ppid, generation.pid)
        or sample_started_ns < prior_sample[2]
        or sample_finished_ns < sample_started_ns
    ):
        raise observer.CaptureError("Installed Code GUI has no consistent terminal parent sample")

    if not generation.check_exit():
        try:
            rechecked = observer.read_proc_kernel_identity(
                generation.pid, "installed Code GUI terminal parent recheck", allow_zombie=True
            )
        except (FileNotFoundError, ProcessLookupError) as error:
            if not generation.check_exit():
                raise observer.CaptureError(
                    "Installed Code GUI terminal identity disappeared before PIDFD readiness"
                ) from error
        else:
            if rechecked != proc:
                raise observer.CaptureError("Installed Code GUI terminal identity changed during recheck")

    generation.mark_image_incomplete()
    generation._terminal_sample = prior_sample

    evidence = {
        "identity": dict(proc),
        "sampleStartedNs": sample_started_ns,
        "sampleFinishedNs": sample_finished_ns,
    }

    generation.installedGuiTerminalParentChange = evidence

    return evidence


def defer_gui_live_parent_sample(
    observer: Any,
    generation: Any,
    proc: dict[str, Any],
    sample_started_ns: int,
    sample_finished_ns: int,
) -> None:
    prior = generation._complete_sample()
    creator = getattr(generation, "installedGuiWaitingCreator", None)

    if (
        prior is None
        or creator is None
        or generation.parent_transitions
        or creator["identity"]["pid"] != generation.ppid
        or prior[0]["ppid"] != generation.ppid
        or prior[0]["nspid"] != [generation.pid]
        or prior[0]["nstgid"] != [generation.pid]
        or proc != {**prior[0], "ppid": 1}
        or not prior[2] <= sample_started_ns <= sample_finished_ns
    ):
        raise observer.CaptureError("Installed Code GUI live parent sample did not preserve its original image")

    try:
        namespace_init = read_namespace_init(observer)
    except OSError as error:
        raise observer.CaptureError("Installed Code GUI live parent sample could not identify PID 1") from error

    generation.mark_image_incomplete()
    generation._terminal_sample = prior
    generation.installedGuiDeferredParentSample = {
        "identity": dict(proc),
        "sampleStartedNs": sample_started_ns,
        "sampleFinishedNs": sample_finished_ns,
        "namespaceInit": namespace_init,
    }


def verify_gui_terminal_parent_change(
    observer: Any,
    generation: Any,
    creator_edge: dict[str, Any],
    cli_exec: dict[str, Any],
    gui_exec: dict[str, Any],
    trace: dict[str, Any],
    tid_groups: dict[int, int],
    *,
    deferred_live: dict[str, Any] | None = None,
) -> dict[str, Any]:
    creator = generation.installedGuiWaitingCreator
    observation = generation.installedGuiTerminalParentChange if deferred_live is None else deferred_live
    parent = creator["identity"]
    old_pid = generation.ppid
    parent_members, parent_terminal_ns = observer.raw_process_group_closure(old_pid, trace, tid_groups)
    _, gui_terminal_ns = observer.raw_process_group_closure(generation.pid, trace, tid_groups)

    if (
        parent["pid"] != old_pid
        or parent["tgid"] != old_pid
        or (deferred_live is not None and observation["sampleFinishedNs"] >= gui_terminal_ns)
        or parent["startTicks"] <= 0
        or not observer.raw_process_creation_is_supported(creator_edge)
        or observer.raw_trace_tgid(creator_edge["parentTid"], trace) != old_pid
        or normalized(parent["executablePath"]) != normalized(cli_exec["resolvedPath"])
        or any(trace["exits"][tid]["outcome"] != {"kind": "exit", "status": 0} for tid in parent_members)
        or not (
            observer.raw_trace_tid_birth_ns(old_pid, trace)
            < cli_exec["completionNs"]
            < creator_edge["startNs"]
            <= creator_edge["completionNs"]
            < parent_terminal_ns
            < gui_terminal_ns
        )
        or not (
            creator_edge["startNs"]
            < creator["sampleStartedNs"]
            <= creator["sampleFinishedNs"]
            < parent_terminal_ns
            < observation["sampleStartedNs"]
            <= observation["sampleFinishedNs"]
        )
    ):
        raise observer.CaptureError("Installed Code GUI terminal parent change lacks a clean original CLI exit")

    observer.terminal_image_after_exec(generation, gui_exec, trace, tid_groups)

    return {
        **observation,
        "originalCreator": {
            "pid": old_pid,
            "startTicks": parent["startTicks"],
            "sampleStartedNs": creator["sampleStartedNs"],
            "sampleFinishedNs": creator["sampleFinishedNs"],
            "rawCreator": creator_edge["trace"],
            "rawExec": cli_exec["trace"],
            "rawTerminalNs": parent_terminal_ns,
            "retiredTids": sorted(parent_members),
        },
    }


def defer_installed_role_zombie(
    observer: Any,
    generation: Any,
    error: Any,
    stage: str,
    role: str,
    host_generation: tuple[int, int] | None,
    roles: dict[str, int],
    generations: dict[int, Any],
    *,
    expected: dict[str, str] | None = None,
    sample_started_ns: int | None = None,
) -> dict[str, Any]:
    if not isinstance(error, observer.ZombieProcSample):
        raise observer.CaptureError("Installed role terminal sample is not a verified zombie")

    matching_roles = [name for name, pid in roles.items() if pid == generation.pid]

    if len(matching_roles) != 1 or matching_roles[0] != role or generations.get(generation.pid) is not generation:
        raise observer.CaptureError(
            f"Installed process {generation.pid} zombie has no unique retained role"
        )

    accepted_parent_pid = generation.ppid

    if role == "extension-host":
        if host_generation != (generation.pid, generation.start_ticks):
            raise observer.CaptureError(
                f"Installed Extension Host zombie does not match its generation marker: {generation.pid}"
            )
    elif role in ("hesperia-language-server", "eslint-language-server", "oxlint-language-server"):
        host_pid = roles.get("extension-host")
        host = generations.get(host_pid) if host_pid is not None else None

        if (
            host is None
            or host.pid != host_pid
            or host_generation != (host.pid, host.start_ticks)
            or generation.ppid != host.pid
        ):
            raise observer.CaptureError(
                f"Installed process {generation.pid} zombie has no marked original host parent"
            )

        if generation.parent_transitions:
            transition = generation.parent_transitions[0]

            if (
                role not in ("eslint-language-server", "oxlint-language-server")
                or len(generation.parent_transitions) != 1
                or transition.get("childPid") != generation.pid
                or transition.get("childStartTicks") != generation.start_ticks
                or transition.get("originalParentPid") != generation.ppid
                or transition.get("newParentPid") != 1
            ):
                raise observer.CaptureError(
                    f"Installed process {generation.pid} zombie has an unsupported parent transition"
                )

            accepted_parent_pid = transition["newParentPid"]
    elif role == "code-gui":
        if generation.parent_transitions:
            raise observer.CaptureError(
                f"Installed Code GUI zombie has an unsupported parent transition: {generation.pid}"
            )
    else:
        raise observer.CaptureError(f"Installed process {generation.pid} has an unsupported role: {role}")

    prior_sample = generation._complete_sample() or generation._terminal_sample

    if prior_sample is None:
        raise observer.CaptureError(
            f"Installed process {generation.pid} became a zombie without a complete prior image"
        )

    prior_proc, prior_started_ns, _ = prior_sample
    latest = generation.executions[-1] if generation.executions else None

    if (
        prior_proc.get("ppid") != accepted_parent_pid
        or not generation.parents
        or generation.parents[0].get("pid") != generation.ppid
        or generation.parents[-1].get("pid") != accepted_parent_pid
        or latest is None
        or latest.get("executablePath") != prior_proc.get("executablePath")
        or latest.get("argv") != prior_proc.get("argv")
    ):
        raise observer.CaptureError(
            f"Installed process {generation.pid} zombie has no matching original parent and complete image"
        )

    pending = getattr(generation, "installedHesperiaTerminalParentSample", None)
    identity = {key: error.proc[key] for key in ("pid", "tgid", "startTicks", "ppid", "state")}

    if (
        identity["ppid"] != accepted_parent_pid
        and role == "hesperia-language-server"
        and expected is not None
        and expected.get("nativeRole", "eslint-language-server") == "eslint-language-server"
    ):
        observer.validate_retained_generation(identity, generation.pid, generation.start_ticks, stage)

        if (
            identity["state"] != "Z"
            or identity["ppid"] == generation.pid
            or role_for(prior_proc, expected, host_generation) != role
            or not host.check_exit()
            or (pending is not None and pending["identity"] != identity)
        ):
            raise observer.CaptureError(
                f"Installed Hesperia zombie has no stable terminal parent change after its marked host: PID {generation.pid}"
            )

        try:
            after = observer.read_proc_kernel_identity(generation.pid, stage, allow_zombie=True)
        except (FileNotFoundError, ProcessLookupError) as missing:
            raise observer.CaptureError(
                f"Installed Hesperia zombie disappeared before its terminal identity could be rechecked: PID {generation.pid}"
            ) from missing

        observer.validate_retained_generation(after, generation.pid, generation.start_ticks, stage)

        if after["state"] != "Z" or after["ppid"] != identity["ppid"]:
            raise observer.CaptureError(
                f"Installed Hesperia zombie changed identity during terminal parent verification: PID {generation.pid}"
            )

        # Keep the original live image for the final exec and retirement checks.
        generation.mark_image_incomplete()
        generation._terminal_sample = prior_sample
        if pending is None:
            pending = {
                "stage": stage,
                "identity": identity,
                "originalHostPid": host.pid,
                "originalHostStartTicks": host.start_ticks,
                "observedNs": time.time_ns(),
            }
            generation.installedHesperiaTerminalParentSample = pending
        return pending

    if pending is not None:
        raise observer.CaptureError(
            f"Installed Hesperia zombie returned to its former parent: PID {generation.pid}"
        )

    if role == "code-gui":
        pending = getattr(generation, "installedGuiTerminalParentChange", None)

        if pending is not None:
            if pending["identity"] != error.proc:
                raise observer.CaptureError("Installed Code GUI terminal parent changed again")

            return pending

        if error.proc["ppid"] != accepted_parent_pid:
            if sample_started_ns is None:
                raise observer.CaptureError("Installed Code GUI terminal parent change lacks a timed sample")

            return defer_gui_terminal_parent_change(
                observer, generation, error.proc, prior_sample, sample_started_ns
            )

    observer.defer_verified_zombie(generation, error.proc, prior_proc, stage)
    evidence = {
        "stage": stage,
        "role": role,
        "acceptedParentPid": accepted_parent_pid,
        "identity": {
            key: error.proc[key]
            for key in ("pid", "tgid", "startTicks", "ppid", "state")
        },
        "priorSampleAt": observer.utc_at_ns(prior_started_ns),
    }

    if getattr(generation, "installedZombieSample", None) is None:
        generation.installedZombieSample = evidence

    return evidence


def installed_oxlint_identity(app: pathlib.Path) -> dict[str, str]:
    modules = (app / "node_modules").resolve(strict=True)
    package = (modules / "oxlint").resolve(strict=True)
    native = (modules / "@oxlint" / "binding-linux-x64-gnu").resolve(strict=True)
    for directory in (package, native):
        if os.path.commonpath((str(modules), str(directory))) != str(modules):
            raise RuntimeError("Oxlint package escaped this installed application's node_modules")
    for directory, name in ((package, "oxlint"), (native, "@oxlint/binding-linux-x64-gnu")):
        manifest = read_json(directory / "package.json")
        if manifest.get("name") != name or manifest.get("version") != "1.82.0":
            raise RuntimeError("Installed Oxlint package identity differs from the pinned version")
    files = {
        "bin": (package / "bin" / "oxlint", "ecab4e2f1bebaab1a3306620bee562ec16e8cb83dd5fb739b94a5aae3c9e34bd"),
        "cli": (package / "dist" / "cli.js", "d07f5e241742b952d436bac99ba2b22010ce56fcc6b47f22a70d3317d8d78400"),
        "binding": (native / "oxlint.linux-x64-gnu.node", "956f76f478667f1bacf5b84c33ee8dd0bd030395ff1b8fab279584d39f169e62"),
    }
    result = {}
    for label, (file, digest) in files.items():
        resolved = file.resolve(strict=True)
        if os.path.commonpath((str(modules), str(resolved))) != str(modules) or sha256_file(resolved) != digest:
            raise RuntimeError(f"Installed Oxlint {label} bytes or path differ from the pinned package")
        result[label] = str(resolved)
        result[label + "Sha256"] = digest
    node = shutil.which("node")
    if node is None:
        raise RuntimeError("The native Oxlint Node interpreter is unavailable")
    result["node"] = normalized(node)
    result["nodeSha256"] = sha256_file(pathlib.Path(result["node"]))
    return result


def sample_oxlint_binding(pid: int, expected: dict[str, str]) -> dict[str, Any] | None:
    """Read only a mapping of the selected installed addon in the live lint process."""
    binding = pathlib.Path(expected["oxlintBinding"]).resolve(strict=True)
    before = binding.stat()
    try:
        maps = (pathlib.Path("/proc") / str(pid) / "maps").read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return None
    for raw_line in maps.splitlines():
        fields = raw_line.split(maxsplit=5)
        if len(fields) != 6:
            continue
        try:
            major, minor = (int(part, 16) for part in fields[3].split(b":"))
            inode = int(fields[4])
            mapped = pathlib.Path(os.fsdecode(fields[5])).resolve(strict=True)
        except (OSError, ValueError):
            continue
        if (mapped == binding and inode == before.st_ino
                and major == os.major(before.st_dev) and minor == os.minor(before.st_dev)):
            digest = sha256_file(binding)
            after = binding.stat()
            if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
                after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns
            ) or digest != expected["oxlintBindingSha256"]:
                raise RuntimeError("Oxlint mapped addon changed or differs from the pinned package")
            return {"path": str(binding), "sha256": digest, "device": before.st_dev,
                    "inode": before.st_ino, "mapsSha256": sha256_bytes(maps), "observedAt": utc_now()}
    return None


def observation_pids(preferred_pid: int | None):
    if preferred_pid is not None:
        yield preferred_pid

    for item in os.scandir("/proc"):
        if item.name.isdigit():
            pid = int(item.name)
            if pid != preferred_pid:
                yield pid


def observe_roles(
    observer: Any,
    expected: dict[str, str],
    generations: dict[int, Any],
    roles: dict[str, int],
    tid_groups: dict[int, int],
    preferred_pid: int | None = None,
    normal_stop: tuple[Any, Any] | None = None,
    *,
    trace_directory: pathlib.Path | None = None,
    confirmed_oxlint_host: Any = None,
) -> None:
    try:
        host_generation = read_host_generation(pathlib.Path(expected["hostPidFile"]))
    except (OSError, ValueError) as error:
        raise observer.CaptureError(f"Could not read the installed test host generation: {error}") from error

    for pid in observation_pids(preferred_pid):
        if pid in generations:
            generation = generations[pid]
            deferred_eslint = getattr(generation, "installedEslintDeferredParentSample", None)

            if generation.check_exit():
                if deferred_eslint is not None:
                    raise observer.CaptureError(f"Retained ESLint child {pid} exited before its fresh parent sample")

                continue

            # The normal stop has its own PIDFD and raw exit checks after a complete live image.
            if normal_stop is not None:
                stop_host, stop_child = normal_stop
                if generation is stop_child and not stop_host.check_exit():
                    continue

            gui_sample_started_ns = time.time_ns() if roles.get("code-gui") == pid else None
            deferred_gui = getattr(generation, "installedGuiDeferredParentSample", None)

            try:
                proc, started_ns, finished_ns = observer.sample_proc(
                    pid, "installed ESLint process resample"
                )
                if getattr(generation, "installedGuiTerminalParentChange", None) is not None:
                    raise observer.CaptureError(f"Retained Code GUI regained a live image after a terminal sample: {pid}")
                observer.validate_retained_generation(
                    proc, pid, generation.start_ticks, "installed ESLint process resample"
                )

                if deferred_gui is not None:
                    if proc != deferred_gui["identity"]:
                        raise observer.CaptureError(f"Retained Code GUI changed its deferred image or parent: {pid}")

                    continue

                if hasattr(generation, "installedHesperiaTerminalParentSample"):
                    raise observer.CaptureError(
                        f"Installed Hesperia zombie regained a live image: PID {pid}"
                    )
                if roles.get("oxlint-language-server") == pid and not hasattr(generation, "oxlintBindingSample"):
                    binding = sample_oxlint_binding(pid, expected)
                    if binding is not None:
                        after_binding, _, _ = observer.sample_proc(pid, "Oxlint binding mapping recheck")
                        observer.validate_retained_generation(
                            after_binding, pid, generation.start_ticks, "Oxlint binding mapping recheck"
                        )
                        if generation.check_exit():
                            raise observer.CaptureError("Oxlint exited during native binding observation")
                        generation.oxlintBindingSample = binding
                late_transitions = generation.parent_transitions

                if late_transitions:
                    transition = late_transitions[0]

                    if (
                        roles.get("eslint-language-server", roles.get("oxlint-language-server")) != pid
                        or proc["ppid"] != transition["newParentPid"]
                    ):
                        raise observer.CaptureError(
                            f"Installed ESLint process {pid} changed parent again: "
                            + json.dumps(
                                {
                                    "originalParentPid": generation.ppid,
                                    "acceptedParentPid": transition["newParentPid"],
                                    "observed": {
                                        key: proc.get(key)
                                        for key in ("pid", "tgid", "startTicks", "ppid")
                                    },
                                },
                                separators=(",", ":"),
                            )
                        )

                    generation.observe(proc, started_ns, finished_ns)
                elif proc["ppid"] != generation.ppid or deferred_eslint is not None:
                    if proc["ppid"] == 1 and [role for role, owner in roles.items() if owner == pid] == ["code-gui"]:
                        defer_gui_live_parent_sample(observer, generation, proc, started_ns, finished_ns)
                        continue

                    record_late_eslint_parent_transition(
                        observer,
                        generation,
                        roles,
                        generations,
                        host_generation,
                        proc,
                        trace_directory,
                        tid_groups,
                    )
                else:
                    incomplete = getattr(generation, "installedIncompleteExecutableSample", None)

                    if incomplete is not None and roles.get("hesperia-language-server") == pid:
                        if role_for(proc, expected, host_generation) != "hesperia-language-server":
                            raise observer.CaptureError(
                                f"The installed Hesperia server changed image after executable loss: PID {pid}"
                            )

                    if incomplete is not None and roles.get("extension-host") == pid:
                        if expected.get("nativeRole") == "oxlint-language-server" and (
                            confirmed_oxlint_host is not generation
                            or generation.parent_transitions
                            or role_for(proc, expected, host_generation) != "extension-host"
                            or not incomplete.get("postStopRecheck", {}).get("liveRecoveryAllowed")
                        ):
                            raise observer.CaptureError(
                                f"Installed Oxlint Extension Host regained a live image after terminal evidence: PID {pid}"
                            )

                        sample = generation._terminal_sample

                        if sample is None or any(
                            proc[key] != sample[0][key] for key in ("executablePath", "argv")
                        ):
                            raise observer.CaptureError(
                                f"The installed Extension Host changed image after executable loss: PID {pid}"
                            )

                    generation.observe(proc, started_ns, finished_ns)
                    if incomplete is not None:
                        generation.installedIncompleteExecutableSample = None
            except observer.IncompleteProcExecutable as error:
                if deferred_gui is not None:
                    observer.validate_retained_generation(error.proc, pid, generation.start_ticks, error.stage)

                    if error.proc["ppid"] != 1 or not generation.check_exit():
                        raise

                    continue

                if hasattr(generation, "installedHesperiaTerminalParentSample"):
                    raise observer.CaptureError(
                        f"Installed Hesperia zombie regained a partial live image: PID {pid}"
                    ) from error
                matching_roles = [role for role, role_pid in roles.items() if role_pid == pid]

                if matching_roles not in (["code-gui"], ["extension-host"], ["hesperia-language-server"]):
                    raise

                role = matching_roles[0]
                native_role = expected.get("nativeRole", "eslint-language-server")
                oxlint_host = role == "extension-host" and native_role == "oxlint-language-server"

                if role == "extension-host" and native_role not in ("eslint-language-server", "oxlint-language-server"):
                    raise

                observer.validate_retained_generation(
                    error.proc, pid, generation.start_ticks, f"incomplete installed {role} executable sample"
                )
                sample = generation._complete_sample() or generation._terminal_sample

                if sample is None:
                    raise observer.CaptureError(
                        f"Incomplete installed {role} sample has no prior image: PID {pid}"
                    ) from error

                if any(partial["ppid"] != generation.ppid for partial in (error.proc, sample[0])):
                    raise observer.CaptureError(
                        f"Incomplete installed {role} sample has a mismatched parent: PID {pid}"
                    ) from error

                if role == "hesperia-language-server":
                    host_pid = roles.get("extension-host")
                    host = generations.get(host_pid) if host_pid is not None else None

                    if (
                        host is None
                        or host_generation != (host.pid, host.start_ticks)
                        or generation.ppid != host.pid
                        or generation.parent_transitions
                        or role_for(sample[0], expected, host_generation) != role
                    ):
                        raise observer.CaptureError(
                            f"Incomplete installed Hesperia server sample has no matching marked host: PID {pid}"
                        ) from error

                if role == "extension-host" and (
                    generation.parent_transitions
                    or role_for(sample[0], expected, host_generation) != role
                ):
                    raise observer.CaptureError(
                        f"Incomplete installed Extension Host sample has no matching marked image: PID {pid}"
                    ) from error

                terminal = None
                pending_recheck = None

                if oxlint_host:
                    stage = "installed Oxlint Extension Host terminal executable recheck"

                    try:
                        terminal = observer.read_proc_kernel_identity(pid, stage, allow_terminal=True)
                    except (FileNotFoundError, ProcessLookupError):
                        if not generation.check_exit():
                            pending_recheck = {"kernelIdentity": None, "liveRecoveryAllowed": True}
                    else:
                        observer.validate_retained_generation(terminal, pid, generation.start_ticks, stage)

                        if terminal["ppid"] != generation.ppid:
                            raise error

                        if terminal["state"] not in {"Z", "X", "x"}:
                            if not generation.check_exit():
                                pending_recheck = {"kernelIdentity": terminal, "liveRecoveryAllowed": True}

                            terminal = None

                    if pending_recheck is not None:
                        prior = getattr(generation, "installedIncompleteExecutableSample", None)

                        if confirmed_oxlint_host is not generation or (
                            prior is not None and not prior.get("postStopRecheck", {}).get("liveRecoveryAllowed")
                        ):
                            raise error

                # Losing /proc/exe can precede PIDFD readiness. This retains only the
                # prior full image for the later raw exec and exit check.
                generation.mark_image_incomplete()
                generation._terminal_sample = sample
                generation.installedIncompleteExecutableSample = {
                    "stage": error.stage,
                    "kernelIdentity": dict(error.proc),
                }

                if oxlint_host:
                    generation.installedIncompleteExecutableSample["terminalKernelIdentity"] = terminal

                if pending_recheck is not None:
                    generation.installedIncompleteExecutableSample["postStopRecheck"] = pending_recheck

                    if not hasattr(generation, "observedOxlintPostStopRecheck"):
                        generation.observedOxlintPostStopRecheck = {
                            "stage": error.stage,
                            "kernelIdentity": dict(error.proc),
                            "secondKernelIdentity": pending_recheck["kernelIdentity"],
                            "originalPidfdReady": False,
                        }

                generation.check_exit()
            except observer.ZombieProcSample as error:
                if deferred_gui is not None:
                    observer.defer_verified_zombie(
                        generation, error.proc, deferred_gui["identity"], "deferred installed Code GUI resample"
                    )
                    continue

                matching_roles = [name for name, role_pid in roles.items() if role_pid == pid]

                if len(matching_roles) == 1:
                    defer_installed_role_zombie(
                        observer,
                        generation,
                        error,
                        "retained installed process role resample",
                        matching_roles[0],
                        host_generation,
                        roles,
                        generations,
                        expected=expected,
                        sample_started_ns=gui_sample_started_ns,
                    )

                    if confirmed_oxlint_host is generation:
                        incomplete = getattr(generation, "installedIncompleteExecutableSample", None)
                        recheck = incomplete.get("postStopRecheck") if incomplete is not None else None

                        if recheck is not None:
                            recheck["liveRecoveryAllowed"] = False
                elif not generation.check_exit():
                    raise observer.CaptureError(
                        f"Installed editor process {pid} zombie has no unique retained role before pidfd readiness "
                        f"({type(error).__name__}: {error})"
                    ) from error
            except (FileNotFoundError, ProcessLookupError) as error:
                if not generation.check_exit():
                    raise observer.CaptureError(
                        f"Installed editor process {pid} lost identity before pidfd readiness "
                        f"({type(error).__name__}: {error})"
                    ) from error

            continue

        argv = process_cmdline(pid)

        if not argv:
            continue

        try:
            proc, started_ns, finished_ns = observer.sample_proc(
                pid, "installed ESLint process admission"
            )
        except (FileNotFoundError, ProcessLookupError, observer.CaptureError):
            continue

        role = role_for(proc, expected, host_generation)

        if role is None:
            continue

        if role == "code-gui":
            # A forked helper can temporarily carry the browser's executable and arguments.
            try:
                parent, parent_started_ns, parent_finished_ns = observer.sample_proc(
                    proc["ppid"], "installed Code GUI launcher"
                )
            except (FileNotFoundError, ProcessLookupError, observer.CaptureError):
                continue

            if not is_waiting_code_cli(parent["executablePath"], parent["argv"], expected):
                continue

        if role == "eslint-language-server":
            if host_generation is None or proc["ppid"] != host_generation[0]:
                continue

            try:
                parent = observer.read_proc_kernel_identity(
                    proc["ppid"], "installed ESLint marked host admission"
                )
            except (FileNotFoundError, ProcessLookupError, observer.CaptureError):
                continue

            if (parent["pid"], parent["startTicks"]) != host_generation:
                continue

        prior = roles.get(role)

        if prior is not None and prior != pid:
            raise observer.CaptureError(
                f"More than one {role} generation matched the isolated editor session: PIDs {prior} and {pid}"
            )

        try:
            pidfd = os.pidfd_open(pid, 0)
        except OSError as error:
            raise observer.CaptureError(f"Could not retain PIDFD for {role} PID {pid}: {error}") from error

        try:
            kernel = observer.read_proc_kernel_identity(pid, f"{role} PIDFD admission")
            observer.validate_retained_generation(
                kernel, pid, int(proc["startTicks"]), f"{role} PIDFD admission"
            )

            if kernel["ppid"] != proc["ppid"]:
                raise observer.CaptureError(f"{role} parent changed between process samples")

            generation = observer.Generation(
                pid=pid,
                ppid=int(proc["ppid"]),
                start_ticks=int(proc["startTicks"]),
                pidfd=pidfd,
                attached_at=utc_now(),
            )
            generation.observe(proc, started_ns, finished_ns)

            if role == "code-gui":
                # Losing this extra proof only prevents terminal-parent attribution.
                try:
                    parent_kernel = observer.read_proc_kernel_identity(
                        parent["pid"], "installed Code GUI launcher recheck"
                    )
                    observer.validate_retained_generation(
                        parent_kernel, proc["ppid"], parent["startTicks"], "installed Code GUI launcher recheck"
                    )
                except (FileNotFoundError, ProcessLookupError, observer.CaptureError):
                    parent_kernel = None

                if parent_kernel is not None and parent_kernel["ppid"] == parent["ppid"]:
                    generation.installedGuiWaitingCreator = {
                        "identity": parent,
                        "sampleStartedNs": parent_started_ns,
                        "sampleFinishedNs": parent_finished_ns,
                    }

            generations[pid] = generation
            roles[role] = pid
        except BaseException:
            os.close(pidfd)
            raise

    observer.remember_tid_groups(tid_groups, generations)


def require_unique_hesperia_exec(
    observer: Any,
    trace: dict[str, Any],
    expected_entry: str,
    host_pid: int,
    selected_pid: int,
    host_exec_completion_ns: int,
    host_terminal_ns: int,
) -> dict[str, Any]:
    matches = [
        (observer.raw_trace_tgid(tid, trace), event)
        for tid, events in trace["execs"].items()
        for event in events
        if any(os.path.isabs(value) and normalized(value) == expected_entry for value in event["argv"])
    ]

    if len(matches) != 1 or matches[0][0] != selected_pid:
        raise observer.CaptureError("The installed Hesperia server exec was not unique")

    creators = trace["creations"].get(selected_pid, [])

    if (
        len(creators) != 1
        or creators[0]["thread"]
        or observer.raw_trace_tgid(creators[0]["parentTid"], trace) != host_pid
    ):
        raise observer.CaptureError("The installed Hesperia server has no direct marked host creator")

    creator_start_ns = creators[0]["startNs"]

    if (
        creator_start_ns <= host_exec_completion_ns
        or creator_start_ns >= host_terminal_ns
        or matches[0][1]["startNs"] < creator_start_ns
    ):
        raise observer.CaptureError("The installed Hesperia server exec has impossible creator timing")

    return matches[0][1]


def verify_hesperia_terminal_parent_sample(
    observer: Any,
    generation: Any,
    host: Any,
    host_marker: tuple[int, int] | None,
    exec_event: dict[str, Any],
    trace: dict[str, Any],
    tid_groups: dict[int, int],
) -> dict[str, Any]:
    sample = generation.installedHesperiaTerminalParentSample
    host_identity = (host.pid, host.start_ticks)
    host_members, host_terminal_ns = observer.raw_process_group_closure(host.pid, trace, tid_groups)
    _, child_terminal_ns = observer.raw_process_group_closure(generation.pid, trace, tid_groups)

    if (
        host_marker != host_identity
        or (sample["originalHostPid"], sample["originalHostStartTicks"]) != host_identity
        or generation.ppid != host.pid
        or host_terminal_ns >= child_terminal_ns
        or sample["observedNs"] < host_terminal_ns
        or any(trace["exits"][tid]["outcome"] != {"kind": "exit", "status": 0} for tid in host_members)
        or not observer.confirm_traced_exit(host, trace, tid_groups)
    ):
        raise observer.CaptureError(
            f"Installed Hesperia zombie has no verified prior retirement of its original host: PID {generation.pid}"
        )

    observer.validate_retained_generation(
        sample["identity"], generation.pid, generation.start_ticks, sample["stage"]
    )
    verified_image = observer.terminal_image_after_exec(generation, exec_event, trace, tid_groups)
    if verified_image["argv"] != exec_event["argv"]:
        raise observer.CaptureError(
            f"Installed Hesperia zombie image does not match its traced exec: PID {generation.pid}"
        )
    return {
        **sample,
        "originalHostTerminalNs": host_terminal_ns,
        "serverTerminalNs": child_terminal_ns,
    }


def verify_oxlint_host_terminal_image(
    observer: Any,
    generation: Any,
    exec_event: dict[str, Any],
    trace: dict[str, Any],
    tid_groups: dict[int, int],
) -> None:
    creators = trace["creations"].get(generation.pid, [])

    if (
        len(creators) != 1
        or creators[0]["thread"]
        or not observer.raw_process_creation_is_supported(creators[0])
        or observer.raw_trace_tgid(creators[0]["parentTid"], trace) != generation.ppid
    ):
        raise observer.CaptureError("Installed Oxlint Extension Host terminal image has no matching raw creator")

    observer.terminal_image_after_exec(generation, exec_event, trace, tid_groups)


def traced_code_gui_pids(
    observer: Any,
    trace: dict[str, Any],
    tid_groups: dict[int, int],
    generations: dict[int, Any],
    expected: dict[str, str],
) -> set[int]:
    code_executable = expected["codeExecutable"]
    candidates = {
        observer.raw_trace_tgid(tid, trace)
        for tid, events in trace["execs"].items()
        if any(
            has_installed_editor_flags(event["argv"], expected)
            and (event["path"] == "/proc/self/exe" or normalized(event["path"]) == code_executable)
            for event in events
        )
    }
    return {
        pid
        for pid in candidates
        if any(
            role_for({"executablePath": event["resolvedPath"], "argv": event["argv"]}, expected, None)
            == "code-gui"
            for event in observer.native_execs_for_generation(
                pid, trace, tid_groups, generations, code_executable
            )
        )
    }


def sample_stop_clock() -> dict[str, int]:
    before = time.monotonic_ns()
    realtime = time.time_ns()
    return {"observedNs": realtime, "monotonicBeforeNs": before, "monotonicAfterNs": time.monotonic_ns()}


def oxlint_stop_clock_consistent(start: dict[str, int], end: dict[str, int]) -> bool:
    skew = OXLINT_STOP_CLOCK_SKEW_NS
    shortest = end["monotonicBeforeNs"] - start["monotonicAfterNs"]
    longest = end["monotonicAfterNs"] - start["monotonicBeforeNs"]
    realtime_elapsed = end["observedNs"] - start["observedNs"]
    return (
        0 <= start["monotonicAfterNs"] - start["monotonicBeforeNs"] <= skew
        and 0 <= end["monotonicAfterNs"] - end["monotonicBeforeNs"] <= skew
        and 0 <= shortest
        and shortest - skew <= realtime_elapsed <= longest + skew
    )


class NativeOxlintStop:
    def __init__(self, directory: pathlib.Path):
        self.directory = directory
        self.pair: tuple[Any, Any] | None = None
        self.identity: dict[str, int] | None = None
        self.before: dict[str, Any] | None = None
        self.issuance: dict[str, Any] | None = None
        self.evidence: dict[str, Any] | None = None
        self.error: str | None = None

    def read(self, name: str) -> tuple[Any, str] | None:
        try:
            with (self.directory / name).open("rb") as stream:
                raw = stream.read(257)
        except FileNotFoundError:
            return None
        if not raw or len(raw) > 256:
            raise ValueError("Invalid installed Oxlint stop record size")
        return json.loads(raw), sha256_bytes(raw)

    def publish(self, name: str, value: dict[str, int | str]) -> None:
        path = self.directory / name
        pending = path.with_suffix(".pending")
        with pending.open("x", encoding="utf-8") as stream:
            json.dump(value, stream)
        try:
            os.link(pending, path)
        finally:
            pending.unlink()

    @staticmethod
    def require_live_host(observer: Any, host: Any, expected: dict[str, str]) -> dict[str, Any]:
        marker = read_host_generation(pathlib.Path(expected["hostPidFile"]))
        if marker != (host.pid, host.start_ticks) or host.check_exit():
            raise observer.CaptureError("The marked Extension Host is no longer live during the Oxlint stop")
        stage = "installed Oxlint stop Extension Host"
        proc = observer.read_proc_kernel_identity(host.pid, stage)
        observer.validate_retained_generation(proc, host.pid, host.start_ticks, stage)
        if host.check_exit():
            raise observer.CaptureError("The Extension Host retired during the Oxlint stop sample")
        return proc

    def advance(
        self, observer: Any, expected: dict[str, str], generations: dict[int, Any],
        roles: dict[str, int], tid_groups: dict[int, int], trace_directory: pathlib.Path,
    ) -> None:
        if self.evidence is not None or self.error is not None:
            return

        if self.pair is None:
            request_record = self.read("request")
            host = generations.get(roles.get("extension-host", -1))
            child = generations.get(roles.get("oxlint-language-server", -1))
            if request_record is None or host is None or child is None:
                return
            request, _ = request_record
            host_identity = {"hostPid": host.pid, "hostStartTicks": host.start_ticks}
            if (
                request != host_identity or type(request.get("hostPid")) is not int
                or type(request.get("hostStartTicks")) is not int
                or child is host or child.ppid != host.pid or child.parent_transitions
                or child.check_exit() or not hasattr(child, "oxlintBindingSample")
            ):
                raise observer.CaptureError("Oxlint stop did not select the enrolled native child of the marked host")
            self.require_live_host(observer, host, expected)
            stage = "installed Oxlint immediately before normal stop"
            proc, _, _ = observer.sample_proc(child.pid, stage)
            observer.validate_retained_generation(proc, child.pid, child.start_ticks, stage)
            binding = sample_oxlint_binding(child.pid, expected)
            after, started_ns, finished_ns = observer.sample_proc(child.pid, stage)
            observer.validate_retained_generation(after, child.pid, child.start_ticks, stage)
            if (
                binding is None or child.check_exit() or proc["ppid"] != host.pid
                or after["ppid"] != host.pid or proc["executablePath"] != after["executablePath"]
                or proc["argv"] != after["argv"] or role_for(after, expected, None) != "oxlint-language-server"
            ):
                raise observer.CaptureError("Lost the exact live Oxlint Node image or addon before normal stop")
            self.require_live_host(observer, host, expected)
            child.observe(after, started_ns, finished_ns)
            identity = {**host_identity, "nativePid": child.pid, "nativeStartTicks": child.start_ticks}
            self.before = {
                "sampleStartedNs": started_ns,
                "sampleFinishedNs": finished_ns,
                "executablePath": after["executablePath"],
                "binding": binding,
            }
            self.publish("permit", identity)
            self.identity = identity
            self.pair = (host, child)
            return

        host, child = self.pair
        if host.check_exit():
            raise observer.CaptureError("The Extension Host retired before the installed Oxlint stop was confirmed")
        if self.issuance is None:
            issued_record = self.read("issued")
            if child.check_exit():
                raise observer.CaptureError("Oxlint retired before the live stop request could be observed")
            if issued_record is None:
                return
            issued, issued_sha = issued_record
            if issued != self.identity or any(type(value) is not int for value in issued.values()):
                raise observer.CaptureError("Oxlint stop command did not identify the permitted process generation")

            # The host waits for dispatch. Observe its published request and the still-live
            # native generation in the same CLOCK_REALTIME domain as strace's timestamps.
            issued_clock = sample_stop_clock()
            stage = "installed Oxlint at stop dispatch"
            proc = observer.read_proc_kernel_identity(child.pid, stage)
            observer.validate_retained_generation(proc, child.pid, child.start_ticks, stage)
            if proc["ppid"] != host.pid or child.check_exit():
                raise observer.CaptureError("Oxlint lost its original live generation at stop dispatch")
            self.require_live_host(observer, host, expected)
            if child.check_exit():
                raise observer.CaptureError("Oxlint retired before stop dispatch")
            self.publish("dispatch", {**self.identity, "issuedRequestSha256": issued_sha})
            self.issuance = {"issuedRequestSha256": issued_sha, **issued_clock}
            return

        if not child.check_exit():
            return
        invocation_record = self.read("invoked")
        if invocation_record is None:
            return
        invoked, invocation_sha = invocation_record
        issued_sha = self.issuance["issuedRequestSha256"]
        if not isinstance(invoked, dict):
            raise observer.CaptureError("Oxlint stop invocation marker is not an object")
        invoked_at_ms = invoked.get("invokedAtMs")
        if (
            type(invoked_at_ms) is not int or not 0 < invoked_at_ms <= 2**53 - 1
            or invoked != {**self.identity, "issuedRequestSha256": issued_sha, "invokedAtMs": invoked_at_ms}
            or any(type(invoked[key]) is not int for key in self.identity)
        ):
            raise observer.CaptureError("Oxlint stop invocation marker does not match the issued generation")

        # Date.now is sampled after the synchronous command call returns. Account for its
        # millisecond bucket, the permitted wall-clock skew and strace's microsecond precision.
        invoked_upper_ns = (
            (invoked_at_ms + 1) * OXLINT_STOP_MS_NS
            + OXLINT_STOP_CLOCK_SKEW_NS + OXLINT_STOP_TRACE_QUANTUM_NS
        )
        trace = observer.scan_trace(trace_directory, TRACE_PREFIX)
        if not observer.confirm_traced_exit(child, trace, tid_groups):
            return
        closure = observer.raw_process_group_closure(child.pid, trace, tid_groups)
        members, terminal_ns = closure
        leader_terminal_ns = observer.trace_time_ns(trace["exits"][child.pid]["line"])
        if not self.issuance["observedNs"] < invoked_upper_ns < leader_terminal_ns:
            raise observer.CaptureError("Raw Oxlint leader retirement is not strictly after the bounded command invocation")
        creators = trace["creations"].get(child.pid, [])
        native_exec = observer.latest_native_exec(
            child.pid, trace, tid_groups, generations, expected["oxlintNodeExecutable"]
        )
        if (
            len(creators) != 1 or creators[0]["thread"]
            or not observer.raw_process_creation_is_supported(creators[0])
            or observer.raw_trace_tgid(creators[0]["parentTid"], trace) != host.pid
            or creators[0]["completionNs"] >= self.before["sampleStartedNs"]
            or native_exec is None or not child.qualify_after_exec(native_exec)
            or native_exec["resolvedPath"] != self.before["executablePath"]
            or role_for(
                {"executablePath": native_exec["resolvedPath"], "argv": native_exec["argv"]}, expected, None
            ) != "oxlint-language-server"
            or not self.before["sampleFinishedNs"] <= self.issuance["observedNs"] < leader_terminal_ns
            or any(trace["exits"][tid]["outcome"] != {"kind": "exit", "status": 0} for tid in members)
        ):
            raise observer.CaptureError("Oxlint normal stop did not prove the original creator, native exec and clean group exit")

        host_proc = self.require_live_host(observer, host, expected)
        host_live_at = utc_now()
        retirement_clock = sample_stop_clock()
        if observer.utc_time_ns(host_live_at) < terminal_ns or retirement_clock["observedNs"] < terminal_ns:
            raise observer.CaptureError("The live host sample was not ordered after the native Oxlint retirement")
        if not oxlint_stop_clock_consistent(self.issuance, retirement_clock):
            raise observer.CaptureError("Realtime and monotonic elapsed disagree during the Oxlint stop")
        self.publish("retired", {
            **self.identity, "issuedRequestSha256": issued_sha, "invocationSha256": invocation_sha,
        })
        self.evidence = {
            "generation": self.identity,
            "beforeStop": self.before,
            "issuance": self.issuance,
            "invocation": {"sha256": invocation_sha, "invokedAtMs": invoked_at_ms, "upperBoundNs": invoked_upper_ns},
            "retirementClock": retirement_clock,
            "rawCreator": creators[0]["trace"],
            "rawExec": native_exec["trace"],
            "rawLeaderTerminalNs": leader_terminal_ns,
            "rawTerminalNs": terminal_ns,
            "rawRetiredTids": sorted(members),
            "nativePidfdReadyAt": child.ready_at,
            "liveHostAfterNativeExit": {**host_proc, "observedAt": host_live_at},
        }


def run_traced(
    observer: Any,
    output: pathlib.Path,
    phase: str,
    command: list[str],
    environment: dict[str, str],
    timeout_seconds: int,
    *,
    expected_roles: dict[str, str] | None = None,
    code_executable: str | None = None,
) -> dict[str, Any]:
    phase_directory = output / phase
    phase_directory.mkdir(parents=True, exist_ok=False)
    trace_directory = phase_directory / "trace"
    trace_directory.mkdir()
    trace_prefix = str(trace_directory / TRACE_PREFIX)
    stdout_path = phase_directory / "stdout.log"
    stderr_path = phase_directory / "stderr.log"
    strace = shutil.which("strace")

    if not strace:
        raise observer.CaptureError("The official Linux editor setup did not provide strace")

    strace = os.path.realpath(strace)
    timeout = shutil.which("timeout")

    if not timeout:
        raise observer.CaptureError("The Linux installed editor requires GNU timeout")

    version = subprocess.run(
        [strace, "--version"], check=True, capture_output=True, text=True
    ).stdout.splitlines()

    if not version or not version[0].startswith("strace -- version "):
        raise observer.CaptureError("Could not identify the installed strace version")

    strace_command = [
        strace,
        "-ff",
        "-ttt",
        "-v",
        "-s",
        "8192",
        "-e",
        "trace=%process",
        "-o",
        trace_prefix,
        "--",
        os.path.realpath(timeout),
        "--signal=TERM",
        "--kill-after=5s",
        f"{timeout_seconds}s",
        *command,
    ]
    generations: dict[int, Any] = {}
    roles: dict[str, int] = {}
    tid_groups: dict[int, int] = {}
    forced: list[int] = []
    observation_error: str | None = None
    native_stop = (
        NativeOxlintStop(pathlib.Path(expected_roles["nativeStopDirectory"]))
        if expected_roles is not None and expected_roles.get("nativeRole") == "oxlint-language-server"
        else None
    )
    started_at = utc_now()
    started_monotonic = time.monotonic()

    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
        process = subprocess.Popen(
            strace_command,
            env=environment,
            stdout=stdout,
            stderr=stderr,
            start_new_session=True,
        )
        supervisor_pidfd = os.pidfd_open(process.pid, 0)
        supervisor_proc, sample_started_ns, sample_finished_ns = observer.sample_proc(
            process.pid, f"{phase} strace supervisor"
        )
        supervisor = observer.Generation(
            pid=process.pid,
            ppid=supervisor_proc["ppid"],
            start_ticks=supervisor_proc["startTicks"],
            pidfd=supervisor_pidfd,
            attached_at=utc_now(),
        )
        supervisor.observe(supervisor_proc, sample_started_ns, sample_finished_ns)
        deadline = time.monotonic() + timeout_seconds + 15
        timed_out = False

        while process.poll() is None and time.monotonic() < deadline:
            host_to_watch = None

            if expected_roles is not None:
                native_role = expected_roles.get("nativeRole", "eslint-language-server")
                native_server = generations.get(roles.get(native_role, -1))
                host = generations.get(roles.get("extension-host", -1))
                preferred_pid = None

                if (
                    native_server is not None and host is not None
                    and native_server.ppid == host.pid
                    and not native_server.parent_transitions
                    and not native_server.check_exit()
                ):
                    if host.check_exit():
                        preferred_pid = native_server.pid
                    else:
                        host_to_watch = host

                if native_stop is not None:
                    try:
                        native_stop.advance(observer, expected_roles, generations, roles, tid_groups, trace_directory)
                    except (observer.CaptureError, OSError, ValueError, RuntimeError) as error:
                        native_stop.error = str(error)
                pending_stop = (
                    native_stop.pair if native_stop is not None
                    and native_stop.evidence is None and native_stop.error is None else None
                )
                confirmed_oxlint_host = (
                    native_stop.pair[0]
                    if native_stop is not None and native_stop.pair is not None
                    and native_stop.evidence is not None and native_stop.error is None else None
                )

                try:
                    observe_roles(
                        observer, expected_roles, generations, roles, tid_groups, preferred_pid,
                        pending_stop, trace_directory=trace_directory, confirmed_oxlint_host=confirmed_oxlint_host,
                    )
                except observer.CaptureError as error:
                    observation_error = str(error)
                    break

            if host_to_watch is not None:
                # The native server can retire before the next periodic scan after its host exits.
                ready = select.poll()
                ready.register(supervisor.pidfd, select.POLLIN)
                ready.register(host_to_watch.pidfd, select.POLLIN)
                if pending_stop is not None and not pending_stop[1].check_exit():
                    ready.register(pending_stop[1].pidfd, select.POLLIN)
                ready.poll(int(POLL_SECONDS * 1000))
            else:
                try:
                    process.wait(timeout=POLL_SECONDS)
                except subprocess.TimeoutExpired:
                    pass

        if process.poll() is None:
            timed_out = observation_error is None

            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                forced.append(process.pid)

                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

                process.wait(timeout=5)

        timed_out = timed_out or process.returncode in (124, 137)

    if not supervisor.check_exit():
        raise observer.CaptureError(f"{phase} strace supervisor did not retire through its PIDFD")

    try:
        trace = observer.scan_trace(trace_directory, TRACE_PREFIX, final=True)
        trace_files, raw_files = observer.trace_files_manifest(trace_directory, TRACE_PREFIX)
        process_tree_root = observer.validate_complete_raw_process_tree(trace)
    except (observer.CaptureError, OSError) as trace_error:
        os.close(supervisor_pidfd)
        if observation_error is not None:
            raise observer.CaptureError(
                f"{phase} failed: {observation_error}; final trace validation: {trace_error}"
            ) from trace_error
        raise
    receipt: dict[str, Any] = {
        "format": "hesperia-linux-installed-editor-process-phase",
        "version": 1,
        "phase": phase,
        "startedAt": started_at,
        "finishedAt": utc_now(),
        "elapsedSeconds": time.monotonic() - started_monotonic,
        "command": command,
        "straceCommand": strace_command,
        "straceExecutable": strace,
        "straceVersion": version[0],
        "supervisor": {
            **supervisor.identity(),
            "exitCode": process.returncode,
            "pidfdReady": supervisor.check_exit(),
        },
        "processTreeRootPid": process_tree_root,
        "traceFiles": trace_files,
        "traceFileCount": len(trace_files),
        "tracePendingSyscalls": trace["pendingSyscalls"],
        "traceCancelledSyscalls": trace["cancelledSyscalls"],
        "stdout": {"path": str(stdout_path), "sha256": sha256_file(stdout_path)},
        "stderr": {"path": str(stderr_path), "sha256": sha256_file(stderr_path)},
        "timedOut": timed_out,
        "forcedPids": forced,
    }

    if observation_error is not None:
        receipt["observationError"] = observation_error
    if native_stop is not None:
        receipt["nativeOxlintStop"] = native_stop.evidence or {
            "error": native_stop.error or "No confirmed installed Oxlint stop"
        }

    if observation_error is not None or timed_out or forced or process.returncode != 0:
        write_json(phase_directory / "process-phase.json", receipt)
        os.close(supervisor_pidfd)
        raise observer.CaptureError(
            f"{phase} failed or required forced cleanup: {observation_error or json.dumps(receipt)}"
        )

    if expected_roles is not None:
        native_role = expected_roles.get("nativeRole", "eslint-language-server")
        if native_role not in ("eslint-language-server", "oxlint-language-server"):
            raise observer.CaptureError("Unsupported installed native lint role")
        required = {"code-gui", "extension-host", "hesperia-language-server", native_role}

        if set(roles) != required:
            write_json(phase_directory / "process-phase.json", receipt)
            os.close(supervisor_pidfd)
            raise observer.CaptureError(
                f"Installed editor omitted required process roles: {sorted(required - set(roles))}"
            )

        code_gui_pid = roles["code-gui"]

        for role, pid in roles.items():
            generation = generations[pid]

            if not observer.confirm_traced_exit(generation, trace, tid_groups):
                write_json(phase_directory / "process-phase.json", receipt)
                os.close(supervisor_pidfd)
                raise observer.CaptureError(f"{role} has no complete raw exit plus retained PIDFD readiness")

        try:
            eslint_generation = generations[roles[native_role]]
            if getattr(eslint_generation, "installedEslintDeferredParentSample", None) is not None:
                raise observer.CaptureError(
                    "Retained ESLint child finished without a fresh parent sample after its original Host retired"
                )

            owner_processes = {
                role: observer.process_event(
                    generations[pid],
                    trace,
                    tid_groups,
                    raw_files,
                    generations,
                    code_executable or "",
                    code_gui_pid,
                )
                for role, pid in sorted(roles.items())
            }
            for role, pid in roles.items():
                zombie_sample = getattr(generations[pid], "installedZombieSample", None)

                if zombie_sample is not None:
                    owner_processes[role]["verifiedZombieSample"] = zombie_sample

            receipt["ownerProcesses"] = owner_processes

            retained_host = generations[roles["extension-host"]]
            eslint_creator = owner_processes[native_role]["creator"]

            if eslint_creator is not None and eslint_creator["parentPid"] == retained_host.pid:
                if eslint_generation.parent_transitions:
                    if read_host_generation(pathlib.Path(expected_roles["hostPidFile"])) != (
                        retained_host.pid,
                        retained_host.start_ticks,
                    ):
                        raise observer.CaptureError("Installed ESLint late parent proof lost the exact host marker")

                    if cancelled_process_creator_in_group(observer, retained_host.pid, trace, tid_groups):
                        raise observer.CaptureError("Original Host group has an unresolved cancelled process creator")

                    owner_processes[native_role]["lateParentTransition"] = (
                        observer.validate_late_parent_transition(
                            eslint_generation,
                            retained_host,
                            eslint_generation.parent_transitions[0],
                            trace,
                            tid_groups,
                            raw_files,
                        )
                    )
                else:
                    observer.require_late_parent_sample_if_needed(
                        eslint_generation,
                        retained_host,
                        trace,
                        tid_groups,
                    )

            gui = owner_processes["code-gui"]
            gui_parent_pid = generations[code_gui_pid].ppid
            gui_creators = trace["creations"].get(code_gui_pid, [])
            cli_exec = observer.latest_native_exec(
                gui_parent_pid, trace, tid_groups, generations, expected_roles["codeExecutable"]
            )
            if (
                cli_exec is None
                or not is_waiting_code_cli(cli_exec["resolvedPath"], cli_exec["argv"], expected_roles)
                or len(gui_creators) != 1
                or observer.raw_trace_tgid(gui_creators[0]["parentTid"], trace) != gui_parent_pid
                or cli_exec["completionNs"] >= gui_creators[0]["startNs"]
            ):
                raise observer.CaptureError("The installed Code GUI has no original waiting CLI creator")

            gui_exec = observer.latest_native_exec(
                code_gui_pid, trace, tid_groups, generations, expected_roles["codeExecutable"]
            )
            if gui_exec is None or any(
                role_for({"executablePath": executable, "argv": argv}, expected_roles, None)
                != "code-gui"
                for executable, argv in (
                    (gui["executablePath"], gui["procArgv"]),
                    (gui_exec["resolvedPath"], gui_exec["argv"]),
                )
            ):
                raise observer.CaptureError("The retired Code GUI image no longer matched the isolated launch")

            gui_generation = generations[code_gui_pid]

            if getattr(gui_generation, "installedGuiTerminalParentChange", None) is not None:
                gui["verifiedTerminalParentChange"] = verify_gui_terminal_parent_change(
                    observer, gui_generation, gui_creators[0], cli_exec, gui_exec, trace, tid_groups
                )

            deferred_gui_sample = getattr(gui_generation, "installedGuiDeferredParentSample", None)

            if deferred_gui_sample is not None:
                gui["verifiedExitAfterLiveParentSample"] = verify_gui_terminal_parent_change(
                    observer, gui_generation, gui_creators[0], cli_exec, gui_exec, trace, tid_groups,
                    deferred_live=deferred_gui_sample,
                )

            incomplete_gui_sample = getattr(gui_generation, "installedIncompleteExecutableSample", None)

            if incomplete_gui_sample is not None:
                observer.terminal_image_after_exec(gui_generation, gui_exec, trace, tid_groups)
                gui["verifiedIncompleteExecutableSample"] = incomplete_gui_sample

            traced_gui_pids = traced_code_gui_pids(observer, trace, tid_groups, generations, expected_roles)
            if traced_gui_pids != {code_gui_pid}:
                raise observer.CaptureError(
                    f"The installed editor trace does not uniquely select the live Code GUI PID {code_gui_pid}: "
                    f"{sorted(traced_gui_pids)}"
                )

            if gui["outcome"] != {"kind": "exit", "status": 0}:
                raise observer.CaptureError("The retired Code GUI did not exit successfully")

            host = owner_processes["extension-host"]
            host_pid_file = pathlib.Path(expected_roles["hostPidFile"])
            retained_host = generations[host["pid"]]
            latest_host_exec = observer.latest_native_exec(
                retained_host.pid, trace, tid_groups, generations, expected_roles["codeExecutable"]
            )
            if (
                read_host_generation(host_pid_file) != (retained_host.pid, retained_host.start_ticks)
                or latest_host_exec is None
                or latest_host_exec["resolvedPath"] != code_executable
                or host["executablePath"] != code_executable
                or not observer.is_node_service_argv(latest_host_exec["argv"])
                or not observer.has_node_service_proc_history(
                    retained_host, expected_roles["codeExecutable"], latest_host_exec
                )
            ):
                raise observer.CaptureError("Installed test host did not match a traced Code NodeService generation")

            native_title = " ".join([host["executablePath"], *latest_host_exec["argv"][1:]])
            if not observer.is_node_service_argv(host["procArgv"]) and host["procArgv"] != [native_title]:
                raise observer.CaptureError("The retained Extension Host image did not match its native role")

            if native_role == "oxlint-language-server":
                native = owner_processes[native_role]
                binding_sample = getattr(generations[roles[native_role]], "oxlintBindingSample", None)
                if binding_sample is None:
                    raise observer.CaptureError("No live mapping of the pinned Oxlint native binding was observed")
                native["nativeBindingSample"] = binding_sample
                native_exec = observer.latest_native_exec(
                    roles[native_role], trace, tid_groups, generations,
                    expected_roles["oxlintNodeExecutable"],
                )
                if native_exec is None or any(
                    role_for({"executablePath": executable, "argv": argv}, expected_roles, None) != native_role
                    for executable, argv in (
                        (native["executablePath"], native["procArgv"]),
                        (native_exec["resolvedPath"], native_exec["argv"]),
                    )
                ):
                    raise observer.CaptureError("Oxlint live and traced Node entry do not match the selected --lsp invocation")
                stop = native_stop.evidence if native_stop is not None else None
                _, host_terminal_ns = observer.raw_process_group_closure(host["pid"], trace, tid_groups)
                members, terminal_ns = observer.raw_process_group_closure(native["pid"], trace, tid_groups)
                leader_terminal_ns = observer.trace_time_ns(trace["exits"][native["pid"]]["line"])
                if (
                    stop is None or native["creator"] is None
                    or native["creator"]["parentPid"] != host["pid"]
                    or native["creator"]["trace"] != stop["rawCreator"]
                    or native_exec["trace"] != stop["rawExec"]
                    or sorted(members) != stop["rawRetiredTids"]
                    or leader_terminal_ns != stop["rawLeaderTerminalNs"]
                    or not stop["issuance"]["observedNs"] < stop["invocation"]["upperBoundNs"] < leader_terminal_ns
                    or not oxlint_stop_clock_consistent(stop["issuance"], stop["retirementClock"])
                    or terminal_ns != stop["rawTerminalNs"] or terminal_ns >= host_terminal_ns
                    or native["outcome"] != {"kind": "exit", "status": 0}
                    or any(item["outcome"] != {"kind": "exit", "status": 0} for item in native["threadExits"])
                ):
                    raise observer.CaptureError("Final trace did not confirm the selected Oxlint stop while its host was live")

            hesperia_pid = roles["hesperia-language-server"]
            hesperia_generation = generations[hesperia_pid]
            _, host_terminal_ns = observer.raw_process_group_closure(host["pid"], trace, tid_groups)
            hesperia_event = require_unique_hesperia_exec(
                observer, trace, expected_roles["languageServerEntry"], host["pid"], hesperia_pid,
                latest_host_exec["completionNs"], host_terminal_ns,
            )
            hesperia_exec = observer.latest_native_exec(
                hesperia_pid, trace, tid_groups, generations, expected_roles["codeExecutable"]
            )
            hesperia = owner_processes["hesperia-language-server"]

            if (
                hesperia_generation.ppid != host["pid"]
                or hesperia_exec is None
                or hesperia_exec["trace"] != hesperia_event["trace"]
                or hesperia_exec["resolvedPath"] != hesperia["executablePath"]
                or role_for(
                    {"executablePath": hesperia["executablePath"], "argv": hesperia["procArgv"], "ppid": host["pid"]},
                    expected_roles,
                    (retained_host.pid, retained_host.start_ticks),
                ) != "hesperia-language-server"
            ):
                raise observer.CaptureError("The selected Hesperia server did not retain its unique traced exec")

            if hasattr(hesperia_generation, "installedHesperiaTerminalParentSample"):
                hesperia["verifiedTerminalParentSample"] = verify_hesperia_terminal_parent_sample(
                    observer, hesperia_generation, retained_host, read_host_generation(host_pid_file),
                    hesperia_exec, trace, tid_groups,
                )

            incomplete_hesperia_sample = getattr(
                hesperia_generation, "installedIncompleteExecutableSample", None
            )

            if incomplete_hesperia_sample is not None:
                observer.terminal_image_after_exec(hesperia_generation, hesperia_exec, trace, tid_groups)
                hesperia["verifiedIncompleteExecutableSample"] = incomplete_hesperia_sample

            incomplete_host_sample = getattr(retained_host, "installedIncompleteExecutableSample", None)

            if incomplete_host_sample is not None:
                if native_role == "oxlint-language-server":
                    if (
                        stop is None
                        or stop["generation"]["hostPid"] != retained_host.pid
                        or stop["generation"]["hostStartTicks"] != retained_host.start_ticks
                        or stop["liveHostAfterNativeExit"]["ppid"] != retained_host.ppid
                    ):
                        raise observer.CaptureError("Installed Oxlint Extension Host terminal image lost the stopped pair")

                    verify_oxlint_host_terminal_image(observer, retained_host, latest_host_exec, trace, tid_groups)
                else:
                    observer.terminal_image_after_exec(retained_host, latest_host_exec, trace, tid_groups)

                host["verifiedIncompleteExecutableSample"] = incomplete_host_sample

            post_stop_recheck = getattr(retained_host, "observedOxlintPostStopRecheck", None)
            if post_stop_recheck is not None:
                host["observedOxlintPostStopRecheck"] = post_stop_recheck

            observer.require_traced_ancestor(host["pid"], code_gui_pid, trace, tid_groups)
            for role in ("hesperia-language-server", native_role):
                observer.require_traced_ancestor(roles[role], host["pid"], trace, tid_groups)
            receipt["extensionHostPidFile"] = {
                "path": str(host_pid_file),
                "sha256": sha256_file(host_pid_file),
            }
        except (observer.CaptureError, OSError, ValueError) as error:
            receipt["roleValidationError"] = str(error)
            write_json(phase_directory / "process-phase.json", receipt)
            os.close(supervisor_pidfd)
            raise

    write_json(phase_directory / "process-phase.json", receipt)
    os.close(supervisor_pidfd)

    return receipt


def read_vsix(
    path: pathlib.Path, digest: str, extension_id: str, version: str
) -> dict[str, Any]:
    if sha256_file(path) != digest:
        raise RuntimeError(f"VSIX archive hash mismatch: {path}")

    with zipfile.ZipFile(path) as archive:
        manifest_bytes = archive.read("extension/package.json")
        manifest = json.loads(manifest_bytes)

        if f"{manifest.get('publisher')}.{manifest.get('name')}" != extension_id:
            raise RuntimeError(f"VSIX identity mismatch: {path}")

        if manifest.get("version") != version:
            raise RuntimeError(f"VSIX version mismatch: {path}")

        main = manifest.get("main")

        if not isinstance(main, str) or not main.startswith("./"):
            raise RuntimeError(f"VSIX has no package-owned main entry: {path}")

        main_stem = "extension/" + main[2:]
        member_names = set(archive.namelist())
        main_candidates = (
            main_stem,
            main_stem + ".js",
            main_stem + ".cjs",
            main_stem + ".mjs",
            main_stem.rstrip("/") + "/index.js",
        )
        main_members = [candidate for candidate in main_candidates if candidate in member_names]

        if len(main_members) != 1:
            raise RuntimeError(f"VSIX main does not resolve to one staged file: {path}")

        main_relative = main_members[0].removeprefix("extension/")
        main_bytes = archive.read(main_members[0])
        selected_members = {}

        for member in (
            "extension/client/out/extension.js",
            "extension/server/out/eslintServer.js",
        ):
            if member in archive.namelist():
                selected_members[member] = sha256_bytes(archive.read(member))

        return {
            "id": extension_id,
            "version": version,
            "sha256": digest,
            "manifestSha256": sha256_bytes(manifest_bytes),
            "main": main,
            "mainRelative": main_relative,
            "mainSha256": sha256_bytes(main_bytes),
            "members": selected_members,
            "manifest": manifest,
        }


def find_installed_extension(
    extensions: pathlib.Path, expected: dict[str, Any]
) -> dict[str, Any]:
    matches = []

    for child in extensions.iterdir():
        manifest_path = child / "package.json"

        if not manifest_path.is_file():
            continue

        manifest_bytes = manifest_path.read_bytes()
        manifest = json.loads(manifest_bytes)

        if (
            f"{manifest.get('publisher')}.{manifest.get('name')}" == expected["id"]
            and manifest.get("version") == expected["version"]
        ):
            matches.append((child, manifest_bytes, manifest))

    if len(matches) != 1:
        raise RuntimeError(
            f"Expected one installed {expected['id']} extension, found {len(matches)}"
        )

    root, manifest_bytes, manifest = matches[0]

    main_path = root / expected["mainRelative"]

    if not main_path.is_file() or sha256_file(main_path) != expected["mainSha256"]:
        raise RuntimeError(f"Installed {expected['id']} main entry differs from its VSIX")

    for member, expected_hash in expected["members"].items():
        relative_path = member.removeprefix("extension/")
        installed_member = root / relative_path

        if not installed_member.is_file() or sha256_file(installed_member) != expected_hash:
            raise RuntimeError(f"Installed {expected['id']} payload differs from its VSIX: {member}")

    return {
        "path": root.resolve(strict=True),
        "manifestSha256": sha256_bytes(manifest_bytes),
        "mainPath": main_path.resolve(strict=True),
        "mainSha256": sha256_file(main_path),
    }


def extract_code_identity(args: argparse.Namespace, scratch: pathlib.Path) -> dict[str, Any]:
    launcher = pathlib.Path(args.code_launcher).resolve(strict=True)
    code_root = None

    for ancestor in (launcher.parent, *launcher.parents):
        if (ancestor / "code").is_file() and (
            ancestor / "resources" / "app" / "package.json"
        ).is_file():
            code_root = ancestor
            break

    if code_root is None:
        raise RuntimeError("Official setup-editor Code installation has an unexpected Linux layout")

    executable = (code_root / "code").resolve(strict=True)
    package_json = code_root / "resources" / "app" / "package.json"
    product_json = code_root / "resources" / "app" / "product.json"
    package = read_json(package_json)
    product = read_json(product_json)

    if package.get("version") != args.code_version or product.get("commit") != args.code_commit:
        raise RuntimeError("Installed Code version or product commit differs from setup-editor metadata")

    owner = subprocess.run(
        ["dpkg-query", "-S", str(launcher)], capture_output=True, text=True, check=True
    ).stdout.strip()

    if not owner.startswith("code:"):
        raise RuntimeError("Code launcher is not owned by the official code package")

    package_version = subprocess.run(
        ["dpkg-query", "-W", "-f=${Version}", "code"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    architecture = subprocess.run(
        ["dpkg-query", "-W", "-f=${Architecture}", "code"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    if package_version != args.code_version and not package_version.startswith(
        args.code_version + "-"
    ):
        raise RuntimeError("Installed Code package version differs from setup-editor metadata")

    if architecture != "amd64":
        raise RuntimeError("Installed Code package architecture is not amd64")

    output = subprocess.run(
        [
            str(launcher),
            "--no-sandbox",
            f"--user-data-dir={scratch}",
            "--version",
        ],
        capture_output=True,
        text=True,
        env={**os.environ, "DONT_PROMPT_WSL_INSTALL": "1"},
        check=True,
    ).stdout.splitlines()

    if output[:3] != [args.code_version, args.code_commit, "x64"]:
        raise RuntimeError("Code --version differs from official setup-editor metadata")

    return {
        "launcherPath": str(launcher),
        "launcherDpkgOwner": owner,
        "packageVersion": package_version,
        "packageArchitecture": architecture,
        "executablePath": str(executable),
        "executableSha256": sha256_file(executable),
        "packageVersion": package["version"],
        "productCommit": product["commit"],
        "officialArchiveSha256": args.code_archive_sha256,
        "versionOutput": output,
    }


def validate_host_result(
    host: dict[str, Any],
    app: pathlib.Path,
    user_data: pathlib.Path,
    host_receipt: pathlib.Path,
    engine: str = "eslint",
) -> dict[str, Any]:
    use_oxlint = engine == "oxlint"
    source, code = ("oxc", "eslint(object-shorthand)") if use_oxlint else ("eslint", "object-shorthand")
    fix_command = "oxc.applyAllFixesFile" if use_oxlint else "eslint.executeAutofix"
    if host.get("state") != f"native-{engine}-cold-passed":
        raise RuntimeError("Installed extension host did not complete its assertions")

    before_open = host.get("beforeOpen")
    if not isinstance(before_open, dict) or before_open.get("visibleEditors") != 0:
        raise RuntimeError("Installed extension host did not prove a cold visible-editor start")
    if use_oxlint and before_open.get("nativeActive") is not False:
        raise RuntimeError("Oxc was already active before the cold route open")

    documents = before_open.get("documents")
    if not isinstance(documents, list):
        raise RuntimeError("Installed extension host omitted its pre-open document list")

    forbidden = {"hesperia-tsx", "javascript", "javascriptreact", "typescript", "typescriptreact"}
    if any(
        not isinstance(item, dict)
        or item.get("scheme") == "file"
        or item.get("language") in forbidden
        for item in documents
    ):
        raise RuntimeError("An authored or native-lint-eligible source was open before the custom route")

    if host.get("openedLanguage") != "hesperia-tsx" or host.get("navigation") is not True:
        raise RuntimeError("Installed host did not open the custom route and complete navigation")

    if (host.get("fixCommand") != fix_command or not isinstance(host.get("fix"), dict)
            or host["fix"].get("observedExactEdit") is not True):
        raise RuntimeError(f"Native {engine} did not apply the exact expected edit")

    before_rows = host.get("beforeFix")
    after_rows = host.get("afterFix")
    if not isinstance(before_rows, list) or not isinstance(after_rows, list):
        raise RuntimeError("Installed host omitted native and Compiler diagnostic rows")

    def has(rows: list[dict[str, Any]], source: str, code: str) -> bool:
        return any(row.get("source") == source and row.get("code") == code for row in rows)

    if not has(before_rows, source, code):
        raise RuntimeError(f"Native {engine} shorthand diagnostic was absent")

    if not has(before_rows, "hesperia", "TS2322") or not has(after_rows, "hesperia", "TS2322"):
        raise RuntimeError("Hesperia Compiler TS2322 did not persist after native fix")

    if has(after_rows, source, code):
        raise RuntimeError(f"Native {engine} diagnostic remained after the exact fix")

    route = app / "src" / "routes" / "+page.tsx"
    if sha256_file(route) != PAGE_AFTER_SHA256:
        raise RuntimeError("Installed host did not persist the expected route bytes")

    common = {
        "state": host["state"],
        "openedLanguage": host["openedLanguage"],
        "beforeOpen": before_open,
        "beforeFix": before_rows,
        "afterFix": after_rows,
        "fix": host["fix"],
        "navigation": host["navigation"],
        "hostReceipt": {"path": str(host_receipt), "sha256": sha256_file(host_receipt)},
        "routeSha256": sha256_file(route),
    }
    if use_oxlint:
        return common

    logs = [
        path
        for path in (user_data / "logs").rglob("ESLint.log")
        if "dbaeumer.vscode-eslint" in str(path)
    ]
    if len(logs) != 1:
        raise RuntimeError(f"Expected one external ESLint log, found {len(logs)}")

    log_bytes = logs[0].read_bytes()
    loaded_paths = re.findall(
        r"(?im)^.*ESLint library loaded from:\s*(.+?)\s*$",
        log_bytes.decode("utf-8", errors="replace"),
    )
    if len(loaded_paths) != 1:
        raise RuntimeError("External ESLint log has no unique loaded library path")

    loaded = pathlib.Path(loaded_paths[0]).resolve(strict=True)
    node_modules = (app / "node_modules").resolve(strict=True)
    if os.path.commonpath([str(node_modules), str(loaded)]) != str(node_modules):
        raise RuntimeError("ESLint resolved outside the staged application's node_modules")

    eslint_root = loaded.parent.parent
    eslint_package = read_json(eslint_root / "package.json")
    if eslint_package.get("name") != "eslint" or eslint_package.get("version") != "10.16.0":
        raise RuntimeError("Default ESLint resolution selected the wrong installed package")

    return {
        **common,
        "eslintLog": {"path": str(logs[0]), "sha256": sha256_bytes(log_bytes)},
        "loadedEslint": {
            "path": str(loaded),
            "sha256": sha256_file(loaded),
            "packageRoot": str(eslint_root),
            "version": eslint_package["version"],
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--code-launcher", required=True)
    parser.add_argument("--code-version", required=True)
    parser.add_argument("--code-commit", required=True)
    parser.add_argument("--code-archive-sha256", required=True)
    parser.add_argument("--application", required=True)
    parser.add_argument("--hesperia-vsix", required=True)
    parser.add_argument("--hesperia-id", required=True)
    parser.add_argument("--hesperia-version", required=True)
    parser.add_argument("--hesperia-vsix-sha256", required=True)
    native_vsix = parser.add_mutually_exclusive_group(required=True)
    native_vsix.add_argument("--eslint-vsix")
    native_vsix.add_argument("--oxlint-vsix")
    parser.add_argument("--host", required=True)
    parser.add_argument("--fixture-root", required=True)
    parser.add_argument("--evidence-dir", required=True)
    args = parser.parse_args()
    source_root = pathlib.Path(__file__).resolve().parents[2]
    observer = import_linux_observer(source_root)
    app = pathlib.Path(args.application).resolve(strict=True)
    evidence = pathlib.Path(args.evidence_dir).resolve(strict=True)
    host = pathlib.Path(args.host).resolve(strict=True)
    fixture = pathlib.Path(args.fixture_root).resolve(strict=True)
    hesperia_vsix = pathlib.Path(args.hesperia_vsix).resolve(strict=True)
    use_oxlint = args.oxlint_vsix is not None
    engine = "oxlint" if use_oxlint else "eslint"
    linter_id = "oxc.oxc-vscode" if use_oxlint else "dbaeumer.vscode-eslint"
    linter_version = OXC_VERSION if use_oxlint else ESLINT_VERSION
    linter_hash = OXC_VSIX_SHA256 if use_oxlint else ESLINT_VSIX_SHA256
    linter_vsix = pathlib.Path(args.oxlint_vsix or args.eslint_vsix).resolve(strict=True)
    started_at = utc_now()
    temporary_root = pathlib.Path(tempfile.mkdtemp(prefix=f"hesperia-vscode-native-{engine}-"))
    code_scratch = temporary_root / "code-version-user-data"
    user_data = temporary_root / "user-data"
    extensions = temporary_root / "extensions"
    driver = temporary_root / "acceptance-driver"

    try:
        if sha256_file(host) != COLD_HOST_SHA256:
            raise RuntimeError("Use the corrected immutable r3 Linux-compatible native host")

        for name, expected in (
            ("page.before.tsx", PAGE_BEFORE_SHA256),
            ("page.after.tsx", PAGE_AFTER_SHA256),
            ("eslint.config.mjs", ESLINT_CONFIG_SHA256),
        ):
            if sha256_file(fixture / name) != expected:
                raise RuntimeError(f"Installed ESLint fixture bytes changed: {name}")

        if (evidence / f"linux-installed-native-{engine}.json").exists():
            raise RuntimeError(f"Installed Linux {engine} receipt already exists")

        for directory in (code_scratch, user_data, extensions, driver):
            directory.mkdir(parents=True, exist_ok=False)

        user_settings = user_data / "User" / "settings.json"
        user_settings.parent.mkdir(parents=True)
        write_json(
            user_settings,
            {
                "extensions.autoCheckUpdates": False,
                "extensions.autoUpdate": "off",
                "window.restoreWindows": "none",
                "workbench.startupEditor": "none",
            },
        )
        (driver / "package.json").write_text(
            json.dumps(
                {
                    "name": "hesperia-acceptance-driver",
                    "publisher": "hesperia-tests",
                    "version": "0.0.0",
                    "engines": {"vscode": "*"},
                }
            ),
            encoding="utf-8",
        )

        route_dir = app / "src" / "routes"
        route_dir.mkdir(parents=True, exist_ok=True)
        route = route_dir / "+page.tsx"
        shutil.copyfile(fixture / "page.before.tsx", route)
        config_name = ".oxlintrc.json" if use_oxlint else "eslint.config.mjs"
        if use_oxlint:
            write_json(app / config_name, {"rules": {"object-shorthand": "warn"}})
        else:
            shutil.copyfile(fixture / config_name, app / config_name)
        app_config = "{}" if use_oxlint else '{"lint":{"engine":"eslint"}}'
        (app / "hesperia.config.json").write_text(app_config, encoding="utf-8")
        (app / "tsconfig.json").write_text(
            '{"compilerOptions":{"strict":true,"skipLibCheck":true,"lib":["ESNext","DOM"],"target":"ESNext","module":"ESNext","moduleResolution":"Bundler","types":[]}}',
            encoding="utf-8",
        )
        (app / "api.ts").write_text('export const message = "ready";', encoding="utf-8")
        (app / "app.tsx").write_text(
            'import { message } from "./api";\nexport default function App(){ return <html><head><title>Shell</title></head><body><main>{message}</main></body></html>; }',
            encoding="utf-8",
        )
        (app / "src" / "App.tsx").write_text(
            'import { message } from "../api"; export function App(){\n const emoji = "🐈"; const field = <input />;\n return <div title={field.value}>{message}{field.missing()}</div>;\n}',
            encoding="utf-8",
        )
        vscode_dir = app / ".vscode"
        vscode_dir.mkdir(parents=True, exist_ok=True)
        settings = {
            "js/ts.tsserver.automaticTypeAcquisition.enabled": False,
            "editor.formatOnSave": False,
            "editor.codeActionsOnSave": {
                "source.fixAll": "never",
                f"source.fixAll.{'oxc' if use_oxlint else 'eslint'}": "never",
                "source.organizeImports": "never",
            },
        }
        oxlint_identity = installed_oxlint_identity(app) if use_oxlint else None
        if oxlint_identity is not None:
            settings.update({
                "oxc.enable.oxlint": True,
                "oxc.enable.oxfmt": False,
                "oxc.path.node": oxlint_identity["node"],
            })
        else:
            settings["eslint.validate"] = ["hesperia-tsx"]
        write_json(vscode_dir / "settings.json", settings)

        if sha256_file(route) != PAGE_BEFORE_SHA256:
            raise RuntimeError("Staged custom-language route differs from the pinned before bytes")

        code_identity = extract_code_identity(args, code_scratch)
        linter_artifact = read_vsix(linter_vsix, linter_hash, linter_id, linter_version)
        if use_oxlint:
            if (linter_artifact["manifestSha256"] != OXC_MANIFEST_SHA256
                    or linter_artifact["mainRelative"] != "out/main.js"
                    or linter_artifact["mainSha256"] != OXC_CLIENT_SHA256):
                raise RuntimeError("Marketplace Oxc manifest or client payload changed")
        elif (
            linter_artifact["manifestSha256"] != ESLINT_MANIFEST_SHA256
            or linter_artifact["members"].get("extension/client/out/extension.js")
            != ESLINT_CLIENT_SHA256
            or linter_artifact["members"].get("extension/server/out/eslintServer.js")
            != ESLINT_SERVER_SHA256
        ):
            raise RuntimeError("Marketplace ESLint manifest or selected host payload changed")
        hesperia_artifact = read_vsix(
            hesperia_vsix,
            args.hesperia_vsix_sha256,
            args.hesperia_id,
            args.hesperia_version,
        )
        install_phases = []
        installed_extensions = {}

        for phase_name, archive, artifact in (
            ("install-hesperia-vsix", hesperia_vsix, hesperia_artifact),
            (f"install-{engine}-vsix", linter_vsix, linter_artifact),
        ):
            install = [
                args.code_launcher,
                "--no-sandbox",
                f"--user-data-dir={user_data}",
                f"--extensions-dir={extensions}",
                f"--install-extension={archive}",
            ]
            phase = run_traced(
                observer,
                evidence,
                phase_name,
                install,
                {**os.environ, "DONT_PROMPT_WSL_INSTALL": "1"},
                INSTALL_TIMEOUT_SECONDS,
            )
            installed = find_installed_extension(extensions, artifact)
            installed_extensions[artifact["id"]] = installed
            phase["installedExtensionRoot"] = str(installed["path"])
            phase["installedManifestSha256"] = installed["manifestSha256"]
            install_phases.append(phase)

        host_receipt = temporary_root / f"cold-{engine}-host-receipt.json"
        host_pid_file = evidence / f"cold-{engine}-host-pid.txt"
        expectation = temporary_root / f"cold-{engine}-expectation.json"
        stop_options = {}
        if use_oxlint:
            native_stop_directory = temporary_root / "cold-oxlint-stop"
            native_stop_directory.mkdir()
            stop_options["nativeStopDirectory"] = str(native_stop_directory)
        write_json(
            expectation,
            {
                "app": str(app),
                engine: {
                    "path": str(installed_extensions[linter_id]["path"]),
                    "version": linter_version,
                    "manifestSha256": installed_extensions[linter_id]["manifestSha256"],
                },
                "hesperia": {
                    "path": str(installed_extensions[args.hesperia_id]["path"]),
                    "version": args.hesperia_version,
                    "manifestSha256": installed_extensions[args.hesperia_id]["manifestSha256"],
                },
                "beforeSha256": PAGE_BEFORE_SHA256,
                "afterSha256": PAGE_AFTER_SHA256,
                "receipt": str(host_receipt),
                "hostPidFile": str(host_pid_file),
                **stop_options,
            },
        )
        code_executable = code_identity["executablePath"]
        language_server_entry = normalized(
            app / "node_modules" / "@hesperia" / "language-server" / "dist" / "cli.js"
        )
        expected_roles = {
            "codeExecutable": code_executable,
            "codeCliScript": normalized(pathlib.Path(code_executable).parent / "resources/app/out/cli.js"),
            "acceptanceDriver": normalized(driver),
            "host": normalized(host),
            "userData": normalized(user_data),
            "extensions": normalized(extensions),
            "hostPidFile": str(host_pid_file),
            "languageServerEntry": language_server_entry,
        }
        if oxlint_identity is not None:
            expected_roles.update({
                "nativeRole": "oxlint-language-server",
                "oxlintBin": oxlint_identity["bin"],
                "oxlintNodeExecutable": oxlint_identity["node"],
                "oxlintBinding": oxlint_identity["binding"],
                "oxlintBindingSha256": oxlint_identity["bindingSha256"],
                **stop_options,
            })
        else:
            expected_roles["eslintServerEntry"] = normalized(
                installed_extensions[linter_id]["path"] / "server" / "out" / "eslintServer.js"
            )
        editor_command = [
            "xvfb-run",
            "--auto-servernum",
            "--server-args=-screen 0 1280x800x24",
            args.code_launcher,
            "--no-sandbox",
            f"--extensionDevelopmentPath={driver}",
            f"--extensionTestsPath={host}",
            f"--user-data-dir={user_data}",
            f"--extensions-dir={extensions}",
            "--disable-workspace-trust",
            "--disable-gpu",
            "--skip-welcome",
            "--skip-release-notes",
            "--new-window",
            # Keep the launcher alive so xvfb-run holds the display for the test.
            "--wait",
            str(app),
        ]
        editor_phase = run_traced(
            observer,
            evidence,
            f"installed-{engine}-editor-host",
            editor_command,
            {
                **os.environ,
                "DONT_PROMPT_WSL_INSTALL": "1",
                f"HESPERIA_COLD_{engine.upper()}_EXPECTATION": str(expectation),
            },
            EDITOR_TIMEOUT_SECONDS,
            expected_roles=expected_roles,
            code_executable=code_executable,
        )

        if not host_receipt.is_file():
            raise RuntimeError(f"Code exited without the native {engine} host receipt")

        host_result = read_json(host_receipt)
        host_evidence = validate_host_result(host_result, app, user_data, host_receipt, engine)
        installed_logs = evidence / "user-data-logs"
        shutil.copytree(user_data / "logs", installed_logs)
        if use_oxlint:
            stop = editor_phase["nativeOxlintStop"]
            if host_result.get("nativeStop") != {
                "command": "oxc.toggleEnable",
                "generation": stop["generation"],
                "issuedRequestSha256": stop["issuance"]["issuedRequestSha256"],
                "invocationSha256": stop["invocation"]["sha256"],
            }:
                raise RuntimeError("The installed host did not complete the native Oxlint stop handshake")
            host_evidence["loadedOxlint"] = oxlint_identity
            host_evidence["nativeStop"] = host_result["nativeStop"]
        else:
            source_log = pathlib.Path(host_evidence["eslintLog"]["path"])
            relative_log = source_log.relative_to(user_data / "logs")
            host_evidence["eslintLog"]["path"] = str(installed_logs / relative_log)
        retained_host = evidence / f"cold-{engine}-host-receipt.json"
        shutil.copyfile(host_receipt, retained_host)
        host_evidence["hostReceipt"]["path"] = str(retained_host)
        retained_expectation = evidence / f"cold-{engine}-expectation.json"
        shutil.copyfile(expectation, retained_expectation)
        retained_route = evidence / "page.after.tsx"
        shutil.copyfile(route, retained_route)
        retained_settings = evidence / "settings.json"
        shutil.copyfile(app / ".vscode" / "settings.json", retained_settings)
        retained_lint_config = evidence / config_name
        shutil.copyfile(app / config_name, retained_lint_config)
        application_inputs = {
            "app": str(app),
            "routePath": "src/routes/+page.tsx",
            "routeBeforeSha256": PAGE_BEFORE_SHA256,
            "routeAfterSha256": sha256_file(retained_route),
            "workspaceSettingsSha256": sha256_file(retained_settings),
            f"{engine}ConfigSha256": sha256_file(retained_lint_config),
            "hostReceiptSha256": sha256_file(retained_host),
            "expectationSha256": sha256_file(retained_expectation),
        }
        write_json(evidence / "application-inputs.json", application_inputs)
        dependencies = evidence / f"native-{engine}-consumer-dependencies.json"

        if not dependencies.is_file():
            raise RuntimeError("Installed app dependency receipt is missing")

        result = {
            "format": f"hesperia-linux-installed-native-{engine}",
            "version": 1,
            "state": f"installed-linux-native-{engine}-passed",
            "runId": str(uuid.uuid4()),
            "startedAt": started_at,
            "finishedAt": utc_now(),
            "checkout": {
                "version": args.code_version,
                "commit": args.code_commit,
                "archiveSha256": args.code_archive_sha256,
            },
            "code": code_identity,
            "application": {
                "path": str(app),
                "packageJsonSha256": sha256_file(app / "package.json"),
                "bunLockSha256": sha256_file(app / "bun.lock"),
            },
            "hesperiaVsix": {
                **{key: value for key, value in hesperia_artifact.items() if key != "manifest"},
                "path": str(hesperia_vsix),
                "installedRoot": str(installed_extensions[args.hesperia_id]["path"]),
                "installedManifestSha256": installed_extensions[args.hesperia_id]["manifestSha256"],
            },
            f"external{engine.capitalize()}": {
                **{key: value for key, value in linter_artifact.items() if key != "manifest"},
                "path": str(linter_vsix),
                "installedRoot": str(installed_extensions[linter_id]["path"]),
                "installedManifestSha256": installed_extensions[linter_id]["manifestSha256"],
            },
            "host": host_evidence,
            "applicationInputs": application_inputs,
            "processPhases": install_phases + [editor_phase],
            "dependencyReceiptSha256": sha256_file(dependencies),
            "retainedHostReceiptSha256": sha256_file(retained_host),
            "retainedLogDirectory": str(installed_logs),
        }
        write_json(evidence / f"linux-installed-native-{engine}.json", result)
        shutil.rmtree(temporary_root)

        return 0
    except BaseException as error:
        failure = {
            "format": f"hesperia-linux-installed-native-{engine}-failure",
            "version": 1,
            "observedAt": utc_now(),
            "error": f"{type(error).__name__}: {error}",
            "temporaryRootRetained": str(temporary_root),
        }
        try:
            write_json(evidence / f"linux-installed-native-{engine}-failure.json", failure)
        except BaseException:
            pass
        print(f"Linux installed native {engine} failed: {failure['error']}", file=sys.stderr)
        print(f"Linux editor fixture retained at {temporary_root}", file=sys.stderr)
        raise


if __name__ == "__main__":
    try:
        result = main()
    except BaseException as error:
        print(f"Linux installed native ESLint failed: {error}", file=sys.stderr)
        raise SystemExit(1)
    else:
        raise SystemExit(result)
