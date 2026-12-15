# baseline-preflight-default-fast（基线预检缺省开快速档）交付报告

- 任务号：task_1797363153441_28 · 编组：mission_1797349682683_64 · R3 · dsh（试锋）
- 分支：autopilot/baseline-preflight-fast-r3 · base=master（d8bc1dab 方向，开工时工作区 tip=321571f3，即 steer-race-queue-r4 合并后的 master 线头）
- 开工实测：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797363153441_28/worktree`；`git rev-parse --abbrev-ref HEAD` = `autopilot/baseline-preflight-fast-r3`

## 交付内容（本单只做这一件事）

1. **枚举化 + 缺省 fast**（`src/stratix-gateway/mcp/tools/task.ts`）
   - `baselinePreflight` 从 boolean（缺省 false）改为字符串枚举 `fast | all | off`，缺省 `fast`。
     词表常量 `BASELINE_PREFLIGHT_MODES`，缺省常量 `DEFAULT_BASELINE_PREFLIGHT_MODE = 'fast'`。
   - handler 读取改 `optionalEnum(args, 'baselinePreflight', BASELINE_PREFLIGHT_MODES) ?? 'fast'`
     —— true/false 旧拼写按未知值 `invalid_arguments` 拒收，不做静默兼容（键名逐字纪律同样适用于取值）。
   - 运行期 schema 门（`enum: ["fast","all","off"]`）先于 handler 拒收旧拼写：两条路径同一把尺。
2. **快速档确定性前缀表**（模块常量 `FAST_BASELINE_COMMAND_PREFIXES` + 导出纯函数 `isFastBaselineCommand`）
   - 表项五条：`npm run typecheck` / `tsc` / `npx tsc` / `npx eslint` / `eslint`。
   - 判定口径：trim 后「整词前缀」——命令整段等于表项，或表项后紧跟空白（空格/制表）。
     `npm run typecheck:clean`、`tsclint` 这类只共享前缀字符的**不算**（脚本名词表开放，
     秒级无法静态担保）；jest / `npm test` / build 一律不算；复合命令整段参与匹配，判不了不算。
   - 前缀表与判定函数在测试里逐项钉住（正例 10 条 + 反例 12 条）。
3. **三档语义接线**（`preflightVerificationCommands`）
   - `off`：完全不跑（旧 boolean=false 语义，回退口径）。
   - `all`：全部命令进基线 worktree 实跑（旧 boolean=true 语义，长套件场景显式选它）。
   - `fast`：只把前缀表判中的命令送进 `runBaselinePreflight`，其余跳过（不实跑、不算失败、
     不进 `details.results`）；被跳过命令派单后仍由 G2 交付门禁在任务 worktree 真实执行 —— 预检跳过 ≠ 验收放水。
   - `runBaselinePreflight` 的 60 秒限时（`BASELINE_COMMAND_TIMEOUT_MS`）与拒派回执形状
     （`invalid_arguments` + `details.reason=baseline_verification_failed` / `baseline_preflight_unavailable`）逐字未动。
4. **三处同步登记**
   - tools/list 广播 schema：`type: 'string' + enum + default 'fast'`（经方言层自动驼峰，值是字符串不改键）。
   - 工具 description 与 schema description 同步三档语义 + 60 秒口径 + 旧拼写拒收。
   - `docs/MCP-SPEC.md`：§2.2 增补「基线预检 baselinePreflight」专段 + inputSchema 登记；
     §5.5 演进记录新增 v1.67 行（只加不删）；文档头部 Spec 版本 v1.66 → v1.67。

## 测试（`src/stratix-gateway/mcp/tools/__tests__/task-baseline-preflight.test.ts`，36 例）

- 旧「缺省关闭」各例改写：缺省 fast 下 jest 类命令（`node -e "process.exit(9)"`）不被预跑、零副作用照常派单。
- 新增：fast 档对 typecheck 类命令实跑且基线红拒派（附各条退出码 details.results，逐项断言）；
  fast 档基线绿照常派出且临时 worktree 清理；all 档 jest 类命令也预跑（红拒派 / 绿派出+产物清理）；
  off 档完全不跑（快速档红命令也放行）；true/false 旧拼写 handler 与 schema 门双层拒收；
  前缀表整词边界钉住（`npm run typecheck:clean` / `tsclint` 不算）。
- 单测不跑真 jest / 真 eslint：红绿用 `node -e` 与 PATH 前置的伪 `tsc`（exit 7）/ `eslint`（exit 0）
  sh 脚本伪造，仅本测试文件生命周期内生效。

## 连带修正（必要最小）

`src/stratix-gateway/mcp/__tests__/task.test.ts` 的「G1 合法合同完整落入 core 快照与回执」：
该用例合同含 `npm run typecheck`，缺省 fast 会在**真实仓库 cwd** 起临时基线 worktree 实跑
（本机仓库 .git 在只读挂载下 `git worktree add` 失败）。用例钉的是合同落库形状、不涉预检语义，
显式 `baselinePreflight: 'off'` 聚焦用例本体。全仓仅此一处混用，无其它连带。

## 取舍

- **fast 的命令白名单是确定性的，不是时间测量的**：只认五条前缀，宁漏勿滥——误把长命令当快速档
  会让普通派单凭空挂 60 秒 + 误拒；漏判只损失一次预检保护，G2 门禁仍兜底。
- **不做 true/false 静默兼容**：SPEC §5.1 的键名逐字纪律延伸到取值；静默映射会让「旧布尔语义」
  与「新枚举语义」在日志与审计里无法区分。
- **不扩范围**：不改方言层、投影层、60 秒限时、拒派回执形状；不新增错误码。

## 实测

- `npm run typecheck`：0 错（连 packages/task-engine 构建）。
- `npx jest src/stratix-gateway --silent --maxWorkers=1`：**129 套件 / 1702 用例全过，0 挂**。
- 目标文件单跑：task-baseline-preflight.test.ts 36/36 绿。
- 注：全量父会话合并前的全仓 jest 未在本通道跑（按任务约定由父会话合并前另跑）。

## 完成标准对照

- ① 缺省 fast 生效：不带参数的普通派单（jest 类合同）行为与今天逐字一致 —— 实测用例钉住。
- ② fast 档真能在基线红时拒派：实测（伪 tsc exit 7 → invalid_arguments + 各条退出码 + 零副作用）。
- ③ MCP-SPEC 登记完成：§2.2 + §5.5 v1.67 + 头部版本。
- ④ `npm run typecheck` 0 + `npx jest src/stratix-gateway --silent` 0 挂：已在本通道实测达标。
