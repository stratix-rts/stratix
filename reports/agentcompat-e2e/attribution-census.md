# agentcompat-e2e 归道考据（逐 id）

> 生成：2026-12-18T22:36:40.867Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：`stratix.db.sqlite`（sqlite `mode=ro` 只读连接）+ `task-artifacts/<任务号>/session.log`（只读文件）

## 一、口径

- **解析顺序（合同钉死）**：`characters.kind` → `character_id_map`（旧 id → 新角色 kind 镜像）→ `LEGACY_CHARACTER_ALIASES`（历史角色 id 考据别名表，脚本内显式常量，每条带证据引用）→ **不归**。
- **宁缺勿编**：四级都解析不出的一律不归通道，进入下方「legacy-unresolved」桶，如实计数；别名表里没有的 id 不许进表。
- **证据优先级**：任务工件 `session.log` 的「执行开始 agent=<kind>」step（运行期事实，由 `src/app/services/task-service.ts` 在准入通过、进程真拉起那一刻写出）＞ 任务 prompt 的角色自述 ＞ 仓内报告的 worker 自报。
- **数字可复现**：本报告每个数字都出自底账只读查询；复现命令见文末。

## 二、汇总

- 底账 `character_tasks` 总条数：**1201**（按 character_id 聚合 34 个 id）
- 别名表条目：**13** 条历史角色 id，覆盖 **101** 条任务
- legacy-unresolved（刻意不归）：**2** 个 id，共 **16** 条任务
- 归道后仍不归的任务条数：**16**（其余 1185 条已归到具体通道）

## 三、别名表逐 id 考据

| 角色 id | 结论（kind） | 任务条数 | 解析来源 | 证据链 |
|---|---|---|---|---|
| `character_1796382571296_1` | **kimi** | 53 | alias | · 底账工件 task-artifacts/task_1796382571303_1/session.log 第 3 行：「执行开始 agent=kimi」（该角色 53/53 条任务的工件标记一致，无一条异号）<br>· 仓内互证 reports/weak-model/task-198.md 第 5 行：同一角色承接的 task_1796438219473_4「worker：`kimi` CLI；弱模型：`glm-5.3-flash`」<br>· 仓内互证 reports/weak-model/task-198-live.md 第 5-6 行：同角色承接的 task_1796439310506_1「worker：`kimi` CLI」<br>· 冲突如实记：本角色 53 条里 5 条（task_1796450779848_4 等 task_192 族）prompt 自称「你是 Claude Code worker（弱模型 glm-5.3-flash）」，但运行期工件记的仍是 agent=kimi；按运行期事实归 kimi，冲突不掩盖 |
| `character_1796456213738_1` | **claude-code** | 11 | alias | · 底账工件 task-artifacts/task_1796456220992_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 10/10 有工件的任务标记一致；余 1 条 task_1796459705288_3 排队即取消、无工件）<br>· prompt 自述互证：task_1796456220992_4 第 1 行「你是 Claude Code worker（当前弱模型 `glm-5.3-flash`）」（该角色 11 条中 9 条同句式） |
| `character_1796459779751_1` | **claude-code** | 11 | alias | · 底账工件 task-artifacts/task_1796459787385_6/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 11/11 条任务的工件标记一致）<br>· prompt 自述互证：task_1796459787385_6 第 1 行「你是 Claude Code worker（弱模型 `glm-5.3-flash`）」（该角色 11 条中 7 条同句式） |
| `character_1796469332648_1` | **claude-code** | 6 | alias | · 底账工件 task-artifacts/task_1796469345661_22/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 6/6 条任务的工件标记一致）<br>· prompt 自述互证：该角色 6/6 条任务首句均为「你是 Stratix 的 Claude Code worker（弱模型 glm-5.3-flash 工程托底验证）」 |
| `character_1796469517300_2` | **claude-code** | 5 | alias | · 底账工件 task-artifacts/task_1796469531163_24/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 5/5 条任务的工件标记一致）<br>· prompt 自述互证：task_1796469531163_24 第 1 行「你是 Stratix 的 Claude Code worker（glm-5.3-flash 弱模型工程托底验证）」 |
| `character_1796472210176_3` | **kimi** | 1 | alias | · 底账工件 task-artifacts/task_1796472256963_36/session.log 第 3 行：「执行开始 agent=kimi」（该角色 1/1 条任务的工件标记）<br>· 仓内互证（角色自述）：~/.openclaw/workspace/memory/2026-12-05.md 第 13 行「评审角色「明镜」（kimi）已建档（character_1796472210176_3）」<br>· prompt 自述互证：task_1796472256963_36 第 1 行「你是「明镜」，Stratix 独立代码评审」 |
| `character_1796477638529_1` | **claude-code** | 2 | alias | · 底账工件 task-artifacts/task_1796477654589_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 2/2 条任务的工件标记一致）<br>· 任务性质互证：两条都是「发布验收探针 R2」（prompt 首行「# 发布验收探针 R2 … 只回复：`RELEASE_OK`」），同族发布验收探针在 claude-code 通道下运行 |
| `character_1796477815145_1` | **claude-code** | 1 | alias | · 底账工件 task-artifacts/task_1796477829602_1/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 1/1 条任务的工件标记）<br>· 任务性质互证：prompt 首行「# 发布验收探针 R2 … 只回复：`RELEASE_OK`」，与 character_1796477638529_1 同族 |
| `character_1796503996160_1` | **kimi** | 6 | alias | · 底账工件 task-artifacts/task_1796504010368_4/session.log 第 3 行：「执行开始 agent=kimi」（该角色 5/5 有工件的任务标记一致；余 1 条 task_1796504056563_6 排队即取消、无工件）<br>· prompt 自述互证：task_1796504010368_4 第 1 行「你是 Stratix 的 Kimi worker（替代 Harness 验收）」；task_1796504402129_13 第 1 行「你是 Stratix 的 Kimi Code…」<br>· driver 旁证：task_1796504056563_6 的 driver 记作 external:kimi-hengjing（同角色其余 5 条为 external:xunji） |
| `character_1796613535045_1` | **openclaw** | 1 | alias | · 底账工件 task-artifacts/task_1796613543031_1/session.log 第 3 行：「执行开始 agent=openclaw」（该角色 1/1 条任务的工件标记）<br>· prompt 自述互证：task_1796613543031_1 首行「# 发版后验收：模型绑定未生效埋点（openclaw，task_254_02）」<br>· 同工件内旁证：第 4 行 step「模型绑定未生效」detail 原文「已绑定模型 minimax/MiniMax-M4，但 openclaw 的 CLI 不支持指定模型」 |
| `character_1796613560589_2` | **claude-code** | 1 | alias | · 底账工件 task-artifacts/task_1796613560662_4/session.log 第 3 行：「执行开始 agent=claude-code」（该角色 1/1 条任务的工件标记）<br>· prompt 自述互证：task_1796613560662_4 首行「# 发版后验收：模型旗标负向对照（claude-code，task_254_02）」 |
| `character_1796617664545_1` | **kimi** | 2 | alias | · 底账工件 task-artifacts/task_1796617670371_1/session.log 第 3 行：「执行开始 agent=kimi」（该角色 2/2 条任务的工件标记一致）<br>· prompt 自述互证：task_1796617670371_1 首行「# 真机探针：Kimi 通道只回一行字（task_253 live 1）」 |
| `character_1796622645062_1` | **dsh** | 1 | alias | · 底账工件 task-artifacts/task_1796622659771_1/session.log 第 3 行：「执行开始 agent=dsh」（该角色 1/1 条任务的工件标记）<br>· prompt 自述互证：task_1796622659771_1 首行「# 发版验收：DSH 真实任务（master 1d5b5390）」、正文「你是 Stratix 的 DSH worker」 |

> 「解析来源」列如实显示该 id 在本刀实际命中的层级：绝大多数为 `alias`（别名表兜底）；若某 id 已被前两级解析到，则如实显示 `characters` / `character_id_map`。

## 四、legacy-unresolved（刻意不归，如实计数）

| 角色 id | 任务条数 | 不归理由 |
|---|---|---|
| `pool:unclaimed` | 14 | · 拉取式（source=pull）占位承接人，账内常量 packages/task-engine/src/types.ts:452 PULL_TASK_UNASSIGNED_CHARACTER_ID<br>· 14 条任务全部由 external:xunji 驱动，承接 worker 是 sac-doctor / sac-smoke-full / test-worker-r3-09 等 MCP 脚本，不是七家 CLI 通道里的任何一家<br>· prompt 自述即写明「实现者 worker=…（模型族 未判出，池 未判出）」—— 模型族在账内从未判出<br>· 工件 session.log 里没有任何「执行开始 agent=…」（MCP 认领路径不落该 step）<br>· 结论：无法考据归属 ⇒ 整桶留白，不硬归 |
| `char_task_198_live` | 2 | · reports/weak-model/task-198-live.md 描述的 HTTP 读口验证脚本写入的 A/B 夹具角色（脚本硬编码 characterId="char_task_198_live"）<br>· 两条任务 task_198_live_a / task_198_live_b 的 output 原文：「排队任务对账：角色已不存在，任务未派发即作废（角色 char_task_198_live）」—— 从未派发，无任何 harness 执行<br>· 工件目录不存在（task-artifacts/task_198_live_a|b 无 session.log），运行期标记无从取证<br>· 结论：无可归的执行事实 ⇒ 不进别名表，不归通道 |

> `pool:unclaimed` 是拉取式（source=pull）的占位承接人，不是真角色；它名下 14 条任务全部由 MCP 认领路径产生，认领方是 sac-doctor / sac-smoke-full 等脚本，账内自述「模型族 未判出」—— 归不了七家通道里的任何一家，故整桶留白。
> `char_task_198_live` 是读口验证脚本的夹具角色，两条任务「角色已不存在，任务未派发即作废」，从未拉起任何 harness —— 无执行事实可归。

## 五、数字复现命令

```bash
# 底账逐 id 计数（本报告「任务条数」列的来源）
sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite \
  "SELECT character_id, COUNT(*) FROM character_tasks GROUP BY character_id ORDER BY 2 DESC;"

# 单条 id 的工件「执行开始」标记（别名校验的来源）
grep -o '"label":"执行开始","detail":"[^"]*"' \
  ~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log
```
