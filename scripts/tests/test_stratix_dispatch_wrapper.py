"""task_245：`scripts/stratix-dispatch-wrapper.py` 薄包装的测试。

原则（与合同一致）：
  - 只用临时目录里的**最小 Python 真源替身**，不访问网络、不读写凭据、不派真实任务。
  - 验证：参数原样透传、stdout/stderr 保留、退出码保留、真源缺失时可见失败且非零退出。
"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch-wrapper.py"
REAL_SOURCE = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch_wrapper", SCRIPT)
wrapper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(wrapper)


def write_source(directory: Path, body: str) -> Path:
    path = directory / "fake_dispatch.py"
    path.write_text(body, encoding="utf-8")
    return path


class WrapperTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def run_wrapper(self, source, args, env_overrides=None):
        env = dict(os.environ)
        env["STRATIX_DISPATCH_SOURCE"] = str(source)
        if env_overrides is not None:
            for key, value in env_overrides.items():
                if value is None:
                    env.pop(key, None)
                else:
                    env[key] = value
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            capture_output=True, text=True, env=env, timeout=60, cwd=str(self.tmp_path),
        )

    # ---- 参数透传 -------------------------------------------------------

    def test_arguments_are_passed_through_verbatim(self):
        source = write_source(self.tmp_path, (
            "import json, sys\n"
            "print(json.dumps(sys.argv, ensure_ascii=False))\n"
        ))
        args = ["result", "--task-id", "task_245", "--wait", "--wait-timeout", "30",
                "--idle-timeout-ms", "0"]
        result = self.run_wrapper(source, args)
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = json.loads(result.stdout)
        self.assertEqual(argv[1:], args)
        # argv[0] 指向真源（argparse 的 prog 与直接调用真源一致）。
        self.assertEqual(argv[0], str(source))

    def test_argv0_becomes_source_path_and_args_stay_ordered(self):
        source = write_source(self.tmp_path, (
            "import json, sys\n"
            "print(json.dumps(sys.argv[1:], ensure_ascii=False))\n"
        ))
        result = self.run_wrapper(source, ["--help"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), ["--help"])

    # ---- stdout / stderr / 退出码 ----------------------------------------

    def test_stdout_and_stderr_are_preserved_without_extra_noise(self):
        source = write_source(self.tmp_path, (
            "import sys\n"
            "print('OUT-MARKER')\n"
            "print('ERR-MARKER', file=sys.stderr)\n"
            "sys.exit(0)\n"
        ))
        result = self.run_wrapper(source, [])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "OUT-MARKER\n")
        self.assertEqual(result.stderr, "ERR-MARKER\n")

    def test_exit_code_is_preserved(self):
        for code in (0, 1, 2, 3):
            with self.subTest(code=code):
                source = write_source(self.tmp_path, (
                    "import sys\n"
                    f"sys.exit({code})\n"
                ))
                result = self.run_wrapper(source, [])
                self.assertEqual(result.returncode, code)

    def test_source_raising_exception_is_visible_and_nonzero(self):
        source = write_source(self.tmp_path, (
            "raise RuntimeError('真源内部炸了')\n"
        ))
        result = self.run_wrapper(source, [])
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Traceback", result.stderr)
        self.assertIn("真源内部炸了", result.stderr)

    # ---- 真源缺失 / 非文件：不静默回退 -----------------------------------

    def test_missing_source_fails_loudly_and_nonzero(self):
        missing = self.tmp_path / "does-not-exist.py"
        result = self.run_wrapper(missing, ["status"])
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn(str(missing), result.stderr)

    def test_source_path_that_is_a_directory_fails_loudly(self):
        result = self.run_wrapper(self.tmp_path, ["status"])
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn(str(self.tmp_path), result.stderr)

    def test_missing_source_does_not_fall_back_to_the_stale_sibling_copy(self):
        """真源缺失时**不得**回退到任何旧副本（回退 = 漂移复发）。

        这里让同目录下存在一份"旧副本"（仓内真源脚本），包装仍必须失败而非执行它。
        """
        stale = self.tmp_path / "stale_dispatch.py"
        stale.write_text("print('STALE-COPY-RAN')\n", encoding="utf-8")
        missing = self.tmp_path / "missing_dispatch.py"
        result = self.run_wrapper(missing, [])
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("STALE-COPY-RAN", result.stdout)
        self.assertEqual(result.stdout, "")

    # ---- 真源解析规则 -----------------------------------------------------

    def test_source_env_var_takes_precedence_over_default(self):
        os.environ[wrapper.SOURCE_ENV_VAR] = "/tmp/explicit-source.py"
        self.addCleanup(os.environ.pop, wrapper.SOURCE_ENV_VAR, None)
        self.assertEqual(wrapper.resolve_source(), "/tmp/explicit-source.py")

    def test_default_source_is_the_autopilot_checkout(self):
        os.environ.pop(wrapper.SOURCE_ENV_VAR, None)
        self.assertEqual(wrapper.DEFAULT_SOURCE_PATH,
                         "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py")
        self.assertEqual(wrapper.resolve_source(), wrapper.DEFAULT_SOURCE_PATH)

    # ---- 与真源联调（本地 --help，不触网） -------------------------------

    def test_wrapper_runs_real_source_help_unchanged(self):
        """包装指向仓内真源时，--help 的内容与直接调用真源一致（不触网、不派任务）。"""
        result = self.run_wrapper(REAL_SOURCE, ["--help"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--idle-timeout-ms", result.stdout)
        self.assertIn("--max-output-events", result.stdout)
        self.assertIn("--wait", result.stdout)

        direct = subprocess.run([sys.executable, str(REAL_SOURCE), "--help"],
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.stdout, direct.stdout)
        self.assertEqual(result.returncode, direct.returncode)


if __name__ == "__main__":
    unittest.main()
