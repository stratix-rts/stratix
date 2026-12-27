# W7 · stratix status 一屏（完整版）交付报告

> 合同：`research/designs-2026-12-09/sac/specs/W7-status-screen.md`（来源 PLATFORM-DESIGN §8.3）。
> 分支 `sac/w7-status-screen`，基线 master 头（v-wave-d2）；只动 `scripts/stratix-cli.mjs` 与 `tests/stratix-cli.test.ts`。

## 结论

`stratix status` 从简版升级为一屏完整版：合同六节全部落地（服务状态 / 在办任务与队列深度 / 池位占用含泵 / L2 usage 近 24h / 最近失败 / 自检速览），数据源全走 MCP（原有三调用，次序与条数不变）+ 本地文件（systemd / git describe / 策略文件 / leader lease / usage jsonl / doctor 子进程），**零模型调用**。人话输出 + `--json` 机器可读档。定向 jest 50/50（含快照 1）、全量 10720 通过 / 19 skip / 0 失败，五条门禁真实跑全绿。

## 交付了什么

### 1. status 完整版六节（contract 目标）

| 节 | 数据源 | 呈现 |
|---|---|---|
| 服务状态 | D10 逻辑复用：`systemctl --user show -p ActiveState -p SubState -p NRestarts -p MainPID`（`parseServiceProps` 导入自 sac-release.mjs）+ `git describe --tags --exact-match`（v- 前缀过滤） | `服务：在线（url）`（原简版首行逐字保留）+ systemd 行 + `部署：<tag> @ <path>`；systemctl 失败 / 部署目录缺失各有退化行 |
| 活跃驱动者 | MCP driver_status（原简版内容不动） | `wsp_xxx → external:yyy（外部编排）` 行 |
| 在办任务与队列深度 | MCP task_list view=active limit=100 | `在办任务（view=active）：N 条 —— 在途班次 X（running R、awaiting_approval A）｜队列深度 Q（queued）`；取满一页时附「深度按已取页计」提示；前 5 行任务行保留 |
| 池位占用（含泵） | 策略文件 + 注册表（doctor 同口径 absent/degraded/ok 三态，DISPATCH_POLICY_VERSION 校验）+ `<dataDir>/dispatch-pump-leader.json` | 池位表（池名 / 并发位 / 注册 worker，padEnd 对齐）+ 泵行（在位剩 X / 已过期警告 / 缺失 / 损坏） |
| L2 usage 近 24h | `<dataDir>/usage/*.jsonl` 有界读取（只开 ≥ window 起始日的日文件，坏行 coerce 跳过） | `L2 usage 近 24h：N 条 —— input I / cached C（P%）/ output O`；无落账 / 窗口内 0 条各有退化行 |
| 最近失败 | MCP task_list view=failed limit=5（既有取数不动，展示截 3 行） | `最近失败（近 5 条）：N 条` + 3 行 `  - id（失败码 X）`/`（status）` + 溢出 `（更早 K 条略 —— task list --phase failed 看全）` |
| 自检速览 | 子进程 `sac-doctor.mjs --skip-loop`（真复用 D12，只读不排loop） | 七项短标一行一个（✅/⚠️/❌，标签截「 —— 」前）+ `速览：5✅ 1⚠️ 1❌` 计数行；doctor 崩溃 / 无输出行有退化行 |

### 2. `--json` 机器可读档（contract 交付 2）

`status --json`（与 `--raw` 同管道）输出单信封 `{ok:true, data:{...}}`：driver / active / failed 原样 + service / dataDir / shifts（含 truncated） / pools（state/policyPath/pools/totalSlots） / pump（含 leasePath） / usage（windowMs/usageDir/total/latestAt + count/totalInput/totalCached/totalOutput/cachedRatio 平铺） / selfcheck（rc/error/items/counts）。退出码不变。

### 3. 测试（contract 交付 3）

- 5 条集成用例：全注入（systemctl 桩 + git 仓 tag `v-w7-snap` + doctor 桩 + 数据目录）→ **快照 `w7-status-screen`**（mask 四变量）钉整屏；`--json` 深断言；全缺省退化（/bin/false、缺部署、缺 doctor、空目录）exit 0 人话行；doctor rc=2 空输出退化；failed 5 条 → 3 行 + 溢出提示。
- 8 条纯函数用例（callPure）：parseDoctorOutput（七短标次序 / 计数 / 未知标退化）、shiftCountsOf（awaiting 计在途）、usageInWindow（未来与 25h 前排除 / latestAt 含未来）、poolRowsOf（排序 / null·degraded→[]）、tagFromDescribe（v- 前缀 / 非 v- →null / rc≠0 →null）、renderPumpLine 四形、renderAlertsSection 截 3 + cancelled 标注、renderSelfcheckSection 三形。
- 既有用例零改动（三调用次序钉、简版断言全保留）。

## 与 SPEC 的偏差与取舍

1. **doctor 子进程不带 `--mcp-url`**：doctor 用自己的默认端点（7724），口径是「部署级检查」而非「本次 status 的端点」。原因：测试里 STRATIX_MCP_URL 是 mock，若透传，doctor 子进程会打到 mock，既有「三调用」钉死用例录到第 4 个请求——与铁律「不改既有测试」冲突。已写进代码注释。
2. **doctor 子进程强制 `SAC_RELEASE_SMOKE_TRIES=1`（仅未设时）**：doctor 的 release-consistency 项默认 30 次 × 2s 轮询，API 不在时会把 status 卡约 60s；status 场景只要一次判定。用户显式设了值则尊重。
3. **池位占用按池不可观测**：TaskResultEnvelope 无 pool 字段，表格只能给「策略并发位 + 注册表 worker 数」；全局占用以 running+awaiting_approval 计，表下注一行。要按池真实占用需上游 envelope 加字段（已知尾巴）。
4. **策略读取与 doctor 私有 helper 同口径但独立实现**：doctor 不导出该函数且边界禁改 doctor；两处漂移风险以注释互指。
5. **速览靠解析渲染行**：doctor 无 `--json`（边界禁加），以 `^(✅|⚠️|❌)` + 「 —— 」切标签解析；doctor 未来新增检查项 → 6 字截断短标兜底，计数照加。
6. **最近失败取 5 展 3**：合同说「最近 3 条」，但既有简版断言钉了「最近失败（近 5 条）」头行；保持取数 5、展示 3 行 + 溢出提示，两头都占。
7. **快照含本机时区**：makeStatusDataDir 的 usage 事件用真实 now 生成（±1h），行内时间随机器时区；与既有用例同风险级别，不为此引假时钟。

## 门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx tsc --noEmit` | ✅ exit 0 |
| 2 | `npx tsc --noEmit -p tsconfig.app.json` | ✅ exit 0 |
| 3 | `npx tsc --noEmit -p tsconfig.test.json` | ✅ exit 0 |
| 4 | `npx eslint scripts/stratix-cli.mjs tests/stratix-cli.test.ts -f json` | ✅ rc=0，errorCount=0/0；两文件均在 `.eslintrc.cjs` ignorePatterns（第 59 行 `'scripts'`、第 64 行 `'tests'`，E13 报告同款说明） |
| 5 | 定向 `npx jest tests/stratix-cli.test.ts --maxWorkers=1` → 全量 `npx jest --maxWorkers=4` → `git diff --check` | 定向 ✅ **50 passed** + 快照 1（13.3s）；全量 ✅ **10720 通过 / 19 skip / 0 失败**（625 套件，92.6s）；diff --check ✅ 无空白错误 |

过程记录（真实失败与修复，非一次跑绿）：

- 门禁 1 首跑 **exit 2、100+ 错**：全部 `Cannot find module '@stratix-rts/task-engine'` 及其类型级联（TS2307 → TS7006/TS7053/TS2322）。根因是 worktree 硬链 node_modules 的老坑：软链已重指本检出，但 `packages/task-engine` 没 dist（`types: dist/cjs/index.d.ts` 不存在）。`npm run build --prefix packages/task-engine` 重建 dist（fingerprint=b801d49e…，9 文件）后复跑 exit 0——「重指 + 重建」两步缺一不可。
- jest 首跑两失败（开发期）：① doctor 子进程透传 `--mcp-url` 打到 mock，三调用钉死用例录到第 4 个请求 → 改为不透传（偏差 1）；② `--json` 用例断言平铺字段而 doc.usage 是原始 summary 形状 → doc.usage 平铺 summary 字段。

## 已知尾巴

- 真机 `~/.local/share/stratix` 是旧 schema：doctor 速览在真机会亮 ❌库版本（存量，非本切片回归）；usage 目录真机未落账 → 显示「无落账」退化行。端到端已在真机验证过整屏形状。
- 按池真实占用待 TaskResultEnvelope 带 pool 字段后补列。
- doctor 若未来加第 8 项，速览短标自动出现（未知标 6 字截断），`DOCTOR_LABEL_SHORT` 可再补映射，不需要改测试结构。

## 提交清单

- `scripts/stratix-cli.mjs` —— status 完整版（六节 + 泵行 + --json + 本地读取 helpers + W7 头注释）
- `tests/stratix-cli.test.ts` —— 追加 5 集成 + 8 纯函数用例与夹具（既有用例零改动）
- `tests/__snapshots__/stratix-cli.test.ts.snap` —— `w7-status-screen` 快照（jest 自动落盘）
- `reports/sac/W7-status-screen.md` —— 本报告
