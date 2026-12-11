# 2026-12-12 夜班 · steerTask 组合根接线四轮（R2 熔断 / R3 误绑 / R4 接续收尾）+ mission_18 发版验收

一单四轮，三轮死在通道与合同、轮次本身零越界；R4 交付完整，门禁误判由父会话复核推翻。教训一条：**复用旧 SPEC 前必须逐条对 skill 现行规则校验**。

## 背景：验收先抓到缺口（这是本夜最重要的产出）

- **验收报告** task_1797015387491_1（观澜，claude-code，R1 一次通过）：真机 stratix_task_steer 对 running/queued/自身三类任务一律 `internal_error`「本进程没有任务执行环」，守门链 ①②③ 正常、④ `if (!host.steerTask)`（tools/task.ts:1258）把 `task_not_steerable` 挡成不可达；846 个 ref 扫描确认全仓无接线。**结论「验收不通过」是对的**：S3 交付了实现/工具/审计/错误码，唯独组合根四样没接，功能上线即不可达。报告自带根因表与关单建议，父会话直接采信。指标：一次通过 1/1；越界 0（文档单零越界，探针全只读）。
- mission_18 被并行班次关成 done（相位机显式关单）；接线缺口拆成独立返修单跟踪，最终以 R4 发版验收兜底。

## steerTask 接线（mission_1797017875280_20 R4，接续 R2/R3）

- **R2** mission_1797015750171_1（观澜，claude-code）：task_1797016846570_6 跑到 03:31 撞 CC 通道 quota_exhausted 熔断（5h 冷却），任务 failed → 编组任务连坐 cancelled。**worker 中断前把四样主体提交为 WIP c2afd540**（index 闭包+两处 spread、context 字段+条件挂载、一条文案断言）——中断恢复路径（--base-ref 接 WIP）再次证明有效。返修轮数 1（熔断，非质量）；越界 0。
- **R3** mission_1797017720733_16（派执矩）：秒败——**实例按 registry agent_kind=claude-code 解析，与角色卡「codex-worker」标签不符**，撞同一熔断，编组任务又 cancelled。缺口单 mission_1797017976763_27（P3）记录标签/绑定不一致。选通道前必须查 `stratix_registry` 的 agent_kind 字段，角色卡标签不算数。
- **R4**（砌墨，openclaw 通道，绕开 CC 熔断池）：task_1797017905759_22 **一次通过**（交付层面）——接续 c2afd540 补组装断言两点（options 给 steerTask ⇒ host 有键；没给 ⇒ 无键），self-check 三门禁全绿，提交 4697c2b2，写范围 4 文件 ±0 越界。**但 G2 门禁复跑判 verification_failed**：合同里的 eslint 命令把 `src/stratix-gateway/mcp/__tests__/task.test.ts` 列进了 `--max-warnings 0`——仓内 lint 策略忽略测试文件，「File ignored」算 1 warning 必炸。这是 skill 明文写着的规则（「验收命令里的 eslint 只列源码文件」），R2 SPEC 先写错，R3/R4 照抄没纠。**父会话复核：typecheck 三向 + eslint（仅源码两文件）0 警告 + 受影响 97 + 全量 jest 10861 条 0 失败 + diff --check 全绿，采纳交付**，合并 d7bd67d5 已 push origin/master。门禁误判不是放宽——五条门禁一条没少，跑的是正确口径的命令。指标：一次通过 1/1（门禁误判已复核推翻，证据留档）；返修轮数 0；越界 0。

## 本夜新记缺口单（父会话记，均 pending 待施工）

- mission_1797017040235_8（P2）：`stratix_task_list view=active` 复活重启后已失联的任务（幽灵行 task_1796958702164_4 在列表可见、task_status 404、world 快照与 sqlite 均无）——自动驾驶每轮按 active 列表跟进，幽灵行会被反复当真。
- mission_1797017966689_24（P1）：HUD task.steer 入口无接管——core/runtime.ts 的 taskSteer 端口全仓无注入点（验收报告 §5.5：world-sync 发 task.steer 回「命令裁决超时…无人接管」）；等 R4 合并后施工避免文件冲突。
- mission_1797017976763_27（P3）：角色标签 vs agent_kind 不一致误导派单选通道（执矩标签 codex-worker 实绑 claude-code）。

## 夜班流水

- 03:14 接班（网关重启复装）：WIP 2/2 全占用——观澜验收 worker 活着等 steer、R2 任务 queued 无 worker（上轮派单被重启腰斩）。steer 被实例 internal_error 拒（第一手证据）。
- 03:1x 撤孤儿 queued 任务重派 R2 → worker 起来；按验收合同该 steer 观澜，再次被拒——确认接线缺口，验收 worker 按 SPEC 兜底路径如实收「未收到 steer」+ 自跑探针写报告。
- 03:3x–04:0x R2 熔断 cancelled → R3 误绑 cancelled → 换砌墨（openclaw）R4 接续 → 04:01 交付。
- 04:0x 父会话五条门禁复核全绿 → 合并 d7bd67d5 push origin/master。并行班次同期合并了验收报告（e0403916/cb9b76fc）并派试锋（dsh）跨模型评审 R4 分支。
- 待办接力：①试锋评审出结论后重启专用服务到 master 并冒烟（对终态任务发 steer 应回 task_not_steerable 而非 internal_error）②CC 通道 ~08:31 解熔断后派挂 mission-id 的发版验收（running 任务 steer→ok+mode=resume + steer.jsonl 落盘）→ R4 关单 ③HUD 缺口单施工 ④幽灵行/标签一致性缺口单排期。
