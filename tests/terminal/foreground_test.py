"""Exercise the embedded SSH helper without opening or signaling real processes."""
import importlib.util
from pathlib import Path
import signal
import unittest
from unittest.mock import Mock

source = Path(__file__).resolve().parents[2] / "src-tauri/src/ssh/session_manager/foreground.py"
spec = importlib.util.spec_from_file_location("foreground", source)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class ForegroundTest(unittest.TestCase):
    def setUp(self):
        helper.os = Mock()
        helper.signal = Mock(wraps=signal)
        helper.signal.SIGINT = signal.SIGINT
        helper.signal.SIGTERM = signal.SIGTERM
        helper.signal.SIGKILL = signal.SIGKILL
        helper.signal.pidfd_send_signal = Mock()
        helper.time = Mock()
        helper.os.pidfd_open.side_effect = lambda pid: pid + 100
        self.rows = {
            10: (10, 10, 5, 20, 11),  # login shell
            20: (20, 10, 5, 20, 12),
            21: (20, 10, 5, 20, 13),  # same pipeline
            30: (30, 10, 5, 20, 14),  # background job
            40: (40, 40, 6, 40, 15),  # another tab
        }
        helper.jobs = lambda dev: [(pid, row) for pid, row in self.rows.items() if row[2] == dev]
        helper.stat = self.rows.get
        self.sent = []
        helper.signal.pidfd_send_signal.side_effect = self.send

    def send(self, fd, sig):
        self.sent.append((fd - 100, sig))
        if sig == signal.SIGKILL:
            del self.rows[fd - 100]

    def test_shell_does_not_relay_hangup_to_background_job(self):
        helper.os.fstat.return_value.st_rdev = 5
        helper.pixels = lambda fd: (1, 2)
        self.rows[10] = (10, 10, 5, 10, 11)
        helper.cleanup(9, (1, 2))
        self.assertEqual(self.sent, [(10, signal.SIGKILL)])

    def test_ambiguous_shell_group_is_preserved(self):
        helper.os.fstat.return_value.st_rdev = 5
        helper.pixels = lambda fd: (1, 2)
        self.rows[10] = (10, 10, 5, 10, 11)
        self.rows[11] = (10, 10, 5, 10, 12)
        with self.assertRaises(SystemExit):
            helper.cleanup(9, (1, 2))
        self.assertEqual(self.sent, [])

    def test_pipeline_only(self):
        helper.terminate_group(5, 10, 20, lambda: 20)
        self.assertEqual(self.sent, [(pid, sig) for sig in
                         (signal.SIGINT, signal.SIGTERM, signal.SIGKILL) for pid in (20, 21)])
        self.assertEqual(set(self.rows), {10, 30, 40})

    def test_no_escalation_after_backgrounding(self):
        current = Mock(side_effect=[20, 20, 20, 10])
        with self.assertRaises(SystemExit):
            helper.terminate_group(5, 10, 20, current)
        self.assertEqual(self.sent, [(20, signal.SIGINT), (21, signal.SIGINT)])

    def test_reused_pid(self):
        helper.stat = lambda pid: (*self.rows[pid][:4], 99)
        with self.assertRaises(SystemExit):
            helper.terminate_group(5, 10, 20, lambda: 20)
        self.assertEqual(self.sent, [])


if __name__ == "__main__":
    unittest.main()
