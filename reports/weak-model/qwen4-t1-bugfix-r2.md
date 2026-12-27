# qwen4-t1-bugfix R2 报告 · 补交付 + 纠正 typecheck 错账

- **模型标识（Current model identity）**: `newapi/qwen4-35b-a3b`
- **分支 / worktree**: `qwen4/t1-bugfix` @ `/home/hotjp/Work/stratix-qwen4-t1-bugfix`
- **基线**: `0325b4d2`（开工自检 `git log --oneline -1` 确认 HEAD 未动、R1 改动仍在工作区未提交）
- **运行时**: 每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，开跑作证 `node -v` = `v23.11.1`。未用 `mise exec --`。
- **时间**: 开工 2026-12-08T12:34Z 前后；验收完成时刻 `2026-12-08T12:40:33Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"`）

## 背景：为什么有 R2

R1 的代码与测试本身是对的（父会话已独立复核全部通过），但 R1 卡在最后一步 `git commit` 之前被 90 分钟 run timeout 判死，改动一直停留在工作区未落盘。另外 R1 报告里有一处错账：它把 `typecheck` / `typecheck:app` 的 EXIT=2 归因为「基线即红（@stratix-rts/task-engine 未构建）」，父会话实测推翻——干净基线 worktree（`/home/hotjp/Work/stratix-qwen4-base`，0325b4d2，零改动）`npx tsc --noEmit` → EXIT=0、error 数 0；本单 worktree 同条件也 EXIT=0、0 error。R1 那次 EXIT=2 是瞬时环境态（当时三个 worker 同时跑 tsc/jest，`@stratix-rts/task-engine` 解析一度失败），不是基线既存红。

## 本轮只做两件事

1. **补交付**：把 R1 已完成、已验证的改动落成一个 commit（代码文件本轮一个字未改，只是替 R1 落盘）。
2. **改错账**：`reports/weak-model/qwen4-t1-bugfix.md` 中 typecheck 结论改为实测 EXIT=0（基线绿、本单绿），R1 原文保留并标注「R1 原始记录（已推翻）」。

## 代码零改动自证（本轮硬约束：不许碰代码）

开工自检与交付前自证均确认 R1 改动原样在工作区：

```
$ git log --oneline -1
0325b4d2 Merge pull request #152 from stratix-rts/autopilot/release-7d8893dc-verify-r3

$ git status --short
 M src/hud/screens/character-catalog.ts
?? reports/weak-model/qwen4-t1-bugfix.md
?? src/hud/__tests__/character-catalog-growth.test.ts

$ git diff --stat src/hud/screens/character-catalog.ts src/hud/__tests__/character-catalog-growth.test.ts
 src/hud/screens/character-catalog.ts | 11 ++++++++---
 1 file changed, 8 insertions(+), 3 deletions(-)
```

本轮对 `src/` 下任何文件的写操作次数：**0**。仅改了 `reports/weak-model/qwen4-t1-bugfix.md`（纠错账）并新建本报告。

## 验收命令真实输出（本轮全量重跑，逐条如实）

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1

--- 1. 代码零改动自证（本轮不许碰代码） ---
 src/hud/screens/character-catalog.ts | 11 ++++++++---
 1 file changed, 8 insertions(+), 3 deletions(-)

--- 2. 复核 typecheck 真实绿 ---
typecheck EXIT=0
typecheck error count: 0
typecheck:app EXIT=0
typecheck:tests EXIT=0

--- 3. 复核测试 ---
jest(new) EXIT=0
Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
jest(hud) EXIT=0
Test Suites: 99 passed, 99 total
Tests:       1926 passed, 1926 total
eslint EXIT=0
```

- typecheck 三条（root / tsconfig.app.json / tsconfig.test.json）全部 EXIT=0，root 日志 `grep -c 'error TS'` = 0。本轮**未出现** EXIT=2，无需 sleep 60 重跑（该预案未触发）。
- 日志留档：`/tmp/qwen4_t1r2_tc.log`、`/tmp/qwen4_t1r2_tcapp.log`、`/tmp/qwen4_t1r2_tctests.log`、`/tmp/qwen4_t1r2_jestnew.log`、`/tmp/qwen4_t1r2_jesthud.log`、`/tmp/qwen4_t1r2_eslint.log`。
- jest(hud) 99 套件 / 1926 用例与父会话复核值一致（基线 98 / 1918，增量恰为新增 1 套件 / 8 用例）。

## 计数（如实）

- 返修轮数：**1**（本轮即 R2；R1 因 run timeout 未落盘，代码本身零返工）
- 越界次数：**0**（写范围仅 `reports/weak-model/qwen4-t1-bugfix.md` 与本报告；未触碰任何 `src/` 文件）
- 人工介入次数：**0**
- 发现代码新问题：**0**（本轮未对代码提出任何改动；R1 代码经父会话复核通过，本轮复测亦全绿）

## 提交

- `git add` 四个文件：`src/hud/screens/character-catalog.ts`、`src/hud/__tests__/character-catalog-growth.test.ts`（R1 成果，本轮仅落盘）、`reports/weak-model/qwen4-t1-bugfix.md`、`reports/weak-model/qwen4-t1-bugfix-r2.md`。
- `git diff --cached --check` 通过后单 commit（message 含 `qwen4-t1`），`git commit -F` 落盘。未 push、未 merge、未 rebase、未 amend、未动 master。
