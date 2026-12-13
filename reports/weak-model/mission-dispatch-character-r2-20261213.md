# mission · dispatch 角色参数 R2 · 测试跑法修正（unittest 零依赖直跑）

- 任务号：task_1797135014025_4
- 分支：stratix/task_1797135014025_4（自 R1 head c9b6789a 起步）
- 通道：dsh（试锋）
- 开工时 `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797135014025_4/worktree`
- 开工时 `git rev-parse --abbrev-ref HEAD`：`stratix/task_1797135014025_4`

## 改动映射

R2 口径是「只修测试跑法」。开工核对结论：R1 已把
`scripts/tests/test_stratix_dispatch_character.py` 写成 unittest.TestCase 类
（`class CharacterResolutionTest(unittest.TestCase)`，第 101 行），且文件尾自带
`if __name__ == "__main__": unittest.main()`（第 320–321 行），文件头 docstring
已声明零第三方依赖、python3 直跑（第 11–12 行）。断言风格与 unittest 收集器
完全兼容，**无需任何代码改动**；断言内容一个字没动。

- `scripts/stratix-dispatch.py`：零改动（R1 实现原样保持）
- `scripts/tests/test_stratix_dispatch_character.py`：零改动（跑法已合规）
- `src/**`、`packages/**`、`docs/**`、`.long-run-agent/**`：零改动
- 本报告文件：新增 `reports/weak-model/mission-dispatch-character-r2-20261213.md`

## 验证输出（worktree 内亲跑，原始输出）

### 1. `python3 scripts/tests/test_stratix_dispatch_character.py`

```
............
----------------------------------------------------------------------
Ran 12 tests in 6.062s

OK
```
exit=0

### 2. `python3 -m unittest discover -s scripts/tests -v`

```
test_assign_mission_id_changes_nothing_else_in_the_request_body (test_stratix_dispatch.DispatchTest...) ... ok
（…… DispatchTest 34 条、CharacterResolutionTest 12 条、WrapperTest 10 条全 ok，逐条清单见任务回执原始输出 ……）
test_sqlite_is_embedded_and_file_sizes_are_summed (test_stratix_mem.StratixMemTest...) ... ok

----------------------------------------------------------------------
Ran 66 tests in 31.439s

OK
```
exit=0 —— 全套 66 条全绿，含既有 dispatch（test_stratix_dispatch）、
wrapper（test_stratix_dispatch_wrapper）、mem（test_stratix_mem）与本角色套件
（test_stratix_dispatch_character）。mem 套件尾部的常驻内存报告文本是其
main 模块的正常 stdout，非报错。

### 3. `python3 scripts/stratix-dispatch.py assign --help`

exit=0，help 正常输出，无报错；`--character` 帮助文本含 `character_<id>`
占位与确定性解析说明。

### 4. `npm run typecheck`

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf0… files=9
```
exit=0，全绿（src 未动）。

### 5. `git diff --check`

无输出，exit=0；`git status --porcelain` 除本报告文件外干净（R1 改动已随
WIP 快照 c9b6789a 入库）。

## 写范围自查

- 只写了 `reports/weak-model/mission-dispatch-character-r2-20261213.md`（允许范围）。
- 未触碰 `src/**`、`packages/**`、`docs/**`、`.long-run-agent/**`。
- 未 push / 未开 PR / 未 merge；未写主检出；未碰运行实例、未调用 MCP。
- 未执行 git commit、未生成 bundle / HANDOFF / 临时 GIT_DIR（快照交付通道）。
