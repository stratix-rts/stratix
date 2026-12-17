#!/usr/bin/env python3
"""钉住「python 自测报告缺省落点」合同（任务 task_1797502190252_3）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_artifact_sink.py

覆盖：
  a) 缺省落点：<STRATIX_DATA_DIR>/artifacts/release-acceptance/（md + json 同目录、
     文件名仍带时间戳），且日志打印新落点，仓库树 reports/ 不新增条目；
  b) 未设 STRATIX_DATA_DIR ⇒ 回退 os.tmpdir()，绝不落仓库树；
  c) STRATIX_DATA_DIR 指向不可写路径 ⇒ 同样回退 tmpdir，且回退在日志可见（不许悄悄换落点）；
  d) 显式 --out / --json 仍以显式路径为准（现行为不变，数据目录不产生缺省产物）；
  e) .gitignore 兜底：reports/release-acceptance/ 被忽略（防旧缺省回归再污染 status）。
"""
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RUNNER = REPO_ROOT / "scripts" / "check-python-selftests.mjs"

SUITE_PY = (
    "import unittest\n\n"
    "class T(unittest.TestCase):\n"
    "    def test_ok(self):\n"
    "        self.assertTrue(True)\n"
)


def make_fixture_tree(root: str) -> str:
    """造一个最小被测树：scripts/tests/ 下一个 unittest 套件（绿）。"""
    suite = Path(root) / "scripts" / "tests" / "test_ok.py"
    suite.parent.mkdir(parents=True, exist_ok=True)
    suite.write_text(SUITE_PY, encoding="utf-8")
    return root


def run_runner(argv: list, env_overrides: dict) -> subprocess.CompletedProcess:
    """用 node 直跑 check-python-selftests.mjs 本体（cwd 无关，走绝对路径）。

    env 合并语义（R2 返修，task_1797504576321_19）：以 os.environ 的副本为底，
    再应用 env_overrides —— 值为 None 的键表示「显式剔除」，删除后不得被
    os.environ 原值复活（R1 缺陷：``{**os.environ, **env_overrides}`` 的字典展开
    只会覆盖同名键、表达不了剔除，外层已设的 STRATIX_DATA_DIR 在 G2 环境
    被原值复活，子进程把报告写去外层数据目录）。
    """
    node = shutil.which("node") or "node"
    merged = dict(os.environ)
    for key, value in env_overrides.items():
        if value is None:
            merged.pop(key, None)  # 显式剔除：os.environ 原值不得复活
        else:
            merged[key] = value
    merged["PYTHONDONTWRITEBYTECODE"] = "1"
    return subprocess.run(
        [node, str(RUNNER), *argv],
        capture_output=True,
        text=True,
        timeout=120,
        env=merged,
    )


def git_reports_status() -> str:
    """仓库 reports/ 路径下的 `git status --porcelain`（判定运行是否新落仓库树）。"""
    return subprocess.run(
        ["git", "status", "--porcelain", "--", "reports/"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout


class ArtifactSinkContract(unittest.TestCase):
    """check-python-selftests.mjs 报告缺省落点合同 + gitignore 兜底。"""

    def setUp(self) -> None:
        self._tmp = tempfile.mkdtemp(prefix="stratix-artifact-sink-")

    def tearDown(self) -> None:
        shutil.rmtree(self._tmp, ignore_errors=True)

    # --- a) 缺省落点走数据目录 ----------------------------------------------

    def test_default_sink_is_data_dir_artifacts_and_never_touches_repo_tree(self):
        data_dir = Path(self._tmp) / "data"
        reports_before = git_reports_status()
        result = run_runner(
            ["--repo", make_fixture_tree(str(Path(self._tmp) / "tree"))],
            {"STRATIX_DATA_DIR": str(data_dir)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = data_dir / "artifacts" / "release-acceptance"
        md_reports = sorted(expected.glob("python-selftests-*.md"))
        json_reports = sorted(expected.glob("python-selftests-*.json"))
        self.assertEqual(len(md_reports), 1, str(sorted(p.name for p in expected.iterdir())))
        self.assertEqual(len(json_reports), 1)
        # 缺省文件名合同不变（带时间戳），只是目录换到数据目录。
        self.assertRegex(md_reports[0].name, r"^python-selftests-\d{8}-\d{6}Z\.md$")
        self.assertEqual(json_reports[0].stem, md_reports[0].stem)
        # 启动序列日志打印新落点。
        self.assertIn(str(expected), result.stdout)
        # 仓库树 reports/ 不新增任何条目（不设回退也不落树，见 b/c 用例）。
        self.assertEqual(git_reports_status(), reports_before)

    # --- b) 未设 STRATIX_DATA_DIR ⇒ tmpdir ----------------------------------

    def test_unset_data_dir_falls_back_to_tmpdir(self):
        # TMPDIR 指进夹具目录 ⇒ runner 的 os.tmpdir() 与断言同源，测试自清理不留垃圾。
        # STRATIX_DATA_DIR 传 None = 显式剔除（外层环境可能已设，如 G2 车道），
        # 不得被 os.environ 原值复活（R2 返修的 env 合并语义钉在这里）。
        env = {key: value for key, value in os.environ.items() if key != "STRATIX_DATA_DIR"}
        env["TMPDIR"] = self._tmp
        env["STRATIX_DATA_DIR"] = None
        result = run_runner(
            ["--repo", make_fixture_tree(str(Path(self._tmp) / "tree"))],
            env,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = Path(self._tmp) / "artifacts" / "release-acceptance"
        md_reports = sorted(expected.glob("python-selftests-*.md"))
        self.assertEqual(len(md_reports), 1)
        self.assertEqual(md_reports[0].resolve().parent, expected.resolve())

    # --- c) 数据目录不可写 ⇒ 回退 tmpdir 且日志可见 --------------------------

    def test_unwritable_data_dir_falls_back_to_tmpdir_with_note(self):
        # 用一个「文件」占住 dataDir 路径 ⇒ mkdir 必败（ENOTDIR），比只读盘更可移植。
        occupied = Path(self._tmp) / "occupied"
        occupied.write_text("not a directory", encoding="utf-8")
        result = run_runner(
            ["--repo", make_fixture_tree(str(Path(self._tmp) / "tree"))],
            {"STRATIX_DATA_DIR": str(occupied), "TMPDIR": self._tmp},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = Path(self._tmp) / "artifacts" / "release-acceptance"
        md_reports = sorted(expected.glob("python-selftests-*.md"))
        self.assertEqual(len(md_reports), 1)
        # 回退要在日志里可见，不许悄悄换落点。
        self.assertIn(str(expected), result.stdout)
        self.assertIn("os.tmpdir()", result.stdout)

    # --- d) 显式 --out / --json 仍以显式路径为准 -----------------------------

    def test_explicit_out_and_json_paths_are_kept_verbatim(self):
        out_dir = Path(self._tmp) / "custom-md"
        json_dir = Path(self._tmp) / "custom-json"
        data_dir = Path(self._tmp) / "data"
        result = run_runner(
            [
                "--repo", make_fixture_tree(str(Path(self._tmp) / "tree")),
                "--out", str(out_dir / "explicit.md"),
                "--json", str(json_dir / "explicit.json"),
            ],
            {"STRATIX_DATA_DIR": str(data_dir)},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((out_dir / "explicit.md").is_file())
        self.assertTrue((json_dir / "explicit.json").is_file())
        # 显式传参时数据目录不产生缺省产物（连探测目录都不建）。
        self.assertFalse((data_dir / "artifacts" / "release-acceptance").exists())

    # --- e) gitignore 兜底 ---------------------------------------------------

    def test_gitignore_backstop_ignores_legacy_repo_tree_sink(self):
        result = subprocess.run(
            [
                "git", "check-ignore", "-q", "--no-index",
                "reports/release-acceptance/python-selftests-legacy.md",
            ],
            cwd=REPO_ROOT,
        )
        # 退出码 0 = 被忽略；旧缺省路径一旦回归也不再污染 git status。
        self.assertEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
