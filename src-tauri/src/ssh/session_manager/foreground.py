"""Run only on an approved Linux SSH exec channel, never in the user's shell."""
import fcntl
import os
import signal
import struct
import sys
import termios
import time


def require(ok):
    if not ok:
        sys.exit(1)


def pixels(fd):
    size = fcntl.ioctl(fd, termios.TIOCGWINSZ, bytes(8))
    return struct.unpack("HHHH", size)[2:]


def identify(first, second):
    # Never infer ownership from a username, command line or newest login.
    found = []
    for name in os.listdir("/dev/pts"):
        if not name.isdigit():
            continue
        path = "/dev/pts/" + name
        try:
            if os.stat(path).st_uid != os.geteuid():
                continue
            fd = os.open(path, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
        except OSError:
            continue
        if pixels(fd) == first:
            found.append(fd)
        else:
            os.close(fd)
    require(len(found) == 1)
    fd = found[0]
    print("ready", flush=True)
    for _ in range(100):
        if pixels(fd) == second:
            return fd
        time.sleep(.01)
    sys.exit(1)


def stat(pid):
    try:
        with open("/proc/%d/stat" % pid, "rb") as file:
            fields = file.read().rsplit(b") ", 1)[1].split()
        if fields[0] != b"Z":
            # pgrp, session, tty_nr, tpgid, starttime
            return tuple(int(fields[i]) for i in (2, 3, 4, 5, 19))
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        pass
    return None


def jobs(device):
    for name in os.listdir("/proc"):
        if name.isdigit():
            pid = int(name)
            row = stat(pid)
            if row and row[2] == device:
                yield pid, row


def cleanup(fd, marker):
    device = os.fstat(fd).st_rdev
    leaders = [(pid, row) for pid, row in jobs(device) if pid == row[1]]
    require(len(leaders) == 1)
    sid, leader = leaders[0]
    group = leader[3]
    require(leader[0] == sid and group > 1)

    def current():
        row = stat(sid)
        require(row and row[:3] == leader[:3] and row[4] == leader[4])
        require(pixels(fd) == marker)
        return row[3]

    if group != sid:
        terminate_group(device, sid, group, current)

    # Wait for the shell to reclaim its terminal before closing. A login
    # shell receiving HUP can forward it to *all* jobs, including sleep &.
    for _ in range(30):
        if current() == sid:
            break
        time.sleep(.02)
    require(current() == sid)
    remaining = [row for pid, row in jobs(device) if row[1] == sid and pid != sid]
    # Without job control, foreground and background children can share
    # the shell group. Never claim success or signal that ambiguous group.
    require(all(row[0] != sid for row in remaining))
    shell = os.pidfd_open(sid)
    try:
        require(current() == sid)
        if not remaining:
            signal.pidfd_send_signal(shell, signal.SIGHUP)
            for _ in range(20):
                if not stat(sid):
                    return
                time.sleep(.02)
        require(current() == sid)
        signal.pidfd_send_signal(shell, signal.SIGKILL)
    finally:
        os.close(shell)


def terminate_group(device, sid, group, current):
    for sig, delay in [(signal.SIGINT, .25), (signal.SIGTERM, .25), (signal.SIGKILL, .15)]:
        members = [(pid, row) for pid, row in jobs(device)
                   if row[:2] == (group, sid)]
        if not members:
            return
        require(current() == group)
        for pid, row in members:
            try:
                target = os.pidfd_open(pid)
                try:
                    if stat(pid) == row and current() == group:
                        signal.pidfd_send_signal(target, sig)
                finally:
                    os.close(target)
            except ProcessLookupError:
                pass
        time.sleep(delay)
    require(not any(row[:2] == (group, sid) for _, row in jobs(device)))


if __name__ == "__main__":
    signal.alarm(4)
    args = tuple(map(int, sys.argv[1:]))
    require(sys.platform == "linux" and len(args) == 4 and args[:2] != args[2:])
    cleanup(identify(args[:2], args[2:]), args[2:])
