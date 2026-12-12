# 派单合同粒度：写范围缺省含被测源码同目录 `__tests__`

- 任务：task_1797048525280_10
- SPEC：mission_1797042968101_5（P3）
- 角色：观澜（claude-code 通道）
- **实际使用模型：MiniMax-M3.1-Flash**（会话环境 `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`、
  `CLAUDE_CODE_SUBAGENT_MODEL=MiniMax-M3.1-Flash`、系统提示自报同一模型 —— 以会话实配为准，不按派单族别写法）

## 0. 开工环境（原始输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797048525280_10/worktree

$ git rev-parse --abbrev-ref HEAD
autopilot/mission-write-scope-default-tests

$ git rev-parse HEAD
3c7864aa788af7a0b0df829ee2c42a78261b7ecc      # 基线 origin/master=3c7864aa
```

## 1. 实证回放

SPEC 背景：task_1797038240485_19（P0 R2，dsh 通道）交付完整、自验全绿（新钉子测试 6/6），
测试写在 `src/app/__tests__/cli-transport-output-events-p0.test.ts`（被测源码在 `src/app/services/` 下），
但派单 SPEC 的 `allowed_paths` 只列了 `src/stratix-gateway/service/__tests__` ⇒ 门禁判
`write_scope_violation`，好交付差点被冤杀。

**门禁语义自查（先读再动手）**：`packages/task-engine/src/delivery-gates.ts:87-105`
`auditTaskWriteScope` 用 **前缀匹配**（`matchesPathPrefix`：候选等于前缀，或以 `前缀/` 开头）
逐条比对 `allowedPaths` / `forbiddenPaths`；forbidden 优先于 allowed。
所以 `allowed_paths` 里的 `src/app/services` **覆盖不到** `src/app/__tests__/...` ——
这正是冤杀的成因（而 `allowed_paths` 里的 `src/app` 则天然覆盖 `src/app/__tests__/...`，
因为它是更长的前缀）。本次只往合同里**补白名单条目**，不改这段判定逻辑。

**改后同一形状的合同**：
`allowed_paths = ["src/stratix-gateway/service/__tests__", "src/app/services", "src/app/__tests__"]`
⇒ 变更文件 `src/app/__tests__/cli-transport-output-events-p0.test.ts` 命中前缀 `src/app/__tests__` ⇒ 不再越界。

## 2. 实现落点（file:line）

| 落点 | 位置 | 说明 |
|------|------|------|
| 缺省目录名常量 | `scripts/stratix-dispatch.py:172` | `TEST_SCOPE_DIR_NAME = "__tests__"` |
| 条目归一化 | `scripts/stratix-dispatch.py:175` | `_normalize_scope_entry`：去空白、去尾斜杠 |
| 文件/目录条目判别 | `scripts/stratix-dispatch.py:180` | `_looks_like_file_entry`：末段「点前后都非空」⇒ 视为文件 |
| 单条派生 | `scripts/stratix-dispatch.py:191` | `_derive_test_scope_path`：SPEC 三条规则 + 非法路径不派生 |
| **纯函数（SPEC 钉死的名字）** | `scripts/stratix-dispatch.py:219` | `deriveDefaultTestScopePaths(entries: list[str]) -> list[str]` |
| 合同组装 | `scripts/stratix-dispatch.py:545-547` | `explicit_allowed_paths` + `derived_allowed_paths` ⇒ `allowed_paths` |
| 送 MCP 的请求体 | `scripts/stratix-dispatch.py:552` | `"allowedPaths": allowed_paths` |
| assign 回显（标注 derived） | `scripts/stratix-dispatch.py:595-596` | `allowed_paths (explicit): …` / `allowed_paths (derived): …` |
| 模块 docstring 说明 | `scripts/stratix-dispatch.py:45-56` | 新增「写范围缺省」小节 |
| `--allowed-path` 帮助 | `scripts/stratix-dispatch.py:439-443` | 说明自动派生 `__tests__` |

### 派生规则（与 SPEC 逐条对齐）

| 条目 | 判定 | 派生结果 |
|------|------|----------|
| `src/app/services` | 目录条目 D | `src/app/__tests__`（取 D 最后一段替换为 `__tests__`） |
| `src/app/services/cli-transport.ts` | 文件条目 F | `src/app/__tests__`（先取 parent=`src/app/services`，再同规则） |
| `src/app/services/cli-transport/index.ts` | 文件条目 F | `src/app/services/__tests__` |
| `src/stratix-gateway/service/__tests__` | 任一段已是 `__tests__` | 不派生 |
| `src/app/__tests__/x.test.ts` | 任一段已是 `__tests__` | 不派生 |
| `/abs/path`、`src/../out`、`./src`、空串 | 非法路径 | 不派生（交给 MCP 侧合同校验拒收，脚本不替它编白名单） |

去重口径：**派生结果**与既有条目（归一化后比较）、派生结果彼此都去重；
**显式条目本身不去重、不改写、不重排** —— 那是既有行为，本改动不碰。

## 3. 不变性声明（只补白名单）

- `forbiddenPaths` 原样透传，**不派生、不改写**（`scripts/stratix-dispatch.py:553`）；
- 门禁的拒绝语义（`packages/task-engine/src/delivery-gates.ts`）**一行未动**；
- 显式条目在合同里保持原样、原顺序，派生条目只追加在后段；
- 未碰 `stratix-docs` 检出的薄包装（它只按 `STRATIX_DISPATCH_SOURCE` / 缺省常量转发真源，本次不涉及）。

## 4. 钉住测试

新建 `scripts/tests/test_stratix_dispatch_write_scope.py`（python3 直接跑、全 assert、零第三方依赖），
用 stdlib `http.server` 起最小 MCP 桩，**跑真实的 `main()`**，断言 `stratix_task_assign` 的实际请求体与回显：

| SPEC 要求 | 用例 | 断言要点 |
|-----------|------|----------|
| a) 实证回放 | `test_empirical_replay_derives_sibling_tests_dir` | 派生含 `src/app/__tests__`，且进了请求体与回显 |
| a) 变更文件被前缀覆盖 | `test_evidence_replay_shape_matches_dispatch_call` | `src/app/__tests__/cli-transport-output-events-p0.test.ts` 命中合同前缀 |
| b) 显式行为不变 | `test_contract_unchanged_when_nothing_derivable` | 无可派生条目时 `allowedPaths` 与旧逻辑**逐字一致**，回显 `derived: none` |
| b) forbidden 不动 | `test_forbidden_paths_are_untouched` | `forbiddenPaths` 原样，无派生混入 |
| c) `__tests__` 内不二次派生 | `test_entries_already_in_tests_dir_are_not_derived` | 派生为空；合同里 `src/app/__tests__` 只出现一次 |
| c) 重复条目不膨胀 | `test_duplicate_entries_do_not_inflate` | 三条条目派到同一处 ⇒ 只留一条派生 |
| 规则细则 | `test_directory_entry_rule` / `test_file_entry_rule` / `test_illegal_entries_are_not_derived` | 目录/文件/非法路径三类 |
| 显式保序 | `test_explicit_entries_kept_verbatim_and_in_order` | 合同前段与显式列表逐字同序 |
| 回显可见 | `test_stdout_marks_derived_paths` | 回显含 `allowed_paths (derived): src/app/__tests__` |

既有套件 `scripts/tests/test_stratix_dispatch.py` 里**只有一处期望值**需要跟着改
（`test_assign_uses_new_schema_and_preserves_idempotency_key` 断言了请求体 `allowedPaths` 全文）：
`["src/app", "scripts/tool.py"]` → `["src/app", "scripts/tool.py", "src/__tests__", "__tests__"]`
（`src/app` 是目录条目 ⇒ `src/__tests__`；`scripts/tool.py` 是文件条目 ⇒ parent=`scripts` ⇒ `__tests__`）。
其余 33 条用例零改动。

## 5. 验证证据（全部本机实跑，原始结果）

```
$ python3 scripts/tests/test_stratix_dispatch_write_scope.py
PASS test_contract_unchanged_when_nothing_derivable
PASS test_directory_entry_rule
PASS test_duplicate_entries_do_not_inflate
PASS test_empirical_replay_derives_sibling_tests_dir
PASS test_entries_already_in_tests_dir_are_not_derived
PASS test_evidence_replay_shape_matches_dispatch_call
PASS test_explicit_entries_kept_verbatim_and_in_order
PASS test_file_entry_rule
PASS test_forbidden_paths_are_untouched
PASS test_illegal_entries_are_not_derived
PASS test_stdout_marks_derived_paths
全部通过：11 条
```

```
$ python3 scripts/tests/test_stratix_dispatch.py
Ran 34 tests in 25.474s
OK

$ python3 scripts/tests/test_stratix_dispatch_wrapper.py
Ran 11 tests in 0.418s
OK

$ npx tsc --noEmit
tsc exit=0        # 输出 0 行

$ npx jest --maxWorkers=4
Test Suites: 1 skipped, 635 passed, 635 of 636 total
Tests:       19 skipped, 10885 passed, 10904 total
Time:        85.462 s
jest exit=0      # 0 失败

$ python3 /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py status
# MCP: http://127.0.0.1:7724/mcp
可用工具: stratix_world_snapshot, stratix_driver_status, …（薄包装转发真源，exit 0）
```

改动只碰 python 脚本，`npx tsc --noEmit` 与全量 `npx jest` 是**基线不回归**的旁证，不是本次逻辑的验证面；
本次逻辑的验证面是上面三个 python 套件（真实请求体断言）。

**未做（无授权即不做）**：没有对在线 MCP 发一次真实 `stratix_task_assign`（会建单、占 driver、派活，属外部副作用），
合同装配的验证全部在本地 MCP 桩上断言请求体完成。

## 6. 已知边界（如实记录，供下一轮判断）

1. **文件条目派的是「祖父目录」的 `__tests__`**：按 SPEC 钉死的规则，文件条目 `F` 先取 parent 再同规则，
   于是 `src/app/x.ts` 派生出 `src/__tests__`（不是仓库惯例里的 `src/app/__tests__`）。
   实证那一例之所以命中，是因为源码在模块根**下一层**（`src/app/services/cli-transport.ts` → `src/app/__tests__`）。
   若日后遇到「文件就在模块根下」的派单，本规则仍可能派不到惯例位置 —— 但那是 SPEC 口径问题，
   本次**严格照 SPEC 实现**，不擅自加第二条派生路径（会破坏「不膨胀」与验收期望）。
2. **根级单段路径**：parent 为仓库根时会派生出单段路径（如 `scripts/tool.py` → `__tests__`）。
   该目录在本仓不存在，MCP 侧路径校验也接受，不会造成越权，但合同里会多一条噪声条目。
3. 派生逻辑是**纯函数、不碰文件系统**：文件/目录靠「末段是否带扩展名」判别。
   目录名带点（如 `src/app/.storybook`）会被当目录（点开头段不判文件），误判代价只是少派生一条白名单，不会越权。

## 7. 边界自查

- 改动文件：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch_write_scope.py`（新建）、
  `scripts/tests/test_stratix_dispatch.py`（一处期望值）、本报告 —— 全在 allowed 范围内；
- `forbidden`（`src`、`packages`、`docs`、`.stratix`、`.long-run-agent`）**零改动**
  （`git status --short` 只有上面三个文件）；
- 未 push、未开 PR、未 merge、未动主检出、未动 `/tmp/master-ops`、未动 `stratix-docs` 检出；
- 单 commit（分支 `autopilot/mission-write-scope-default-tests`）。
