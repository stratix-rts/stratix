# 验收命令环境预检：解释器/模块缺失 assign 即拒（零副作用）

## 开工工作区与分支

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797135399228_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797135399228_1
```

任务号：`task_1797135399228_1`。全部改动仅落在上述 worktree；未 push、未开 PR、未 merge，未接触运行实例或调用 MCP。

## 探测规则与预算

- 执行点：`src/stratix-gateway/mcp/tools/task.ts:979` 在既有 ESLint 静态预检之后、基线实跑之前逐条探测；真正派单命令直到 `src/stratix-gateway/mcp/tools/task.ts:1506` 才发出，因此拒收路径不建任务、不建工作区、不占角色。普通命令的 PATH 检查不新增异步让点，保留幂等在途挂载的既有竞态边界。
- 首词 PATH 探测：`src/stratix-gateway/mcp/tools/task.ts:530` 按 PATH 逐项目录检查普通文件与执行权限；带路径分隔符时检查对应文件。确认找不到才拒。
- `-m` 识别：`src/stratix-gateway/mcp/tools/task.ts:552` 识别 Python 解释器的 `-m <模块>`；`src/stratix-gateway/mcp/tools/task.ts:559` 用该解释器执行 `importlib.util.find_spec`，模块明确不存在时以专用退出码回报。
- 预算：单个子进程 10 秒、全批总计 30 秒，常量见 `src/stratix-gateway/mcp/tools/task.ts:493-494`；实际子进程 timeout 取单命令上限与总剩余预算的较小值，见 `src/stratix-gateway/mcp/tools/task.ts:617-631`。
- fail-open 边界：超预算、子进程超时、非预期退出、同步异常、PATH 探测异常及未支持的 shell 形态均只写 `skipped` 服务端日志并放行；带环境变量前缀或 shell 运算符的命令不误当普通首词命令拒绝。
- 确认不可行：`src/stratix-gateway/mcp/tools/task.ts:592` 抛 `invalid_arguments`，message 点名命令序号和缺失物；details 精确为 `reason=verification_environment_unavailable`、`commandIndex`（1 起）、`missing`。
- 环境可行或跳过时没有新增回执字段，派单命令的 delivery 形状也不变。

## 用例证据

新增 `src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts`：

- `:101` 缺失解释器拒派，验证命令序号、missing、精确 details 与零副作用。
- `:118` Python `-m` 模块缺失拒派，验证精确 details 与零副作用。
- `:134` 可行命令受理，钉住顶层回执键、workspace 键和派单 delivery 形状。
- `:161` 子进程超时记 `skipped` 放行，并断言子进程 timeout 为 10000ms。
- `:180` 探测同步异常记 `skipped` 放行。
- `:193` 环境变量前缀按未支持 shell 形态跳过，不误报缺失解释器。
- `:205` 总预算耗尽记 `skipped` 放行，回执不增加预检字段。

最终定向与首轮全量暴露的竞态回归复测原始输出：

```text
PASS src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts
  stratix_mission_cancel × 派单在途占位（task_1797043642850_4 竞态窗口封堵）
    ✓ ① 钉住判据：在途占位 ⇒ 释放口必拒（零派发）；解除后同一编组照常放行（结清语义不放宽） (5 ms)
    ✓ ② 真实并发：assign 在幂等回查挂起时 cancel 必拒（零派发）；assign 落地、挂载收尾后释放口照常放行 (4 ms)
    ✓ ③ 回归：不带幂等键的派单路径一字不动 —— 照常落账，物化后释放口照旧挡门 (1 ms)

PASS src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts
  派单前验收命令环境预检
    ✓ 首词解释器不存在：点名命令序号与缺失物，拒派且零副作用 (2 ms)
    ✓ Python -m 模块不可导入：拒派且 details 形状精确 (23 ms)
    ✓ 环境可行：受理回执与派单命令保持原形状 (22 ms)
    ✓ 模块探测子进程超时：记 skipped 并放行，不误杀 (1 ms)
    ✓ 模块探测同步异常：记 skipped 并放行 (1 ms)
    ✓ 环境变量前缀属于未支持 shell 形态：跳过而不把赋值误报成缺失解释器 (1 ms)
    ✓ 总预算耗尽：记 skipped 并放行，回执不增加预检字段 (1 ms)

Test Suites: 2 passed, 2 total
Tests:       10 passed, 10 total
Snapshots:   0 total
Time:        3.18 s
Ran all test suites matching /src\/stratix-gateway\/mcp\/__tests__\/mission-release-port-race.test.ts|src\/stratix-gateway\/mcp\/tools\/__tests__\/task-verification-environment-preflight.test.ts/i.
```

既有同族预检回归：3 个套件、26 条测试全部通过（baseline / scope consistency / credential）。首轮全量曾暴露普通命令新增异步让点导致的 `mission-release-port-race` 时序回归；已改为普通 PATH 检查同步、仅 Python 子进程异步，原失败套件复测通过，最终全量结果见下。

## 验证输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797135399228_1/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

退出码 0。上述构建产物未进入 git diff。

### 2. `npx jest --silent`（全量）

最终代码对应的完整运行退出码 0。原始输出末尾汇总：

```text
Test Suites: 1 skipped, 707 passed, 707 of 708 total
Tests:       19 skipped, 11610 passed, 11629 total
Snapshots:   1 passed, 1 total
Time:        108.025 s, estimated 161 s
```

### 3. `git diff --check`

退出码 0，原始输出为空（无空白错误）。最终 `git status --short` 仅显示本报告及上述两个允许范围内的源码/测试文件。

## 写范围自查

允许范围内的改动：

- `src/stratix-gateway/mcp/tools/task.ts`
- `src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts`
- `reports/weak-model/mission-env-preflight-20261213.md`

未改动禁止目录或文件；未写主检出。真机探针留证按合同由父会话换版后补做，本报告不伪造真机证据，当前状态：**待补**。
