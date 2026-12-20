# 合同↔验收一致性预检 R3 收口报告（cherry-pick 2e6b899c + EOF 空行修正）

- 任务：task_1797737758559_13
- 编组：mission_1797737727522_21
- 角色：试墨（mcode 通道）
- 基线：master = `791aaae0`（"Merge stratix/task_1797736752149_1: worktree 依赖缺席告知面 R3 落地"）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797737758559_13/worktree`
- 分支：`stratix/task_1797737758559_13`
- 工具链：node `v23.11.1`（mise 钉版）、npm `10.9.2`

> 本轮是**收口轮**，不重做 R2 的实现。R2（`task_1797736881270_8`，commit `2e6b899c`）
> 的实现部分全部完成，唯一死因是**交付审计** `git diff --check` 报
> `reports/ops/contract-acceptance-precheck/demo-output.txt:232: new blank line at EOF`。
> 本轮做三件事：cherry-pick 落地、删掉那个 EOF 空行、复跑验证并留证据。

---

## 1. cherry-pick 落地（零冲突、零适配改动）

```text
$ git cherry-pick -x 2e6b899c
[stratix/task_1797737758559_13 8762c70e] feat(dispatch): 派单前合同↔验收一致性预检（cherry-pick 386f2288 收口 + 三实证例演示）
 12 files changed, 2723 insertions(+), 1 deletion(-)
=== exit=0 ===
$ git diff --name-only --diff-filter=U
（空 —— 无冲突、无未合并路径）
```

**为什么零冲突**：`2e6b899c` 的父提交是 `fa5d7f6b`；本 worktree 的基线 HEAD 是 `791aaae0`
（`791aaae0` 是 `fa5d7f6b` 的子提交）。基线漂移 `fa5d7f6b → 791aaae0` 只碰了 7 个文件
（`docs/TASK-WORKSPACE-LIFECYCLE.md`、`reports/weak-model/task_1797736752149_1.md`、
`src/app/__tests__/task-workspace-engine-link.test.ts`、`src/app/__tests__/task-workspace-lifecycle.test.ts`、
`src/app/services/task-service.ts`、`src/app/services/task-workspace-lifecycle-node.ts`、
`src/app/services/task-workspace-lifecycle.ts`），
**与本次 cherry-pick 的 12 个文件零重叠** ⇒ 零冲突、**零适配改动**（未改一行以适配）。

cherry-pick 落地内容（12 个文件）：

| 文件 | 性质 |
| --- | --- |
| `src/stratix-gateway/mcp/tools/contract-consistency.ts` | 判据本体（686 行，纯判定层 + 注入式仓视图） |
| `src/stratix-gateway/mcp/tools/task.ts` | 受理接线（仓视图注入 / 开关 / 回执留痕） |
| `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` | 守卫：纯函数层 18 例 |
| `src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts` | 守卫：受理面 5 例 |
| `docs/MCP-SPEC.md` | v1.83 口径注记 + `autoExtendAllowedPaths` 入参 + 回执键 |
| `reports/ops/contract-acceptance-precheck.md` | 三实证例演示（408 行） |
| `reports/ops/contract-acceptance-precheck/` | 真实合同留档 / 演示脚本 / 实录 / 两条自验实录 |
| `reports/weak-model/task_1797736881270_8.md` | R2 自报（随 cherry-pick 一并落地） |

## 2. 唯一改动：删掉 demo-output.txt 的 EOF 空行

```text
$ git diff --stat
 reports/ops/contract-acceptance-precheck/demo-output.txt | 1 -
 1 file changed, 1 deletion(-)
$ git diff
@@ -229,4 +229,3 @@
 ══════════════════════════════════════════════════════════════════════════════
   uncovered=0  suggested=0  forbidden=0
   ⇒ 零差集：回执不带 contract_acceptance_consistency 键（形状与旧版逐字不变）
-
```

- 文件行数：**232 → 231**；尾部字节从 `…逐字不变）\n\n` 变为 `…逐字不变）\n`（**单换行收尾**）。
- **其余内容逐字未改**（`1 file changed, 1 deletion(-)`，无新增行、无其它行被触碰）。
- 这条改动就是 `git diff --check` 报的 `new blank line at EOF` 的正解
  —— git 判的是「新增行是空行且在文件末尾」。

### 2.1 一处如实说明（未擅自改脚本）

`reports/ops/contract-acceptance-precheck/demo-precheck.ts` 的**最后一句**是
`console.log('');`（第 210 行），它本身就产出那个尾部空行。本轮**按 SPEC §2.2 的字面范围**
只修正**录制成档** `demo-output.txt`（"删掉 demo-output.txt 的 EOF 空行（其余内容零改动）"），
**没有改演示脚本** —— SPEC 未要求改脚本，按"最小变更"也不该顺手改。

后果（**已知的、不掩盖的**）：若他人原地重跑 `npx tsx reports/ops/contract-acceptance-precheck/demo-precheck.ts`，
会重新产出同一个尾部空行。两条路可选：(a) 重跑后再做一次去尾处理（`perl -0pi -e 's/\n+\z/\n/' <file>`）；(b) 删掉脚本第 210 行的 `console.log('')`。**本轮按 SPEC 不选**（不越界改脚本），
仅在此登记，供下一轮按需处置。

## 3. 自验实录（HEARTBEAT 包裹，Node 钉版 v23.11.1）

机器可读实录：
- `reports/ops/contract-acceptance-precheck/jest-targeted-r3.txt`（422 行）
- `reports/ops/contract-acceptance-precheck/tsc-build-backend-r3.txt`
- `reports/ops/contract-acceptance-precheck/diff-check-r3.txt`

### 3.1 依赖与 packages dist（SPEC 明令前置）

本 worktree 的 `node_modules` 已就位（724 个顶层条目，`require.resolve('jest/package.json')`
解析到 `/home/hotjp/Work/stratix-autopilot/node_modules/jest/package.json`），故未再整目录拷贝。

```text
HEARTBEAT build-packages start
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:task-engine
[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=c3d7b993… files=29
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:contracts
（packages/contracts/dist: cjs esm）
HEARTBEAT build-packages done
$ git status --short
（仅本轮的 demo-output.txt —— dist/ 命中根 .gitignore，不进 diff）
```

### 3.2 SPEC §3 原命令：jest

```text
HEARTBEAT jest-targeted start
v23.11.1
COMMAND: npx jest --silent --testPathPattern "task-baseline-preflight|task-contract-consistency|task-deliverable-scope|mcp/__tests__/task"
Test Suites: 12 passed, 12 total
Tests:       352 passed, 352 total
Snapshots:   0 total
JEST_EXIT=0
HEARTBEAT jest-targeted done
```

**0 失败**。12 个套件全 PASS，本单带来的两个新守卫都在内：
`mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts`（纯函数层 18 例）与
`mcp/__tests__/task-contract-acceptance-consistency.test.ts`（受理面 5 例）。

### 3.3 SPEC §3 原命令：tsc

```text
HEARTBEAT tsc-backend start
v23.11.1
COMMAND: npx tsc -p tsconfig.build-backend.json --noEmit
（无输出）
TSC_EXIT=0
HEARTBEAT tsc-backend done
```

**0 错**。

### 3.4 SPEC §3 原命令：交付审计

```text
HEARTBEAT diff-check start
COMMAND: git diff --check master..HEAD
（无输出）
DIFF_CHECK_EXIT=0
HEARTBEAT diff-check done
```

**0 输出** —— R2 的死因已归零。

### 3.5 规格外补充自验

- `npm run typecheck:tests` ⇒ `TC_TESTS_EXIT=0`：证明本单**新增的两个测试文件**也受类型门禁管着
  （仓内脚本自带 `--max-old-space-size=6144`，直跑 `tsc -p tsconfig.test.json` 会 OOM）。
- `npx eslint` 只跑本单改动的 4 个文件：
  - `contract-consistency.ts` ⇒ **零告警**；
  - 两个测试文件 ⇒ 被 eslint 配置的 ignore 规则排除（`File ignored because of a matching ignore pattern`）；
  - `task.ts` ⇒ 20 条 `import/order` **存量**错误（详见下）。

**20 条 `import/order` 是存量，不是本次引入** —— 证据链：

1. 本轮 cherry-pick 对 `task.ts` 的导入区改动**只有 3 行**：
   `readFileSync`（并入第 118 行的 `from 'fs'` 那条）+ 两条类型导入
   `type ContractAcceptanceGap` / `type ContractAcceptanceRepoView`（并入第 253–268 行的
   `from './contract-consistency'` 块）。
2. eslint 报的 20 条**行号**为 125 / 136 / 140 / 141 / 142 / 143 / 147 / 148 / 149(×2) / 150(×2) / 155 /
   210 / 220 / 222 / 226 / 227 / 230 / 242 —— **没有一条落在 118 或 253–275**。
   两条新类型导入所在的 `./contract-consistency` 块相对 `./contract-mismatch-audit`（第 269 行）
   字母序正确，**未产生新的顺序告警**。
3. 基线 `791aaae0` 的 `task.ts` 与 R2 当时比对的基线 `fa5d7f6b` **逐字相同**
   （`git diff --name-only fa5d7f6b 791aaae0 -- src/stratix-gateway/mcp/tools/task.ts` 为空）
   ⇒ R2 记录的"基线 20 条、同行号"结论**直接适用于本轮基线**。

⇒ **cherry-pick 引入 0 条新 lint 错误**。基线本身的这 20 条是存量问题，**本轮不越界修**
（`task.ts` 在合同允许清单内，但"最小变更"要求不顺手重构无关的导入顺序）。

### 3.6 最终卫生

```text
$ git diff --check master..HEAD
（无输出）
$ git diff --name-only master..HEAD | grep -E '^(package.json|vendor/|packages/|src/stratix-gateway/service/)'
（空 —— 禁改路径一个没碰）
```

## 4. 交付

| 提交 | 内容 |
| --- | --- |
| `8762c70e` | cherry-pick 2e6b899c（零冲突；带 `(cherry picked from commit 2e6b899c…)` trailer） |
| `0384d48d` | 删 EOF 空行（1 file changed, 1 deletion(-)） |
| （本轮） | R3 证据三件 + 本报告 + `reports/weak-model/task_1797737758559_13.md` |

**未 push、未开 PR、未 merge、未写主检出**（`/home/hotjp/Work/stratix` 只被读，未写入）。

mcode 收工。
