#!/usr/bin/env python3
"""Run Prep Vibe in the shared local Tart guest."""

import argparse
import contextlib
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
STATE = Path.home() / "Library/Application Support/Prep Vibe Native VM"
VM = "prep-vibe-native"
IMAGE = "ghcr.io/cirruslabs/macos-tahoe-base@sha256:f747a1980f560701c3f91ea5559371df4d12d2ff78a4b0bf34ba2d48135bb51a"
GUEST_SHARE = "/Volumes/My Shared Files"
GUEST_ARTIFACTS = f"{GUEST_SHARE}/artifacts"
GUEST_RUNNER = f"{GUEST_SHARE}/source/native-vm-guest.sh"
ACTIVE = STATE / "active.json"


def tart(*args):
    executable = shutil.which("tart") or "/opt/homebrew/bin/tart"
    if not os.access(executable, os.X_OK):
        raise RuntimeError("Install Tart with brew install openai/tools/tart, then run pnpm native:vm setup.")
    return [executable, *args]


def guest(*args):
    return tart("exec", VM, *args)


def vm_info():
    rows = json.loads(subprocess.check_output(tart("list", "--source", "local", "--format", "json")))
    return next((row for row in rows if row["Name"] == VM), None)


@contextlib.contextmanager
def shared_lock():
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"Waiting for the shared {VM} VM.", flush=True)
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def snapshot(directory):
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT
    )
    with tarfile.open(directory / "source.tar", "w") as archive:
        for name in dict.fromkeys(os.fsdecode(path) for path in files.split(b"\0") if path):
            path = ROOT / name
            if path.is_file() or path.is_symlink():
                archive.add(path, arcname=name, recursive=False)
    shutil.copyfile(ROOT / "tools/native-vm-guest.sh", directory / "native-vm-guest.sh")


def wait_for_desktop(process):
    check = """
        test "$(/usr/bin/stat -f %Su /dev/console)" = "$(/usr/bin/id -un)" &&
        test -f "$1" && test -w "$2"
    """
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline and process.poll() is None:
        try:
            ready = subprocess.run(
                guest("/bin/sh", "-c", check, "sh", GUEST_RUNNER, GUEST_ARTIFACTS),
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
            )
            if ready.returncode == 0:
                return
        except subprocess.TimeoutExpired:
            pass
        time.sleep(2)
    raise RuntimeError("The VM did not reach its logged-in desktop. See tart.log in the artifact directory.")


def stop_vm(process):
    if process.poll() is not None:
        return
    try:
        subprocess.run(
            guest("/usr/bin/sudo", "-n", "/sbin/shutdown", "-h", "now"),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8,
        )
        process.wait(timeout=12)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        subprocess.run(tart("stop", VM, "--timeout", "5"), check=False)
        process.wait(timeout=10)


@contextlib.contextmanager
def running_vm(source, artifacts):
    vm = vm_info()
    if vm is None:
        raise RuntimeError("Run pnpm native:vm setup to provision the shared Tahoe VM.")
    if vm["State"] != "stopped":
        raise RuntimeError(f"{VM} is {vm['State']}. Stop its current session before starting a new job.")
    ACTIVE.unlink(missing_ok=True)
    with (artifacts / "tart.log").open("w") as log:
        process = subprocess.Popen(
            tart(
                "run", "--no-graphics", "--no-audio", "--no-clipboard",
                f"--dir=source:{source}:ro", f"--dir=artifacts:{artifacts}", VM,
            ),
            stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )
        try:
            wait_for_desktop(process)
            yield
        finally:
            ACTIVE.unlink(missing_ok=True)
            stop_vm(process)


def run_guest(mode, command, artifacts):
    with (artifacts / "run.log").open("wb") as log:
        with subprocess.Popen(
            guest("/usr/bin/caffeinate", "-di", "/bin/sh", GUEST_RUNNER, mode, *command),
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        ) as process:
            for line in process.stdout:
                log.write(line)
                log.flush()
                sys.stdout.buffer.write(line)
                sys.stdout.buffer.flush()
            return process.wait()


def run_job(mode, command):
    prefix = datetime.now().strftime("%Y%m%d-%H%M%S-")
    destination = ROOT / ".native-vm"
    destination.mkdir(exist_ok=True)
    artifacts = Path(tempfile.mkdtemp(prefix=prefix, dir=destination))
    (artifacts / ".lease").write_text(artifacts.name)
    print(f"Guest artifacts at {artifacts}", flush=True)
    with tempfile.TemporaryDirectory(prefix="source-", dir=STATE) as source:
        source = Path(source)
        snapshot(source)
        with running_vm(source, artifacts):
            if mode in {"setup", "app", "run"}:
                pending = ACTIVE.with_suffix(".tmp")
                pending.write_text(json.dumps({"worktree": str(ROOT), "artifacts": str(artifacts)}))
                pending.replace(ACTIVE)
            return run_guest(mode, command, artifacts)


def provision():
    if vm_info() is None:
        print(f"Downloading the shared Tahoe image for {VM}.", flush=True)
        subprocess.run(tart("clone", "--concurrency", "16", IMAGE, VM),
                       check=True, env={**os.environ, "TART_NO_AUTO_PRUNE": "1"})
        subprocess.run(
            tart("set", VM, "--cpu", "6", "--memory", "12288", "--disk-size", "80",
                 "--display", "1440x960pt", "--no-display-refit"),
            check=True,
        )


def start_job(args):
    with shared_lock():
        if args.mode == "setup":
            provision()
        return run_job(args.mode, args.command)


def active_artifacts():
    try:
        active = json.loads(ACTIVE.read_text())
    except FileNotFoundError:
        raise RuntimeError("Start a VM setup, app, or run session from this worktree first.") from None
    artifacts = Path(active["artifacts"])
    if Path(active["worktree"]) != ROOT:
        raise RuntimeError("The shared VM is in use by another worktree.")
    if not (artifacts / ".ready").is_file():
        raise RuntimeError("The guest is still preparing this worktree.")
    return artifacts


def session_command(artifacts, *command):
    ensure_lease = """
        if [ "$(cat "$1")" != "$2" ]; then
            echo "This guest session has ended." >&2
            exit 1
        fi
        shift 2
        exec "$@"
    """
    return guest(
        "/bin/sh", "-c", ensure_lease, "sh", f"{GUEST_ARTIFACTS}/.lease", artifacts.name, *command
    )


def execute_in_session(args):
    command = session_command(active_artifacts(), "/bin/sh", GUEST_RUNNER, "exec", *args.command)
    return subprocess.call(command)


def capture(args):
    artifacts = active_artifacts()
    timestamp = datetime.now().strftime("%H%M%S-%f")
    suffix = "mov" if args.seconds else "png"
    filename = f"{args.mode}-{timestamp}.{suffix}"
    command = session_command(
        artifacts, "/bin/sh", GUEST_RUNNER, "exec", "node", "tools/native-vm-capture.mjs",
        args.mode, f"{GUEST_ARTIFACTS}/{filename}", str(args.seconds),
    )
    subprocess.run(command, check=True, timeout=args.seconds + 20)
    path = artifacts / filename
    if not path.is_file() or not path.stat().st_size:
        raise RuntimeError("The guest did not produce a screen capture.")
    print(path)
    return 0


def show_status(_args):
    print(json.dumps(vm_info(), indent=2))
    return 0


def parse_command(arguments):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.set_defaults(command=[])
    commands = parser.add_subparsers(dest="mode", required=True)
    for mode in ("setup", "check", "app"):
        commands.add_parser(mode).set_defaults(handler=start_job)
    for mode, handler in (("test", start_job), ("run", start_job), ("exec", execute_in_session)):
        command = commands.add_parser(mode)
        command.set_defaults(handler=handler)
        command.add_argument("command", nargs=argparse.REMAINDER)
    commands.add_parser("status").set_defaults(handler=show_status)
    commands.add_parser("screenshot").set_defaults(handler=capture, seconds=0)
    recording = commands.add_parser("record")
    recording.set_defaults(handler=capture)
    recording.add_argument("seconds", type=positive_duration)

    args = parser.parse_args(arguments)
    if args.command[:1] == ["--"]:
        args.command = args.command[1:]
    if args.mode in {"run", "exec"} and not args.command:
        parser.error(f"{args.mode} needs a guest command.")
    return args


def positive_duration(value):
    seconds = int(value)
    if seconds <= 0:
        raise argparse.ArgumentTypeError("Recording duration must be positive.")
    return seconds


def main():
    arguments = sys.argv[1:]
    if arguments[:1] == ["test"] and arguments[1:2] != ["--"]:
        arguments = ["test", "--", *arguments[1:]]
    args = parse_command(arguments)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise RuntimeError("The shared Tart VM runs on an Apple Silicon Mac.")
    return args.handler(args)


def interrupt(_signum, _frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(f"Native VM: {error}", file=sys.stderr)
        sys.exit(1)
