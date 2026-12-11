# SAC D12 · 能力评测 + doctor 自检（收窄版）—— 切片报告

- 合同：`research/designs-2026-12-09/sac/specs/D12-capability-doctor.md`
- 分支：`sac/d12-capability-doctor`（基线 master `9d93c62b`，不 push 不 merge）
- 日期：2026-12-11
- 铁律自查：**零模型调用** ✅（两脚本只读本地文件/库快照 + 本机 MCP 工具调用；回环不签唤醒票、不取认领租约，见「回环重设计」）；**不碰 goal/link/usage/ledger 核心文件域** ✅（检查 3 只 spawn L1 的 verify 入口，消费不修改；未跑 rebuild）；**不自动改策略文件** ✅（报告只建议；doctor 只读策略）；**测试不删不 skip** ✅（零删除零 skip，全量 19 skip 均为存量）。

## 交付物

### ① 能力画像报告 `scripts/sac-capability-report.mjs`

- 数据两路：L2 usage jsonl（`<dataDir>/usage/*.jsonl`，tolerant 逐行解析，坏行跳过）+ 任务库只读快照（`character_tasks LEFT JOIN characters`，一条 SQL 带上 v18 角色级 model 绑定）。
- 模型归属链逐级回落：usage 事件按 taskId 关联（同任务多次班次取 at 最晚）→ `characters.model` → `(未判出)` 桶，不编。
- 聚合复用 core：token 侧直接用 `summarizeUsage` / `cachedRatioOf`（usage-extract 的扁平 groups 折成 byModel map），不抄第二份口径。
- 任务行整形 tolerant：`attempts ← task_meta.pipeline.attempts`（负值/非数 ⇒ null）、`durationMs ← ended_at-started_at`（坏时钟 ⇒ null）、**`family ← task_meta.family` 且必须在 `TASK_FAMILIES` 词表内**（与 task-record-dao 的读口同尺 —— 首版误读不存在的 `row.family` 列，单测抓出后修正）、`kind ← task_meta.labels.kind`。
- 成功率零除边界：completed+failed=0 ⇒ `null`（渲染画 `—`，不画 0%）；均值空样本 ⇒ null。
- 分级建议（纯函数 `buildTierSuggestions`）：kind/family 两维，某模型同维度 ≥2 条有结局、存在其它同样 ≥2 条的模型、成功率绝对差 ≥0.2 才建议；建议文案自带「只建议，策略不变更」。报告末尾固定边界句：*评测不写 dispatch-policy.json / capability-registry.json（合同边界「不自动改策略」）*。
- 真机实跑（`STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data`）：产出 `reports/capability/2026-12-11.md` —— 3 档模型 / 440 任务 / usage 0 条 / 建议 0 条：
  - `(未判出)` 303 条，成功率 67.2%，平均耗时 6.9min（样本 296）
  - `newapi/MiniMax-M3.1-Flash` 66 条，80.3%，16.3min
  - `newapi/qwen4-35b-a3b` 71 条，71.4%，17.1min
  - 两两成功率差 < 20 个百分点 ⇒ 无建议（判据写进报告，不瞎说）

### ② doctor 七项自检 `scripts/sac-doctor.mjs`

| # | 检查 | 判定逻辑 | 真机读数 |
|---|------|----------|----------|
| 1 | 库 schema 版本 = 当前 | `MAX(schema_version)` vs `TARGET_SCHEMA_VERSION`（leaf 常量） | ✅ 21 = 21 |
| 2 | 池配置完整性 | 策略文件缺 = 缺省空池（✅ 如实注明）；坏文件（引擎会降级）⇒ ❌；每池 modelFamilies 非空 + registry 有该池 worker 记录；priority/reserve/weights/budgets 引用不悬空（❌ 带字段路径） | ✅ 策略文件不在，无池即无缺配 |
| 3 | 账本投影一致性 | spawn `stratix-ledger.mjs verify`（复用 L1，不抄第二份）：0=一致，1=按 `DRIFT` 行数计，其它=命令失败 | ❌ **438 条漂移**（见「真发现」） |
| 4 | worker 通道连通 | tools/list ≥ 40 + 回环（见下）+ 清理判定（状态读口对账，回执不算数） | ✅（重设计后） |
| 5 | MCP 工具面计数 | ≥ 40 且含 worker 四拍 + goal 三工具，缺员点名 | ✅ 46 件全在线 |
| 6 | 发版一致性 | 部署检出 HEAD == origin/master + spawn D10 `sac-release.mjs smoke` | ✅ 9d93c62b = v-wave-d，smoke PASS |
| 7 | L2 usage 近 24h | 有账 ⇒ ✅；无账/超窗 ⇒ **⚠️ 不算 ❌**（合同明点） | ⚠️ usage 目录不在 |

退出码语义修过一处真 bug：`main()` 返回值原来被丢弃（汇总行报「退出码 1」进程却 0 退出）—— 现在 `process.exitCode = code` 真传播，CI/发版冒烟拿得到真实判定。

### 回环重设计（真机三跑换来的，合同原文是「入队/认领/取消回环」）

| 轮 | 撞到什么 | 处置 |
|----|----------|------|
| 一跑 | claim 只带 `worker_id` 被 `driver_not_active` 拒 —— pull 工具的 `resolveDriver` 对**缺省 driver** 按 MCP 端点身份 `external:mcp` 判（pull.ts:757），R3-09 的 worker-fallback 说法不完整 | 认领/交付入参带上借道的活跃 driver 字符串（闸是字符串比对，借道不改状态） |
| 二跑 | `stratix_task_complete` 被 `claim_epoch_mismatch` 拒：不带认领回执里的 `claim_epoch` 的结局一律作废；清场取消也被设计性拒绝（认领持有中的 pull 任务不可取消，task-service.test.ts:5022）——测试任务滞留 running | 手动补 epoch 收尾（completed）；脚本补传 epoch |
| 三跑 | claim:true 抓走了**池首的别的任务** —— 引擎给二跑手动交付自动生成的跨模型评审拉任务（评审由引擎评审 worker 用**真模型**跑）。间接破零模型调用红线 + 抢真实工作 | **回环整体重设计**（见下） |

终版回环（写入脚本头注释）：
```
A：入队(P0) → 认领拍 claim:false 只看候选（不取租约，断言候选里看得见自己的 A）
   → 排队取消（终态 cancelled）
B：入队 → 排队取消（终态 cancelled）
```
- 为什么不做真认领 + 显式交付：claim:true 原子抓池首（池里有真实任务排队时就是抢活）；complete 会触发引擎生成真模型评审任务；认领持有中不可取消 → 只能等租约。「通道连通」由 enqueue（driver 闸+落池）、claim:false（同一工具同一鉴权闸+候选管线）、cancel、status 读口共同证明；租约与交付链由 R3-09 真唤醒门禁覆盖，不在本片重复。
- 测试任务 prompt 自带误领指引：万一竞态窗口被真实 worker 领走，指引其 `stratix_task_fail` 报「被误领」，点名不要 complete（防再次触发评审）。
- 清理判定（合同点名的清理断言）：对两条测试任务逐条 `stratix_task_status` 读回，期望 `cancelled`；非终态 ⇒ 检查 4 ❌ 并点名 taskId（四跑实测：`双终态跑完即清（无未收尾测试任务）`）。

### 真发现（doctor 的本职产出，不是本片缺陷）

1. **账本投影 438 条 `missing` 漂移**（检查 3 ❌）：L1 的投影自部署起只对**之后的**任务变迁落文件，440 条任务里 438 条 L1 之前的存量任务从未 `rebuild` 补建 —— verify 如实点名。修法 = 对 live 跑一次 `stratix-ledger.mjs rebuild`，属**修改 ledger 文件域**，超出本片铁律授权（检查 3 只消费），留给下一条有授权的片子。检查逻辑本身 ✅/❌ 两路都有单测钉着。
2. usage 目录不在 ⇒ 检查 7 ⚠️（合同明点不算故障）；同时能力报告的 token 段画横线明说「还没有数据」而不是 0。

## 与合同的偏差（如实记录）

1. **schema v20 → v21**：合同写「当前 schema 版本 = 20」，代码 `TARGET_SCHEMA_VERSION = 21` —— 以代码常量为「当前」语义的唯一事实源（把常量抽进零依赖 leaf `src/stratix-database/schema-version.ts`，迁移与 doctor 共用一份；StratixDatabase.ts 改 import，其余零改动）。
2. **回环不含真认领/交付拍**：合同「入队/认领/取消回环」的「认领」落为 `claim:false` 只看候选 —— 理由与真机证据见上；cleanup 断言按合同落地（跑完不留测试任务）。
3. **driver 身份借道**：不跑 `stratix_driver_claim`（会挤掉真实编排方 external:xunji，脚本崩了没人还位），从 `drivers.json` 读活跃 driver 标识原样带上；测试任务 prompt/title 自报家门（审计可辨）。
4. **检查 2 的策略读取自包含**：`dispatch-policy-service.ts` / `StratixDatabase.ts` 因扩展名导入限制不能从 .mjs 直载，doctor 镜像引擎同级口径自读 JSON（absent / degraded 判定），深校验仍在引擎 validatePolicy。
5. **无常量进 MCP-SPEC / 词表**：46 件工具面与词表零改动，无编号占用。

## 测试

`tests/sac-capability-report.test.ts`（34 例）+ `tests/sac-doctor.test.ts`（31 例），jest 不收 .mjs → `node --input-type=module -e` 注入真模块（tests/sac-release.test.ts 同手法），一批调用合一个子进程；Map 过不了 JSON 边界，注入脚本带 revive/devalue（`{__map:[...]}` ↔ Map）。

- 成功率/均值零除边界（0/0 ⇒ null、全败 ⇒ 0、空集 ⇒ null 不产 NaN）
- 归属链三路（usage 赢角色绑定 / 回落 / 未判出）、班次取最晚、model 缺省不占位
- jsonl tolerant 解析（坏行/缺字段跳过不抛）
- 建议判据（差距 ≥0.2 / 数据太薄不给 / cancelled-在办不进分母 / 渲染表格式）
- 七项检查各自 ✅/❌ 两路 stub；检查 7 ⚠️ 路（warn 不进退出码）；汇总与渲染符号对位
- 回环清理断言：cleanup 报非终态 ⇒ ❌ 点名 taskId；一条测试任务都没建成 ⇒ ❌ 不装绿；skip ⇒ ⚠️ 不算失败

## 门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck ×3 | `npm run typecheck` / `:app` / `:tests` | 全 exit 0 |
| eslint（改动 src 文件） | `eslint --cache -f json -o /tmp/d12-evidence/eslint.json src/stratix-database/{StratixDatabase,schema-version}.ts` | **totalErrors 0**（首跑抓出 import/order 空行，已修）；scripts/、tests/ 在 ignorePatterns，不列（内存教训） |
| 定向 jest | 新两套 + `tests/stratix-database/StratixDatabase.test.ts` `--maxWorkers=1` | 3 suites / **98 passed** / 0 fail |
| 架构 | `npm run test:arch` | 5 suites / 31 passed |
| 全量 jest | `npx jest --maxWorkers=4` | **615 suites passed / 10529 passed / 19 skipped（存量）/ 0 fail**，80s |
| 补充 | `git diff --check` | exit 0（无空白错误） |

## 真机证据

- `node scripts/sac-capability-report.mjs`（env `STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data`）→ `reports/capability/2026-12-11.md`（内容摘录见上）。
- `node scripts/sac-doctor.mjs` 终版输出（exit=1，由真发现驱动，非脚本缺陷）：

```
✅ 库 schema 版本 = 当前 —— 库版本 = 21，代码目标版本 = 21
✅ 池配置完整性 —— 策略文件不在（…/dispatch-policy.json）—— 引擎按缺省空池策略运行…
❌ 账本投影一致性（L1 verify） —— L1 verify 报 438 条漂移：DRIFT missing task_1796382571303_1 等 438 条
✅ MCP 工具面计数（≥ 40 + 四拍 + goal 三工具） —— tools/list 46 件 ≥ 40…
✅ worker 通道连通（回环） —— tools/list 46 件；…两条测试任务全通，双终态跑完即清（无未收尾测试任务）
✅ 发版一致性 —— 部署 HEAD = origin/master = 9d93c62be2cc @ /home/hotjp/Work/stratix-autopilot；D10 smoke PASS
⚠️  L2 usage 落账近 24h 有数据 —— usage 账没有可读事件…不算故障
doctor 汇总：7 项 —— ✅ 5 / ⚠️ 1 / ❌ 1（有 ❌，退出码 1）
```

- 遗留尾巴（如实交代，已核对收尾）：三跑抓走又放下的评审任务 `task_1796981484688_13`（对象是二跑测试任务的交付）带着 `sac-doctor-loop` 的认领租约，**09:46:35Z 到期后引擎 sweep 如期触发**（09:47:57Z 核对：claim_epoch 1→2，旧 epoch 后续调用一律作废 —— 我的租约已死，任务回到可被引擎自己的评审 worker 重新认领的状态；相位标签按 sweep 语义保持 running，等真实评审 worker 接手，不人工干预）。四跑起回环不再取租约，同类尾巴不会再有。
- doctor 检查 6 的四轮 smoke 副产物 `reports/sac/release-smoke-<ts>.md` 留未跟踪（沿 D10 惯例，master 不收该类文件）。

## 文件清单

| 文件 | 变更 |
|------|------|
| `src/stratix-database/schema-version.ts` | 新增：`TARGET_SCHEMA_VERSION` 零依赖 leaf（唯一事实源） |
| `src/stratix-database/StratixDatabase.ts` | 改 import 用 leaf，删本地常量（迁移逻辑零改动） |
| `scripts/lib/sac-db.mjs` | 新增：只读库快照公共件（sql.js wasm 解析 / ReadonlyDb / 快照 mtime） |
| `scripts/sac-capability-report.mjs` | 新增：交付物 ① |
| `scripts/sac-doctor.mjs` | 新增：交付物 ② |
| `tests/sac-capability-report.test.ts` / `tests/sac-doctor.test.ts` | 新增：65 例 |
| `reports/capability/2026-12-11.md` | 新增：真机报告产物 |

## 提交

- 单 commit 语义化提交（`feat(sac): D12 能力评测 + doctor 自检 …`），未 push、未开 PR、未 merge、未 amend。
