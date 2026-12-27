# 环境预检 R2：复合命令逐段探测

## 开工工作区与分支

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797136462659_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797136462659_4
```

任务号：`task_1797136462659_4`。全部改动仅落在上述 worktree；未 push、未开 PR、未 merge，未写主检出，未接触运行实例或调用 MCP。

## 切分状态机与实现映射

- 手写状态机：`src/stratix-gateway/mcp/tools/task.ts:500` 的 `splitVerificationCommand` 逐字符扫描，只识别引号外的 `&&`、`;`、`||`；单引号内只认闭合单引号，双引号内只认未转义的闭合双引号，引号外反斜杠跳过下一字符，因此引号内与转义后的操作符均不切段。未引入第三方依赖。
- 解析失败：每段携带 `parseable`；未闭合引号或末尾悬空转义标记为不可解析。空段、连续操作符和不可解析段在 `src/stratix-gateway/mcp/tools/task.ts:727-735` 走既有 `unsupported_shell_form` skipped 留痕，不崩溃、不误拒。
- 段级调度：`src/stratix-gateway/mcp/tools/task.ts:715` 将每条命令展开为带 `commandIndex`、`segmentIndex`、`compound` 的段，段间串行复用 R1 的首词 PATH 检查与 Python `-m` 可导入性探测。普通 PATH 检查仍同步执行；只有真实模块子进程产生异步让点。
- 预算不变：单段模块探测上限 10 秒、全批总计 30 秒；`src/stratix-gateway/mcp/tools/task.ts:677` 仍取单段上限与总剩余预算的较小值。超预算、子进程超时、非预期退出、同步异常及 PATH 探测异常均只记 skipped 并放行。
- 段级拒收：`src/stratix-gateway/mcp/tools/task.ts:647` 在确认首词或模块缺失时抛 `invalid_arguments`。复合命令 message 点名「第几条命令第几段」与缺失物；details 保留 `reason=verification_environment_unavailable`、`commandIndex`、`missing`，新增 1 起的 `segmentIndex`。
- 单命令兼容：有效单命令的 PATH/模块判定、message、hint、skipped 文案、零副作用和受理回执保持 R1；按 R2 结构化要求，单命令 details 同样新增 `segmentIndex: 1`。回执不增加环境预检字段，`verification_commands` 保留原命令字符串。
- 工具说明已同步：`src/stratix-gateway/mcp/tools/task.ts:1079`。

## 用例证据

测试文件：`src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts`。

- `:136` 事故形态三段 `&&` 链：第一段真实探测 `json.tool`，中间段缺失模块被拒，message 精确包含「第 1 条验收命令第 2 段环境不可行」，details 为 `commandIndex: 1 / segmentIndex: 2 / missing: <缺失模块>`，且零派单、零任务、角色保持 idle。
- `:155` `;` 与 `||` 链第三段首词缺失：逐段 PATH 检查，点名第三段并零副作用拒派。
- `:171` 单双引号中的 `&&` 不切，引号外 `&&` 正常切成两段；无 skipped、无误拒。
- `:182` 转义后的 `&&` 不切；R1 分词器对转义后字面操作符的既有未支持判定保持为单段 skipped，不派生伪段、不误拒。
- `:194` `&&`、`;`、`||` 四段全部可行，两个 Python 模块逐段真实探测；原复合命令进入回执，回执无新增预检字段。
- `:209` 连续操作符产生四个空段，逐段 skipped，正常受理且不启动模块子进程。
- `:222` 第二段未闭合引号只记 skipped，不把引号前文本误报为缺失首词。
- `:101`、`:119`、`:234`、`:261-320` 继续钉住 R1 单命令拒收、回执形状、超时/异常/环境变量前缀/总预算的 fail-open 语义；既有 details 精确断言仅按合同增加 `segmentIndex`。

最终代码定向测试与派单在途竞态回归原始输出：

```text
PASS src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts
  派单前验收命令环境预检
    ✓ 首词解释器不存在：点名命令序号与缺失物，拒派且零副作用 (5 ms)
    ✓ Python -m 模块不可导入：拒派且 details 形状精确 (22 ms)
    ✓ 事故三段链：中间段 Python -m 模块缺失，点名段序号且零副作用 (40 ms)
    ✓ 复合命令后续段首词缺失：逐段 PATH 检查并点名第三段 (1 ms)
    ✓ 单双引号内的 && 不切段，引号外的 && 正常切段 (2 ms)
    ✓ 转义后的 && 不切段，未支持字面操作符按单段 skipped 放行 (1 ms)
    ✓ &&、;、|| 各段可行：原命令进入回执，模块逐段探测 (49 ms)
    ✓ 空段与连续操作符：逐段记 skipped，不崩溃也不误拒 (1 ms)
    ✓ 未闭合引号：该段解析失败记 skipped，不把后续文本误报成缺失首词 (1 ms)
    ✓ 环境可行：受理回执与派单命令保持原形状 (25 ms)
    ✓ 模块探测子进程超时：记 skipped 并放行，不误杀 (1 ms)
    ✓ 模块探测同步异常：记 skipped 并放行
    ✓ 环境变量前缀属于未支持 shell 形态：跳过而不把赋值误报成缺失解释器 (1 ms)
    ✓ 总预算耗尽：记 skipped 并放行，回执不增加预检字段 (1 ms)

PASS src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts
  stratix_mission_cancel × 派单在途占位（task_1797043642850_4 竞态窗口封堵）
    ✓ ① 钉住判据：在途占位 ⇒ 释放口必拒（零派发）；解除后同一编组照常放行（结清语义不放宽） (3 ms)
    ✓ ② 真实并发：assign 在幂等回查挂起时 cancel 必拒（零派发）；assign 落地、挂载收尾后释放口照常放行 (2 ms)
    ✓ ③ 回归：不带幂等键的派单路径一字不动 —— 照常落账，物化后释放口照旧挡门 (1 ms)

Test Suites: 2 passed, 2 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        3.3 s
Ran all test suites matching /src\/stratix-gateway\/mcp\/tools\/__tests__\/task-verification-environment-preflight.test.ts|src\/stratix-gateway\/mcp\/__tests__\/mission-release-port-race.test.ts/i.
```

## 验证输出

以下均在任务 worktree 内对最终代码亲跑，退出码均为 0。

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797136462659_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

构建产物未进入 git diff。

### 2. `npx jest --silent`（全量）

最终代码对应的全量运行退出码 0，原始输出末尾汇总：

```text
Test Suites: 1 skipped, 707 passed, 707 of 708 total
Tests:       19 skipped, 11617 passed, 11636 total
Snapshots:   1 passed, 1 total
Time:        109.129 s, estimated 159 s
```

### 3. `git diff --check`

退出码 0，原始输出为空（无空白错误）。

## 写范围自查

最终改动仅为：

- `src/stratix-gateway/mcp/tools/task.ts`
- `src/stratix-gateway/mcp/tools/__tests__/task-verification-environment-preflight.test.ts`
- `reports/weak-model/mission-env-preflight-r2-20261213.md`

未改动任何禁止目录或文件。真机复合探针按合同由父会话换版后补做，本报告不伪造真机证据，当前状态：**待补**。
