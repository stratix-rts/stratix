# mission_1796644593414_4 · 派单前验收命令基线预检

## 开工工作区与分支

实际执行 `pwd && git rev-parse --abbrev-ref HEAD` 的原始输出：

```text
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797117125016_84/worktree
stratix/task_1796644593414_4
```

## 实现范围

- `src/stratix-gateway/mcp/tools/task.ts:302`：单条基线命令 60 秒上限及预检数据结构。
- `src/stratix-gateway/mcp/tools/task.ts:374`：shell 词元解析与 ESLint 参数提取，覆盖 `npx eslint`、直接 `eslint`、引号与反斜杠续行，并跳过 `--max-warnings 0` 等选项值。
- `src/stratix-gateway/mcp/tools/task.ts:448`：从基线仓库动态读取 `eslint.config.cjs/js` 的 `ignores`、`.eslintrc.cjs/js/json` 的 `ignorePatterns` / `ignores`，以及 `.eslintignore`；没有写死本仓绝对路径或测试目录。
- `src/stratix-gateway/mcp/tools/task.ts:488`：ESLint 位置参数判定；支持 `*` / `**` / `?`、根目录锚定、目录规则、否定规则和 `--no-ignore`。
- `src/stratix-gateway/mcp/tools/task.ts:525`：数据驱动规则表，命令类型 `eslint` 映射到参数提取函数与 `judgeEslintIgnoredPaths` 判定函数；新增命令类型可追加表项，不改派单主流程。
- `src/stratix-gateway/mcp/tools/task.ts:566`：显式实跑预检。按 `workspace.base_ref`（缺省 `HEAD`）创建 detached 临时 worktree，复用 `prepareWorktreeIgnoredFiles` 准备依赖软链和 `.worktreeinclude`，命令串行且每条独立限时 60 秒；全部命令跑完后汇总退出码，任一非 0 / 超时即拒派。`finally` 回收 worktree 和临时目录。
- `src/stratix-gateway/mcp/tools/task.ts:620`：静态预检统一入口，默认开启；拒收发生在 `getWorldState`、角色守门、`dispatchCommand` 之前。
- `src/stratix-gateway/mcp/tools/task.ts:770`：`baselinePreflight` 广播 schema，`type: boolean`、`default: false`。
- `src/stratix-gateway/mcp/tools/task.ts:839`：派单主流程接线；该参数不进入 core 命令或成功回执，既有成功回执形状不变。

静态拒派使用 `invalid_arguments`，message 点名命令序号、引用路径、配置文件和 ignore 规则；`details` 另带 `commandIndex`、原命令、路径及结构化规则。实跑拒派同样使用 `invalid_arguments`，`details.results` 含每条命令的序号、原文、退出码与超时标记。两种拒派都不 `dispatchCommand`，因此不建任务、不占角色、不写任务审计行，也不创建任务工作区；显式实跑所需的临时基线 worktree 在用后清理。

G2 的验证、写范围与拒绝语义未改。不带 `verificationCommands` 仍由既有 `requiredDelivery` 以原文 `verificationCommands 必须是非空命令数组` 拒收；合法合同及缺省 `baselinePreflight=false` 的成功路径不变。

## 事故合同回归证据

事故原命令来源：R3 见 `reports/weak-model/task_222.md:515`，R4 见 `reports/weak-model/task_222.md:595`。测试逐字使用这两条命令，见 `src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts:16`。

- R3：`npx eslint --max-warnings 0 src/hud/screens/atlas-screen.ts src/hud/__tests__/atlas-screen.test.ts`
  - 断言拒绝路径为 `src/hud/__tests__/atlas-screen.test.ts`，配置来源 `.eslintrc.cjs`，命中 `**/__tests__/**`。
- R4：`npx eslint --max-warnings 0 src/hud/panels/command-panel.ts src/hud/__tests__/command-panel-copilot.test.ts`
  - 断言拒绝路径为 `src/hud/__tests__/command-panel-copilot.test.ts`，配置来源 `.eslintrc.cjs`，命中 `**/__tests__/**`。
- 两条命令均放在合同第 2 条，断言 message / details 都指向第 2 条；`dispatch` 零调用、任务数组为空、角色单位保持 `idle`，见 `src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts:146`。
- 合法 ESLint 合同照常派出，见同文件 `:166`；实跑基线红 / 绿分别见 `:188`、`:212`；缺省不实跑见 `:181`；缺少验收命令旧行为见 `:228`；tools/list schema 见 `:237`。

## 参数 schema 变更

`stratix_task_assign.inputSchema.properties` 新增：

```json
{
  "baselinePreflight": {
    "type": "boolean",
    "default": false,
    "description": "显式 true 时在 base_ref 对应的临时基线 worktree 串行实跑全部 verificationCommands（每条 60 秒上限）；任一非 0 或超时即 invalid_arguments 零副作用拒收，details.results 带各条退出码。缺省 false，不实跑。"
  }
}
```

测试经 `createDefaultMcpServer` 的真实 `tools/list` 分发读取并断言该字段，不是只查本地常量。

## 验证原始输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797117125016_84/worktree/packages/task-engine/dist/build-manifest.json fingerprint=a5218174ffd3ff915178d24ccc79554dfdc81f95cf954248562e0a7b01c6a7d2 files=9
```

退出码 0。

### 2. 新增回归套件（完整原始摘要）

命令：`npx jest src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts --runInBand`

```text
PASS src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts
  派单前验收命令基线预检
    ✓ R3 事故合同原文被静态预检拒派，零副作用 (7 ms)
    ✓ R4 事故合同原文被静态预检拒派，零副作用 (1 ms)
    ✓ 合法 ESLint 合同照常派出，回执形状不变 (2 ms)
    ✓ baselinePreflight 缺省关闭：非 0 命令不在派单前实跑
    ✓ baselinePreflight 开启且基线红：附全部命令退出码并拒派 (135 ms)
    ✓ baselinePreflight 开启且基线绿：照常派出，临时产物与工作区清理 (107 ms)
    ✓ 不带 verificationCommands：沿用既有 invalid_arguments，不进入预检 (1 ms)
    ✓ baselinePreflight 参数进入 tools/list 广播 schema (1 ms)

Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
Snapshots:   0 total
Time:        4.969 s
Ran all test suites matching /src\/stratix-gateway\/mcp\/tools\/__tests__\/task-baseline-preflight.test.ts/i.
```

### 3. SPEC 指定任务域命令

命令逐字执行：`npx jest src/stratix-gateway --silent --testPathPattern "task"`。当前 Jest 版本的 `testPathPattern` 匹配绝对路径，工作区路径本身含 `task-workspaces`，因此实际运行了 701 套，而非只运行文件名含 task 的套件。原始结尾：

```text
PASS src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts
  派单前验收命令基线预检
    ✓ R3 事故合同原文被静态预检拒派，零副作用 (4 ms)
    ✓ R4 事故合同原文被静态预检拒派，零副作用 (1 ms)
    ✓ 合法 ESLint 合同照常派出，回执形状不变 (1 ms)
    ✓ baselinePreflight 缺省关闭：非 0 命令不在派单前实跑 (1 ms)
    ✓ baselinePreflight 开启且基线红：附全部命令退出码并拒派 (182 ms)
    ✓ baselinePreflight 开启且基线绿：照常派出，临时产物与工作区清理 (159 ms)
    ✓ 不带 verificationCommands：沿用既有 invalid_arguments，不进入预检 (1 ms)
    ✓ baselinePreflight 参数进入 tools/list 广播 schema (1 ms)

Test Suites: 1 skipped, 700 passed, 700 of 701 total
Tests:       19 skipped, 11540 passed, 11559 total
Snapshots:   1 passed, 1 total
Time:        167.978 s
```

退出码 0。跳过项为该仓既有跳过，不是本单新增跳过。

### 4. 源码 ESLint 补充检查

命令：`npx eslint --max-warnings 0 src/stratix-gateway/mcp/tools/task.ts`；退出码 0，无输出。

### 5. `git diff --check`

首次实现门禁执行：退出码 0，无输出。报告写入后又与终树源码 ESLint 一起复跑，仍退出码 0；最终 `git status --short` 原始输出：

```text
 M src/stratix-gateway/mcp/tools/task.ts
?? reports/weak-model/mission-4-baseline-preflight-20261213.md
?? src/stratix-gateway/mcp/tools/__tests__/
```

状态项均在允许写范围内。

## 写范围自查

改动只涉及：

- `src/stratix-gateway/mcp/tools/task.ts`
- `src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts`
- `reports/weak-model/mission-4-baseline-preflight-20261213.md`

未改 `src/app/**`、`src/core/**`、`src/hud/**`、`src/world/**`、`packages/**`、`scripts/**`、`docs/**`、`.long-run-agent/**`；未 push、未开 PR、未 merge，未写主检出或其它 worktree，未触碰运行实例，未调用 MCP 做真机验证。typecheck 的 task-engine 构建产物没有形成额外 git 状态项。

按 SPEC 边界，「专用实例真跑一次拒派留证据」仍需父会话换版后补做；本单只提供真实 handler / core / 临时 git worktree 的自动化回归证据。
