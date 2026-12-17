"""守卫：python 自测红报告的失败明细必须带取证输出，不许出现静默空块。

事故背景（task_1797507663162_37 · 改道试墨）：
    任务 task_1797502190252_3 的 G2 报告
    （execution/data/artifacts/release-acceptance/python-selftests-20261217-102527Z.md）
    两个红形态的失败明细 ``` 块全空，看着像「红跑没抓到输出」；
    但同一份 JSON 里 outputTail 明明存着完整的 unittest traceback。
    真相：断点在**渲染层** —— renderMarkdown 读的是 payload 里并不存在的 run.output
    字段（payload 的 runs[] 只有 outputTail），于是 tail(undefined) 恒等于空串。
    捕获层（spawn/stdio/close）自始至终是好的。

本守卫钉死三件事（每件都真跑一次 checker，不靠源码断言）：
    ① 红套件 ⇒ 报告失败明细里查得到 traceback（AssertionError / FAILED / 注入的失败文案）；
    ② 报告里不存在空的 ``` 块 —— 要么有证据，要么显式标「无输出捕获」；
    ③ 真没输出时（stub 解释器静默非零退出）显式标「无输出捕获」，但仍然判红、仍然非零退出。

写范围：只读 scripts/check-python-selftests.mjs，只写临时目录（tempfile 自动回收），
不碰仓库其它路径。
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[2]
RUNNER = REPO_ROOT / "scripts" / "check-python-selftests.mjs"
NODE_BIN = os.environ.get("SAC_NODE_BIN") or "node"

RED_SUITE = """import unittest


class InjectedRed(unittest.TestCase):
    def test_injected_red(self):
        self.assertEqual(1, 2, "取证哨兵：故意注入的红例")


if __name__ == "__main__":
    unittest.main()
"""


def _code_blocks(markdown):
    """抽出 markdown 里成对的代码块内容（围栏长度不小于开启围栏才算闭合）。"""
    blocks = []
    current = None
    fence = None
    for line in markdown.splitlines():
        stripped = line.strip()
        if fence is None:
            if stripped.startswith("`"):
                fence = stripped
                current = []
            continue
        if stripped and set(stripped) == {"`"} and len(stripped) >= len(fence):
            blocks.append("\n".join(current))
            current = None
            fence = None
            continue
        current.append(line)
    return blocks


class PythonSelftestReportEvidenceTest(unittest.TestCase):
    """红报告取证链守卫。"""

    def _make_red_tree(self, root):
        tests = root / "scripts" / "tests"
        tests.mkdir(parents=True, exist_ok=True)
        (tests / "test_injected_red_drill.py").write_text(RED_SUITE, encoding="utf-8")
        return root

    def _run_checker(self, repo, out_dir, python_bin):
        out_path = Path(out_dir) / "report.md"
        json_path = Path(out_dir) / "report.json"
        cmd = [
            NODE_BIN,
            str(RUNNER),
            "--repo",
            str(repo),
            "--out",
            str(out_path),
            "--json",
            str(json_path),
            "--python",
            str(python_bin),
        ]
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=120,
            cwd=str(REPO_ROOT),
        )
        return result, out_path, json_path

    def test_red_failure_detail_carries_traceback(self):
        with tempfile.TemporaryDirectory(prefix="py-selftest-red-") as tmp:
            tmpdir = Path(tmp)
            repo = self._make_red_tree(tmpdir / "tree")
            out_dir = tmpdir / "out"
            out_dir.mkdir()
            result, out_path, json_path = self._run_checker(repo, out_dir, sys.executable)

            self.assertNotEqual(result.returncode, 0, msg=result.stdout + result.stderr)
            report = out_path.read_text(encoding="utf-8")
            self.assertIn("判定：**红**", report)
            # ① 取证必须真在报告里：unittest traceback 的关键三样
            self.assertIn("AssertionError", report)
            self.assertIn("FAILED", report)
            self.assertIn("取证哨兵：故意注入的红例", report)
            # ② 不许有静默空块
            for block in _code_blocks(report):
                self.assertTrue(block.strip(), msg="报告里出现了空的代码块")
            self.assertNotIn("无输出捕获", report)

            payload = json.loads(json_path.read_text(encoding="utf-8"))
            red_runs = [run for run in payload["runs"] if run["status"] == "red"]
            self.assertTrue(red_runs, msg="构造的红套件没被判红")
            for run in red_runs:
                self.assertFalse(run["noOutputCaptured"])
                self.assertTrue(run["outputTail"].strip())
                self.assertTrue(run["stderrTail"].strip())

    def test_silent_red_run_is_marked_no_output_captured(self):
        with tempfile.TemporaryDirectory(prefix="py-selftest-silent-") as tmp:
            tmpdir = Path(tmp)
            repo = self._make_red_tree(tmpdir / "tree")
            stub = tmpdir / "silent-python3"
            stub.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
            stub.chmod(0o755)
            out_dir = tmpdir / "out"
            out_dir.mkdir()
            result, out_path, json_path = self._run_checker(repo, out_dir, stub)

            # ③ 没输出也要挡发版
            self.assertNotEqual(result.returncode, 0, msg=result.stdout + result.stderr)
            report = out_path.read_text(encoding="utf-8")
            self.assertIn("判定：**红**", report)
            self.assertIn("无输出捕获", report)
            for block in _code_blocks(report):
                self.assertTrue(block.strip(), msg="报告里出现了空的代码块")

            payload = json.loads(json_path.read_text(encoding="utf-8"))
            red_runs = [run for run in payload["runs"] if run["status"] == "red"]
            self.assertTrue(red_runs)
            for run in red_runs:
                self.assertTrue(run["noOutputCaptured"])


if __name__ == "__main__":
    unittest.main()
