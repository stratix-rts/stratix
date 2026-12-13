# 2026-12-13 晚批（18:39）：两单一次过、一单死于配额单点、回收能力真机首用

背景：18:39 派三车道（106 拾薪 / 141 衡宇 / 14 观澜），预算 40min+180s idle。结果 13/15 completed 一次过，18 failed —— 上游配额耗尽（429），非实现质量问题。

## 一次过两单（first-shot pass）

- task_1797157995728_13（拾薪 / mission_1796617749622_106，claude-code）：终态工作区回收策略 + 存量 dry-run/execute CLI + 信封已读标记 + 回收后读口现场保全。合并态全量 jest 11756/0、typecheck 绿。合并 PR = f84de859。
- task_1797157995870_15（衡宇 / mission_1796618059912_141，claude-code）：限流留证截断修正（留证类 detail/reason 有界 2000，标签/前缀常量单源）+ 熔断快速失败 BreakerSpawnHooks 留痕。合并态全量 jest 11766/0。合并 PR = 7c6647ed。

## 越界 1 次：dist 构建产物入库

- 13 的交付分支误提交 `packages/task-engine/dist/**`（80 文件里 ~68 个是 dist）。dist/ 在 .gitignore（DESIGN §0 烘焙产物不入库硬纪律），不在派单合同。
- 处置：父会话在分支上加 e8264121 剔除后合并，不返工实现；越界计入本单记录（一次通过但带 1 次越界）。
- 教训：给 worker 的 SPEC「验证」段会诱发跑 build（typecheck 含 build:task-engine），需显式写「dist 不提交」或把 build 产物排除写进合同；下批 SPEC 模板加一行。

## 基础设施失败：MiniMax Token Plan 是 claude-code 与 minimax 的共同单点

- task_1797158869514_18（观澜 / mission 14 首轮）：worker 干到一半 CLI 触发上游 429「Token Plan 用量上限(2056)」，任务 failed，编组任务随之 cancelled。WIP autosave 接住 main-entry.ts 95 行 + BattlefieldScene.ts 100 行（head 4378e38c）。
- 熔断器判定 `kinds=[claude-code, minimax]` 共用同一份配额 ⇒ **全部 claude-code 车道与 minimax 通道 18:5x 起同时熄火**，cooldownUntil≈23:54。同日新 API 与 minimax-portal 两条 MiniMax 通道的子会话（设计竞争 B/B2）同错误全灭——单一上游账号、多通道入口，配额同源。
- 处置：按熔断池改道纪律改道 kimi 池（垒青，B-R3 验证过可靠性），R2 返修单 mission_1797160410050_5 续作 WIP 分支；不硬等冷却。
- 教训：改道判断要看熔断器 details.kinds 的**配额分组**而不是角色 agent_kind；同一配额分组内换角色无效（服务端 hint 已明确「别换角色绕开」）。

## 门禁两面（都 behaved）

- 拦截面：R2 派单用 `--branch` 续作已存在分支被 assign 闸结构化拒单（branch_unavailable，点名 occupiedByTaskId 与 state=retained）——这正是「分支已存在时 `git worktree add -b` 必败」事故的派单前拦截，零副作用。
- 误伤面：deliverables 预检要求 allowedPaths 以**裸目录前缀**书写（`reports/weak-model/**` 不覆盖 token `reports/weak-model/`），带 `**` 的合同写法派不出去。修正后重派成功。纪律：合同路径一律裸前缀。

## 新能力真机首用（发版验收探针，106）

- 换版 7c6647ed 后跑新 CLI：dry-run 676 任务 → 可回收 101/跳过 552（逐条判据理由）；execute 删 111 个 worktree，task_18（未合并）只删工作区留分支；二次 dry-run 幂等（65 条渐次变为可回收）。信封已读标记（task-artifacts/<id>/envelope-read.json）真机落盘验证。
- 流程险情：先 `systemctl restart` 后才发现 autopilot 检出还在 8a89df36（旧版）——已补 reset 到 origin/master 再重启。**纪律归位：换版顺序 = reset 检出 → restart → status 验证。**

## 设计侧（mission_1796617749490_67，演示 M1③）

- 多家同题竞争：glm-5.4 与 MiniMax-M4 两路子会话；MiniMax 两通道均 429 全灭，补发 kimi-k3.1-pro。竞争照常成立（两家不同上游），定稿与工程派单延后到设计合成后。

指标：18:39 批一次通过 2/3（100% 实现质量通过，1 例基础设施失败）；越界 1 次（dist）；返修 1 单（R2，改道 kimi）；配额单点导致设计竞争换血 1 次。
