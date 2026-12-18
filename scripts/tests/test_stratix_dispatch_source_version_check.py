"""真源版本自查钉子（R2 · task_1797622832672_7 · mission_1797619143755_5）。

R2 事故 task_1797618561065_7：部署检出停在 5b4a1b40，当天刚合并的
「缺省发送 timeout_ms=1800000」不在入口 ⇒ timeout_ms 未发 ⇒ MCP 侧 600000
缺省生效 ⇒ wall 600s 杀掉真实任务。本文件钉死 assign 起手（driver_claim
之后、发 assign 请求之前）的真源版本自查七场景：

  ① HEAD == origin/master ⇒ stdout 与自查关闭时逐字节一致（零新增输出）；
  ② HEAD 落后 origin/master ⇒ stdout 多行警示（两短 sha + 发版滞后提示），
    且**非阻断** —— stratix_task_assign 照发；
  ③ fetch 失败（remote 不可达）⇒ 降级用本地 origin/master ref 比对，仍出
    警示、不抛错；
  ④ 真源在非 git 目录 ⇒ 静默跳过，stdout 零新增、assign 照发；
  ⑤ 旗标指向非 git 目录 ⇒ locate_source_checkout() 返回 None，不回退缺省
    探测；
  ⑥ **R2 核心**：旗标指向「检出内的子目录」⇒ 返回 None —— 不得沿 git
    walk-up 摸到外层仓（R1 父验 traceback 根因：fixture 落在宿主仓子目录
    ⇒ 应返 None 却返回外层仓路径）；
  ⑦ 旗标指向合法检出根 ⇒ 正常返回该目录（abspath 归一；walk-up 禁令不
    误伤真实用法）；
  ⑧ **R3**：FIXTURE_ROOT 进程唯一（mkdtemp 随机尾）且不含任何任务号
     字面量 —— 预检两形态并发各起一个进程，写死任务号路径必互踩。

R2 收紧契约：旗标值先 os.path.abspath() 归一，再要求
`git rev-parse --show-toplevel` == 归一后的旗标目录本身（旗标目录必须是
检出根）；不等 / 命令失败 / 目录缺失 ⇒ None，不回退缺省探测。
缺省分支（__file__ 定位）walk-up 语义不变：真源脚本住在检出内
（<检出>/scripts → toplevel=检出根）。

夹具全部自造临时 git 仓（经 STRATIX_DISPATCH_SOURCE_VERSION_REPO 注入），
夹具根必须**进程唯一**（缺省 tempfile.mkdtemp(prefix="stratix-srcver-")，
随机尾，每进程一个新目录）：发版预检 check-python-selftests.mjs 对同一套件
并发跑「直跑 + unittest 模块」两形态，写死路径会让两进程在 setUpClass 的
rmtree+mkdir 上互相踩 —— 2026-12-18 真机事故（R3 · task_1797626377322_1）：
两形态共用写死的 /tmp/task_1797622832672_7/source-version-fixtures，一方
rmtree 时另一方夹具正在飞，mkdir(exist_ok=False) 撞 FileExistsError，
预检整体红，fail-closed 正确挡下 480ab2d6 发版。测试专用覆盖旗标
STRATIX_SRCVER_FIXTURE_ROOT 保留（父验钉⑥往仓内指时用），缺省不再共享
任何写死路径。父验环境 TMPDIR 指向仓库内目录
（/home/hotjp/.openclaw/workspace/.openclaw/tmp 本身就在 git 仓里），
⑥ 类场景会被外层仓污染 —— 缺省 mkdtemp 落点随 TMPDIR，父验经旗标显式
锚出仓外即可，两环境行为一致可控。
全程只读（rev-parse / fetch），不写宿主。
"""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch_source_version", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

ENV_FLAG = "STRATIX_DISPATCH_SOURCE_VERSION_REPO"
GIT_IDENTITY = ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"]
# 夹具根：缺省 tempfile.mkdtemp(prefix="stratix-srcver-") ⇒ 进程唯一目录，
# 并发两形态（直跑 + unittest 模块）互不共享。测试专用覆盖旗标
# STRATIX_SRCVER_FIXTURE_ROOT：父验可把夹具根指进某个 git 仓内，让外层仓 +
# 仓内子目录的真拓扑落在仓里，逐字复现 R1 失败环境的 walk-up 条件；
# 生产与缺省自测不受影响。
FIXTURE_ROOT = Path(os.environ.get("STRATIX_SRCVER_FIXTURE_ROOT")
                    or tempfile.mkdtemp(prefix="stratix-srcver-"))


class MockMcpServer:
    """镜像 test_stratix_dispatch.py 的最小 MCP 假服务（tools/list + tools/call）。"""

    def __init__(self, tool_names):
        outer = self
        self.tool_names = tool_names
        self.responses = {}
        self.calls = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                payload = json.loads(self.rfile.read(length))
                if payload["method"] == "tools/list":
                    result = {"tools": [{"name": name} for name in outer.tool_names]}
                else:
                    params = payload["params"]
                    name = params["name"]
                    outer.calls.append((name, params["arguments"]))
                    responses = outer.responses.get(name) or [{}]
                    structured = responses.pop(0) if len(responses) > 1 else responses[0]
                    result = {"structuredContent": structured}
                body = json.dumps({
                    "jsonrpc": "2.0",
                    "id": payload["id"],
                    "result": result,
                }).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/mcp"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def respond(self, tool, data=None, structured=None):
        if structured is None:
            structured = {"ok": True, "data": data}
        self.responses.setdefault(tool, []).append(structured)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


def git(directory, *argv, check=True):
    return subprocess.run(["git", "-C", str(directory), *GIT_IDENTITY, *argv],
                          capture_output=True, text=True, check=check)


def rev_parse(directory, ref):
    return subprocess.run(["git", "-C", str(directory), "rev-parse", ref],
                          capture_output=True, text=True, check=True).stdout.strip()


def make_repo(name):
    """在 /tmp/<本任务id>/ 下造一个临时 git 仓（无 remote），回报目录字符串。"""
    directory = FIXTURE_ROOT / name
    directory.mkdir(parents=True, exist_ok=False)
    subprocess.run(["git", "init", "-q", "-b", "master", str(directory)], check=True)
    return str(directory)


def commit_all(directory, content, message):
    target = Path(directory) / "file.txt"
    target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "-C", str(directory), "add", "-A"], check=True)
    git(directory, "commit", "-q", "-m", message)
    return rev_parse(directory, "HEAD")


def seed_origin_master(directory, sha):
    """预置本地 origin/master 远端跟踪 ref（模拟上次 fetch 留下的已知值）。"""
    subprocess.run(["git", "-C", str(directory), "update-ref",
                    "refs/remotes/origin/master", sha], check=True)


class SourceVersionCheckTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        shutil.rmtree(FIXTURE_ROOT, ignore_errors=True)
        FIXTURE_ROOT.mkdir(parents=True, exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(FIXTURE_ROOT, ignore_errors=True)

    def server(self):
        server = MockMcpServer([
            "stratix_task_assign", "stratix_driver_claim",
            "stratix_driver_status", "stratix_task_result", "stratix_task_wait",
        ])
        self.addCleanup(server.close)
        return server

    def prompt_file(self, content="修复 schema"):
        handle = tempfile_named(self.make_temp_name("prompt"))
        with handle:
            handle.write(content)
        self.addCleanup(os.unlink, handle.name)
        return handle.name

    def make_temp_name(self, tag):
        return f"stratix-srcver-{tag}"

    def assign_argv(self, *extra):
        return [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            *extra,
        ]

    def run_main(self, argv, server, source_repo):
        stdout, stderr = io.StringIO(), io.StringIO()
        environment = dict(os.environ)
        environment[ENV_FLAG] = source_repo
        with mock.patch.dict(os.environ, environment, clear=False):
            with mock.patch.object(dispatch, "discover", return_value=server.url):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    code = dispatch.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    # 场景 ①：HEAD == origin/master ⇒ 零新增输出（与自查关闭逐字节一致）。
    def test_case_1_equal_commits_zero_output(self):
        repo = make_repo("case1")
        head = commit_all(repo, "same", "c1")
        seed_origin_master(repo, head)

        server_on = self.server()
        server_on.respond("stratix_driver_claim", {"changed": True})
        server_on.respond("stratix_task_assign", {"task_id": "task_1"})
        code_on, stdout_on, _ = self.run_main(self.assign_argv(), server_on, repo)

        self.assertEqual(code_on, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server_on.calls])

        # 基线：自查彻底关闭（函数级 no-op），其余路径不动 ⇒ 输出必须逐字节一致。
        server_off = self.server()
        server_off.respond("stratix_driver_claim", {"changed": True})
        server_off.respond("stratix_task_assign", {"task_id": "task_1"})
        stdout_off, stderr_off = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {ENV_FLAG: repo}, clear=False):
            with mock.patch.object(dispatch, "discover", return_value=server_off.url):
                with mock.patch.object(dispatch, "maybe_warn_stale_source_version"):
                    with contextlib.redirect_stdout(stdout_off), contextlib.redirect_stderr(stderr_off):
                        code_off = dispatch.main(self.assign_argv())
        self.assertEqual(code_off, 0)
        self.assertEqual(stdout_on, stdout_off.getvalue())

    # 场景 ②：HEAD 落后 ⇒ stdout 多行警示（两短 sha + 发版滞后），且 assign 照发。
    def test_case_2_stale_source_warns_and_assign_still_sent(self):
        repo = make_repo("case2")
        commit_all(repo, "v1", "c1")
        master = commit_all(repo, "v2", "c2")
        seed_origin_master(repo, master)
        subprocess.run(["git", "-C", repo, "reset", "-q", "--hard", "HEAD^"], check=True)
        head = rev_parse(repo, "HEAD")
        self.assertNotEqual(head, master)

        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_2"})
        code, stdout, _ = self.run_main(self.assign_argv(), server, repo)

        self.assertEqual(code, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server.calls])  # 非阻断
        self.assertIn("真源版本自查", stdout)
        self.assertIn(head[:7], stdout)
        self.assertIn(master[:7], stdout)
        self.assertIn("发版滞后", stdout)
        self.assertIn("timeout_ms=1800000", stdout)
        self.assertIn(repo, stdout)

    # 场景 ③：fetch 失败（remote 指向不可达路径）⇒ 降级用本地 ref，仍警示、不抛错。
    def test_case_3_fetch_failure_falls_back_to_local_ref(self):
        repo = make_repo("case3")
        commit_all(repo, "v1", "c1")
        master = commit_all(repo, "v2", "c2")
        seed_origin_master(repo, master)
        subprocess.run(["git", "-C", repo, "reset", "-q", "--hard", "HEAD^"], check=True)
        subprocess.run(["git", "-C", repo, "remote", "add", "origin",
                        "/nonexistent/stratix-source-version-unreachable"], check=True)
        head = rev_parse(repo, "HEAD")

        # 先单独验证 fetch 确实失败（不抛错、降级链路返回本地 ref）。
        fetched = dispatch.fetch_remote_master(repo)
        self.assertEqual(fetched, master)

        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_3"})
        code, stdout, _ = self.run_main(self.assign_argv(), server, repo)

        self.assertEqual(code, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server.calls])
        self.assertIn("真源版本自查", stdout)
        self.assertIn(head[:7], stdout)
        self.assertIn(master[:7], stdout)

    # 场景 ④：真源在非 git 目录 ⇒ 静默跳过，stdout 零新增、assign 照发。
    def test_case_4_non_git_dir_silent_skip(self):
        bare = FIXTURE_ROOT / "case4-bare"
        bare.mkdir(parents=True, exist_ok=False)
        (bare / "stratix-dispatch.py").write_text("# bare file\n", encoding="utf-8")

        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_4"})
        code, stdout, _ = self.run_main(self.assign_argv(), server, str(bare))

        self.assertEqual(code, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server.calls])
        self.assertNotIn("真源版本自查", stdout)
        self.assertNotIn("发版滞后", stdout)

    # 钉死定位语义 ⑤：旗标指向非 git 目录 ⇒ None，不回退缺省探测。
    def test_locate_source_checkout_flag_non_git_returns_none(self):
        bare = FIXTURE_ROOT / "case5-bare"
        bare.mkdir(parents=True, exist_ok=False)
        with mock.patch.dict(os.environ, {ENV_FLAG: str(bare)}, clear=False):
            self.assertIsNone(dispatch.locate_source_checkout())

    # 钉死定位语义 ⑥（R2 核心）：旗标指向「检出内的子目录」⇒ None，
    # 不得沿 git walk-up 摸到外层仓（R1 父验 traceback 的根因场景）。
    def test_locate_source_checkout_flag_subdir_of_checkout_returns_none(self):
        outer = make_repo("case6-outer")
        commit_all(outer, "outer", "outer-c1")
        inner = Path(outer) / "sub" / "deep"
        inner.mkdir(parents=True, exist_ok=False)

        # 单元级：locate_source_checkout() 必须返回 None，而不是外层仓根。
        with mock.patch.dict(os.environ, {ENV_FLAG: str(inner)}, clear=False):
            self.assertIsNone(dispatch.locate_source_checkout())

        # main 级：自查静默跳过（零警示输出），assign 照发 —— 收紧契约在
        # 端到端路径上同样成立，不只是单函数行为。
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_6"})
        code, stdout, _ = self.run_main(self.assign_argv(), server, str(inner))
        self.assertEqual(code, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server.calls])
        self.assertNotIn("真源版本自查", stdout)
        self.assertNotIn(outer, stdout)

        # 反向锚：同一 fixture 若把旗标改指外层仓根，外层仓路径确实可定位 ——
        # 证明上面返回 None 是「子目录禁令」生效，不是 fixture 造坏了。
        with mock.patch.dict(os.environ, {ENV_FLAG: outer}, clear=False):
            self.assertEqual(dispatch.locate_source_checkout(), os.path.abspath(outer))

    # 钉死定位语义 ⑦：旗标指向合法检出根 ⇒ 正常返回（abspath 归一；
    # walk-up 禁令不得误伤真实用法）。
    def test_locate_source_checkout_flag_valid_checkout_root_returns_it(self):
        repo = make_repo("case7-valid")
        commit_all(repo, "valid", "valid-c1")

        with mock.patch.dict(os.environ, {ENV_FLAG: repo}, clear=False):
            self.assertEqual(dispatch.locate_source_checkout(), os.path.abspath(repo))

        # 归一：尾随斜杠 / 相对路径形式也必须归一到同一绝对路径后放行。
        with mock.patch.dict(os.environ, {ENV_FLAG: repo + "/"}, clear=False):
            self.assertEqual(dispatch.locate_source_checkout(), os.path.abspath(repo))
        with mock.patch.dict(os.environ, {ENV_FLAG: os.path.relpath(repo)}, clear=False):
            self.assertEqual(dispatch.locate_source_checkout(), os.path.abspath(repo))

        # 端到端不误伤：合法检出根作旗标时，HEAD==origin/master ⇒ 零警示。
        head = rev_parse(repo, "HEAD")
        seed_origin_master(repo, head)
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_7"})
        code, stdout, _ = self.run_main(self.assign_argv(), server, repo)
        self.assertEqual(code, 0)
        self.assertIn("stratix_task_assign", [c[0] for c in server.calls])
        self.assertNotIn("真源版本自查", stdout)


def tempfile_named(name):
    """在进程唯一夹具根下造命名临时文件（prompt 夹具），环境无关。"""
    import tempfile
    directory = FIXTURE_ROOT / "tmpfiles"
    directory.mkdir(parents=True, exist_ok=True)
    # NamedTemporaryFile(delete=False) 落点固定在本进程夹具根，避开 TMPDIR。
    return tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", delete=False, prefix=f"{name}-", dir=str(directory))


class FixtureRootUniquenessTest(unittest.TestCase):
    """钉⑧（R3 · 夹具根进程唯一、无任务号字面量）。

    发版预检 check-python-selftests.mjs 对同一套件并发跑「直跑 +
    unittest 模块」两形态 ⇒ 两个进程、两份夹具根。R2 写死了
    /tmp/task_1797622832672_7/source-version-fixtures，两进程共用同一根，
    setUpClass rmtree+mkdir 与对方在飞夹具竞速 ⇒ mkdir(exist_ok=False)
    FileExistsError，预检整体红（fail-closed 正确挡版）。本钉锁死**缺省
    分支**：夹具根带 mkdtemp 随机尾（进程唯一），且路径不含任何任务号
    字面量。覆盖旗标 STRATIX_SRCVER_FIXTURE_ROOT 在飞时（父验钉⑥把夹具
    根指进仓内），本进程夹具根由父验显式指定、不吃 mkdtemp 缺省格式
    （覆盖路径本身允许含任务号），缺省分支语义改由摘旗子进程探针恒定
    验证 —— 钉的永远是缺省分支，断言零放宽。
    """

    FIXTURE_OVERRIDE_FLAG = "STRATIX_SRCVER_FIXTURE_ROOT"

    def _probe_child_root(self):
        """独立子进程（强制摘掉覆盖旗标）导入本模块，回报 (pid, FIXTURE_ROOT)。"""
        # 探针打印后立刻自清理 mkdtemp 目录（子进程不走 tearDownClass，
        # 不清会在 /tmp 留空目录）。
        probe = (
            "import importlib.util,os,sys;"
            "spec=importlib.util.spec_from_file_location("
            "'srcver_probe',sys.argv[1]);"
            "m=importlib.util.module_from_spec(spec);"
            "spec.loader.exec_module(m);"
            "print(os.getpid(),m.FIXTURE_ROOT);"
            "import shutil;shutil.rmtree(m.FIXTURE_ROOT,ignore_errors=True)"
        )
        env = {k: v for k, v in os.environ.items() if k != self.FIXTURE_OVERRIDE_FLAG}
        result = subprocess.run(
            [sys.executable, "-c", probe, str(Path(__file__).resolve())],
            capture_output=True, text=True, check=True,
            env={**env, "PYTHONDONTWRITEBYTECODE": "1"})
        child_pid, child_root = result.stdout.strip().split(" ", 1)
        return int(child_pid), child_root

    def test_fixture_root_process_unique_no_task_id_literal(self):
        override = os.environ.get(self.FIXTURE_OVERRIDE_FLAG)

        if not override:
            # a) mkdtemp 随机尾：目录名以 stratix-srcver- 开头且后缀非空
            #    （纯前缀可被两进程巧合撞名，随机尾才进程唯一）。
            root_str = str(FIXTURE_ROOT)
            self.assertIn("stratix-srcver-", root_str)
            tail = Path(root_str).name[len("stratix-srcver-"):]
            self.assertTrue(tail, "mkdtemp 随机尾缺失，两进程可撞同一目录名")

            # b) 同进程内稳定（夹具根是模块级常量，不得每用例漂移）。
            self.assertEqual(root_str, str(FIXTURE_ROOT))

            # c) 路径不含任何任务号字面量（R2 写死 task_1797622832672_7 的
            #    教训：夹具根路径钉死任务号 ⇒ 下一轮任务号一换仍互踩）。
            #    docstring 里引用事故任务号是合同要求，不在本断言范围。
            self.assertNotRegex(root_str, r"task_\d+_\d+")

        # d) 进程唯一性实证（恒在缺省分支下验证）：两个摘旗子进程各自
        #    导入本模块，夹具根必须带 mkdtemp 随机尾、无任务号字面量、
        #    且互不相同 —— 同进程断言证「唯一格式」，跨进程断言才证
        #    「进程唯一」。
        pid_a, root_a = self._probe_child_root()
        pid_b, root_b = self._probe_child_root()
        for child_pid, child_root in ((pid_a, root_a), (pid_b, root_b)):
            self.assertIn("stratix-srcver-", child_root)
            self.assertTrue(
                Path(child_root).name[len("stratix-srcver-"):],
                "mkdtemp 随机尾缺失，两进程可撞同一目录名")
            self.assertNotRegex(child_root, r"task_\d+_\d+")
        self.assertNotEqual(pid_a, pid_b)
        self.assertNotEqual(root_a, root_b,
                            "两个进程拿到同一夹具根 ⇒ 并发必互踩")
        if not override:
            self.assertNotEqual(str(FIXTURE_ROOT), root_a)


if __name__ == "__main__":
    unittest.main()
