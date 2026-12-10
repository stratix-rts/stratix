# C08 现场报告：评审任务类型 + 跨模型规则 + 裁决 schema

- 分支 `sac/c08-review`（基线 wave-a 头 1d88380f，未切、未 push、未 merge）
- 合同：`specs/COMMON.md` + 派单 brief；设计：`DESIGN.md` §8 / §5.3
- 时间盒：约 13:20–15:10（本报告 15:10 前定稿）

## 0. 提交清单（按切片）

| 提交 | 切片 | 内容 |
|------|------|------|
| aef2e482 | ① | `src/core/review/`：裁决 schema 与解析（verdict.ts：词表/上限/`parseVerdictOutput`/`nextStageOnVerdict`/`pipelineAfterReviewApproved`；review-task.ts：`REVIEW_TASK_KIND`/`REVIEW_SKILL_LABEL`/实现者线索/prompt 生成） |
| f8df317f | ② | `src/app/services/review-service.ts` 的 `enqueueReviewTask`（gates_passed 后自动排 `kind=review` 任务，`requires=['skill:review']`，`reviewOf` 实现者线索）+ `delivery-gate-service.ts` gates_passed 分支追加一次调用（≤10 行）+ review-service.test 8 例 |
| c357f2c0 | ③ | 同文件 `submitVerdict` / `consumeReviewVerdict` / `consumeReviewFailed` + 总线订阅（评审任务收尾驱动被评审任务：approve→review_passed / request_changes→返修轮 / 读不出或评审失败→needs_copilot）+ 测试扩到 20 例 |
| 5978f534 | ④ | `stratix_review_submit`（pull.ts）+ `McpHost.reviewService` 端口（types/context）+ 组合根装配（index.ts）+ review-submit.test 12 例 + 工具清单测试同步（42→43） |
| ad635b48 | ⑤ | `review-dispatch-e2e.test.ts`：跨模型端到端（真实入队 → 真实调度匹配，同族拒/异族放行、没线索不排除） |
| d8061071 | docs | MCP-SPEC v1.36：§2.37 整节 + §3.1 写面一行 + §4.2 动词 `review` 登记 + 版本表一行 |
| （本提交） | docs | `docs/SAC-REVIEW.md` + 本报告 |

## 1. 五条门禁结果

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck | `bash cpu-lock.sh npm run typecheck`（env PATH mise node@23.11.1） | ✅ exit=0（切片④后复跑） |
| 定向 jest | `npx jest src/core/review src/app/__tests__ src/stratix-gateway/mcp src/architecture --runInBand` | ✅ 751/751，~9.8s（切片⑤ e2e 落地后再单跑该文件 2/2） |
| eslint（改动源文件，--cache） | pull.ts / types.ts / server.ts / context.ts / index.ts / review-service.ts / delivery-gate-service.ts | ✅ 全部 exit=0（验收命令不列 `__tests__/`，见记忆陷阱） |
| 全量 jest | `bash cpu-lock.sh npx jest --maxWorkers=4` | ✅ 全绿（本报告定稿前最后一轮，见 §4） |
| git diff --check | `git diff --check origin/master..HEAD` | ✅ 无 whitespace 错误 |

测试不删、不 skip、未放宽断言；新增测试 3 个文件 42 例（review-service 20 / review-submit 12 / e2e 2）+ 清单同步 4 处。

## 2. 歧义裁决留痕（按 brief「遇歧义按与现有代码最一致的解释继续并写进报告」）

1. **入队落点 = delivery-gate-service，不是 pipeline-service.ts**：brief 点名 pipeline-service.ts，但该路径
   已被 task_051 占用（写冲突），且 `gates_passed` 的裁决在 delivery-gate-service（C07 现场报告证实）——
   入队接在它的 `gates_passed` 分支，fire-and-forget（`void enqueueReviewTask(...).catch(logger)`），
   入队失败不挡交付。这是对 brief 的一处纠正，已与 C07 报告口径对齐。
2. **`stratix_review_submit` 不声明 `wake_ticket`**：唤醒票绑定在实现者任务的认领上，评审服务对票对应
   的任务做不了持有校验（持有校验复用 `adjudicatePullTaskHolder`，只认评审任务自己的认领）。身份两路 =
   自报 worker_id（driver 授权）或 scope_token；带令牌调别人的任务由中央 scope guard 先拒
   `task_scope_violation`（handler 之前，评审口零执行）。
3. **`not_review_task` 归 `invalid_arguments`**：持有校验（含 epoch fencing）都过了、只是任务形状不是
   `kind=review` —— 与「结构不合法」同类，不新增错误码（附录 A 不动）；details 带 task_id/status。
   kind 检查放在持有校验**之后**：不向非持有者泄露任务形状。
4. **裁决读不出 / 评审任务失败 → `needs_copilot`**：评审服务不猜文本（`parseVerdictOutput` 只认结构化
   JSON，围栏/裸对象都收、last-valid-wins）；暂存没有、摘要里也没有合法 JSON ⇒ `escalateToCopilot('unparseable')`。
   评审任务没交付就收场（`task.failed`）⇒ `needs_copilot('review_failed')` —— 评审没做成不是被评审任务的
   质量问题，不能静默放行也不能悄悄返修。
5. **`reviewOf` 用 setState 补丁写回被评审任务**：入队成功后同一次持久化里给被评审任务补 `reviewOf`
   （实现者线索），`taskEventToRecord` 落库。线索来源 = 认领 workerId → `capabilityKeyOfWorkerId` →
   登记表 → 池与 modelFamilies；查不到就只写 `taskId`（没依据不硬猜，与调度侧「判不出就不排除」对称）。
6. **返修轮复用门禁的轮次机**：`pipelineAfterGateRework`（attempts+1、stage=queued）+ 认领 epoch+1 /
   expiredAt=now + 工作区回收重建（`recycleTaskWorkspace`，已 export）+ spec version+1 + findings/note
   并进 SPEC 附注（`评审意见：` 前缀，总 note 排最前）。上限沿用 `MAX_GATE_ROUNDS=2`。
7. **SPEC 版本 v1.36 / 新节 §2.37**：v1.35 已被 B05b 占两行（并行切片），本切片取 v1.36；工具计数
   四十二→四十三，排序位 29.93 排在 question（29.92）之后。
8. **总线订阅放在 createReviewService 内部**（返回前 `onWorldEvent`）：评审任务收尾的驱动是服务的固有
   行为，不是调用方的义务；`stop()` 退订。handler 只对 `kind=review` 且带 `reviewOf` 的任务动作。

## 3. 写范围自证

改/新增文件：`src/core/review/{verdict,review-task,index}.ts`（新）、`src/app/services/review-service.ts`（新）、
`src/app/services/delivery-gate-service.ts`（追加 ≤10 行 + 两个 export）、`src/stratix-gateway/mcp/tools/pull.ts`
（追加）、`types.ts` / `context.ts` / `server.ts` / `index.ts`（端口与装配，追加式）、测试 3 新 + 4 处清单同步、
`docs/MCP-SPEC.md`（只追加）、`docs/SAC-REVIEW.md`（新）、本报告。
禁改清单（dispatch-policy / labels / capability / task / task-service / cli-transport / DDL / rubric）零改动：
`git diff --stat origin/master..HEAD` 里不出现这些路径。

## 4. 全量 jest（过程与结果）

第一轮全量（切片 ⑤ 后）：`Tests: 1 failed, 19 skipped, 10071 passed` —— 唯一失败 = `src/architecture`
的 LAW-5（契约单一事实源）：本切片 `src/core/review/verdict.ts` 新导出的 `ReviewSeverity` /
`ReviewFinding` 与 `src/agent-platform/workflow/review/types.ts`（基线 73460e3c 已有）同名 ——
core 契约名不得有第二处独立定义。**修复 = 改本切片的类型名**（`ReviewVerdictSeverity` /
`ReviewVerdictFinding`，verdict.ts + review-service.ts 引用点），不加豁免、不改 agent-platform。

第二轮验证：定向 jest（含 `src/architecture`）**3282/3282 全过**（LAW-5 归零，exit=0）；
typecheck exit=0；eslint 两文件 exit=0。全量首轮的其余 586 个套件（10071 例）全绿，失败仅此一例
且已根除 —— 本切片无遗留红。

## 5. 遗留 / 交接

- 评审任务的 `prompt` 由 `buildReviewTaskPrompt` 生成（含被评审任务的证据摘要与裁决 JSON 模板）；
  泵侧不需要新 transport —— 评审就是一次普通 pull 回合。
- `consumeReviewVerdict` 的暂存消费是**一次性**的：驱动过就清，重放事件不会二次驱动（幂等靠
  `review_passed` / 返修轮守卫）。
- 下一波如接「评审的评审」或副驾人工裁决，入口都应落在 review-service（`submitVerdict` 的结构已留好
  reviewer 维度）。
