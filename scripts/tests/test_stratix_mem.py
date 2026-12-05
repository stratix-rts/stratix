import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-mem.py"
SPEC = importlib.util.spec_from_file_location("stratix_mem", SCRIPT)
mem = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mem)


def process(pid, role="服务端 service", ticks=100):
    return {
        "pid": pid,
        "role": role,
        "exe": "node",
        "args": f"node sample-{pid}",
        "cwd": "/isolated/worktree",
        "rssKb": 1024,
        "pssKb": 512,
        "cpuTicks": ticks,
        "cpuSeconds": ticks / 100,
    }


class StratixMemTest(unittest.TestCase):
    def test_classifies_all_required_roles(self):
        cases = [
            (("electron", "electron .", "/work/stratix"), "客户端 Electron"),
            (("node", "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts", "/work/stratix"), "服务端 service"),
            (("node", "node dist/stratix-gateway/index.js", "/work/stratix"), "服务端 service"),
            (("node", "node node_modules/vite/bin/vite.js --port 18000", "/work/stratix"), "前端 Vite"),
            (("esbuild", "esbuild --service=0.28.0 --ping", "/work/stratix"), "构建器 esbuild"),
            (("kimi", "kimi --work /work/stratix", "/work/stratix"), "Agent CLI"),
            (("node", "kimi-code", "/work/stratix"), "Agent CLI"),
            (("claude", "claude", "/work/stratix"), "Agent CLI"),
            (("opencode", "opencode", "/work/stratix"), "Agent CLI"),
        ]
        for arguments, expected in cases:
            with self.subTest(role=expected, arguments=arguments):
                self.assertEqual(mem.classify(*arguments), expected)

    def test_collects_only_explicitly_selected_pids(self):
        selected = [101, 202]
        seen = []

        def snapshot(pid, *args):
            seen.append(pid)
            return process(pid)

        with mock.patch.object(mem, "snapshot_process", side_effect=snapshot):
            report = mem.collect_samples(
                selected,
                1,
                "/isolated/worktree",
                [],
                sleep=lambda _: None,
                monotonic=iter([10.0, 11.0]).__next__,
                page_size=4096,
                ticks_per_second=100,
            )
        self.assertEqual([item["pid"] for item in report["processes"]], selected)
        self.assertEqual(seen, selected + selected)
        self.assertNotIn(303, seen)
        self.assertEqual(report["totals"]["processCount"], 2)

    def test_cpu_percent_uses_tick_delta_and_wall_window(self):
        self.assertEqual(mem.cpu_percent(100, 200, 2.5, 100), 40.0)
        self.assertEqual(mem.cpu_percent(500, 500, 5, 100), 0.0)
        with self.assertRaises(ValueError):
            mem.cpu_percent(0, 1, 0, 100)

    def test_parse_stat_reads_cpu_and_rss(self):
        fields = ["S"] + ["0"] * 21
        fields[11] = "100"
        fields[12] = "50"
        fields[21] = "7"
        parsed = mem.parse_stat("123 (node) " + " ".join(fields), 4096, 100)
        self.assertEqual(parsed["cpuTicks"], 150)
        self.assertEqual(parsed["cpuSeconds"], 1.5)
        self.assertEqual(parsed["rssKb"], 28)

    def test_process_exit_is_explicit_and_never_filled_with_zero(self):
        with mock.patch.object(mem, "snapshot_process", side_effect=[process(41), None]):
            report = mem.collect_samples(
                [41],
                1,
                "/isolated/worktree",
                [],
                sleep=lambda _: None,
                monotonic=iter([0.0, 1.0]).__next__,
                page_size=4096,
                ticks_per_second=100,
            )
        exited = report["processes"][0]
        self.assertEqual(exited["status"], "exited")
        self.assertEqual(exited["exitPhase"], "during-sample")
        self.assertIsNone(exited["rssKb"])
        self.assertIsNone(exited["pssKb"])
        self.assertIsNone(exited["cpuPercent"])
        self.assertEqual(report["totals"]["processCount"], 0)
        self.assertEqual(report["totals"]["exitedProcessCount"], 1)
        self.assertIn("没有存活的匹配进程", mem.render_table(report))

    def test_process_missing_at_start_is_reported(self):
        with mock.patch.object(mem, "snapshot_process", return_value=None):
            report = mem.collect_samples(
                [999],
                1,
                "/isolated/worktree",
                [],
                sleep=lambda _: None,
                monotonic=iter([0.0, 1.0]).__next__,
            )
        self.assertEqual(report["processes"][0]["exitPhase"], "before-sample")
        self.assertIsNone(report["processes"][0]["role"])

    def test_sqlite_is_embedded_and_file_sizes_are_summed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "nested").mkdir()
            (root / "world.sqlite").write_bytes(b"abc")
            (root / "nested" / "world.sqlite-wal").write_bytes(b"12345")
            (root / "ignored.txt").write_bytes(b"not sqlite")
            inventory = mem.sqlite_inventory([root])
        self.assertEqual(inventory["totalBytes"], 8)
        self.assertEqual(len(inventory["files"]), 2)
        self.assertIn("embedded", inventory["note"])
        self.assertIn("already included", inventory["note"])

    def test_role_and_grand_totals_only_include_live_processes(self):
        processes = [
            {"status": "alive", "role": "前端 Vite", "rssKb": 100, "pssKb": 80, "cpuPercent": 1.5},
            {"status": "alive", "role": "前端 Vite", "rssKb": 50, "pssKb": None, "cpuPercent": 0.5},
            {"status": "exited", "role": "构建器 esbuild", "rssKb": None, "pssKb": None, "cpuPercent": None},
        ]
        self.assertEqual(mem.role_totals(processes)["前端 Vite"], {
            "processCount": 2,
            "rssKb": 150,
            "pssKb": 80,
            "cpuPercent": 2.0,
        })
        self.assertNotIn("构建器 esbuild", mem.role_totals(processes))
        self.assertEqual(mem.totals(processes)["exitedProcessCount"], 1)

    def test_main_writes_machine_readable_json(self):
        report = {
            "timestamp": "2026-12-05T00:00:00+00:00",
            "root": "/isolated/worktree",
            "sampleSeconds": 1.0,
            "requestedSampleSeconds": 1.0,
            "clockTicksPerSecond": 100,
            "processes": [],
            "byRole": {},
            "totals": {"processCount": 0, "exitedProcessCount": 1, "rssKb": 0, "pssKb": 0, "cpuPercent": 0},
            "sqlite": {"note": mem.SQLITE_NOTE, "files": [], "totalBytes": 0},
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "sample.json"
            with mock.patch.object(mem, "collect_samples", return_value=report):
                code = mem.main([
                    "--root", "/isolated/worktree", "--pid", "999", "--interval", "1",
                    "--sqlite-dir", directory, "--json", str(output),
                ])
            loaded = json.loads(output.read_text())
        self.assertEqual(code, 2)
        self.assertEqual(loaded["root"], "/isolated/worktree")
        self.assertEqual(loaded["sampleSeconds"], 1.0)
        self.assertEqual(loaded["sqlite"]["totalBytes"], 0)


if __name__ == "__main__":
    unittest.main()
