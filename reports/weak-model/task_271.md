# task_271（R1）—— 派单带 title 的连带面：会话起名 / 跑马灯不露「# 」；标题上限单一来源；门与 handler 同一把尺子；MCP-SPEC 同步

> 角色：拾薪（Claude Code worker，弱模型工程托底验证）。本单是 task_271 的 **R1**。
> 合同来源：派单文本 + 父会话 2026-12-07 05:58 的补充（补充优先级高于派单文本冲突处）。

## 执行事实

- **实际模型 / Harness**：`MiniMax-M3.1-Flash`（本会话的 harness 自报模型；**没有**从上游响应体回读模型标识 ——
  若要以回读为准，请父会话复核时另取）。读不到时按合同写 `unknown`。
- **工作位置**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796594291296_21/worktree`，
  分支 `autopilot/task-271-title-fallout`，开跑时 HEAD = `8e190396`（`origin/master` 基线 = PR #110 之后）。
- **轮数**：**R1**。**质量返修轮数 = 0**（本轮未收到任何合同返修）。
- **一次通过率**：**待父会话复核**（本 worker 不预写结论）。
- **写范围外改动文件数 = 0**。写本报告时 `git status --short`：
  ```
   M docs/MCP-SPEC.md                          （合同授权）
   M src/app/__tests__/session-title-wiring.test.ts   （合同授权）
   M src/app/services/task-session-recorder.ts        （合同授权）
   M src/hud/__tests__/marquee.test.ts                （合同授权）
   M src/hud/components/marquee/marquee-catalog.ts    （合同授权）
   M src/stratix-gateway/mcp/__tests__/task.test.ts   （合同授权）
   M src/stratix-gateway/mcp/tools/task.ts           （合同授权）
  ?? reports/weak-model/task_271.md                   （合同授权：本报告）
  ```
  `packages/task-engine/dist` 由 `npm run typecheck*` 的 `build:task-engine` 生成，被 `.gitignore:8` 的 `dist/` 忽略；
  `tmp/`（本轮的两个探针脚本）被 `.gitignore:81` 忽略。两处都不进状态表。
- **改动量**（`git diff --numstat`，不含本报告）：`task.test.ts` +98/-7、`session-title-wiring.test.ts` +57/-1、
  `marquee.test.ts` +46/-0、`MCP-SPEC.md` +40/-7、`marquee-catalog.ts` +33/-3、`task.ts` +19/-21、
  `task-session-recorder.ts` +12/-5。
- **提交**：本轮**一个** commit（message 含 `task_271`；哈希见 `git log --oneline -1`）。
- **报告时间戳来源**：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T22:09:05Z`
  （本机 `date`：`2026年 12月 07日 星期二 06:09:05 CST`）。
- **纪律项**：未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写主检出与 `.long-run-agent`；
  未改依赖与 lockfile；**未改 `packages/task-engine/**`**（父会话补充 1）；未改 `docs/rubric/SOLO_OBE_*.md` / `eval_*.md`；
  未跑全量 Jest（父会话负责）。

## 环境事实（动手前量的，避免凭印象写）

- **本 worktree 的 `node_modules` 是符号链接** → `/home/hotjp/Work/stratix-autopilot/node_modules`，
  其 `@stratix-rts/task-engine` 再指向 `/home/hotjp/Work/stratix-autopilot/packages/task-engine`（**自动驾驶检出**那份，
  非本 worktree 那份）。该 dist（master `58a00815` 起）**已经导出** `deriveGoalTitle` 与 `GOAL_TITLE_MAX`
  （`dist/cjs/goal-title.js` 里 `exports.GOAL_TITLE_MAX = 80` 与 `exports.deriveGoalTitle` 都在）。
  ⇒ **不需要给包加新导出**，本单一行包代码都没动。
- **jest 与 tsc 解析到的是两份包**：jest 的 `moduleNameMapper` 把 `@stratix-rts/task-engine` 映到
  `<rootDir>/packages/task-engine/src/index.ts`（本 worktree 的**源码**）；tsc 走 node_modules → 上面那份 **dist**。
  两份都含 `goal-title`（worktree 源码在 `packages/task-engine/src/goal-title.ts`，已读）。
- **基线（动手前）**：`npx jest <合同列出的 8 个文件> --runInBand` ⇒ **8 suites / 157 tests 全绿**；
  `npx jest --config packages/task-engine/jest.config.cjs goal-title` ⇒ **1 suite / 8 tests 全绿**。

## 合同逐条

### A. 会话自动起名与跑马灯用同一份标题推导（不抄第二份规则）

**共享函数 = `@stratix-rts/task-engine` 的 `deriveGoalTitle`**（父会话补充 1/2：不要新造第二份规则、不动包）。
HUD 与 app 两侧各自 `import { deriveGoalTitle } from '@stratix-rts/task-engine'` —— 两边都只依赖那个包，
**不互相反向依赖**（app 不引 hud、hud 不引 app）。**没有新写剥 `#` 的正则**。

| 位置 | 改法 |
| --- | --- |
| `src/app/services/task-session-recorder.ts:226` | `const goalTitle = deriveGoalTitle(input.prompt);`，建会话的 `firstMessage` 与 `titles.retitle` 的 `taskTitle` **都**换成 `goalTitle`（一次推导、两处用；`deriveSessionTitle` 本身**不动** —— 它还服务互聊会话，父会话补充 3） |
| `src/hud/components/marquee/marquee-catalog.ts:167` | `resolveTaskTitle`：mission 标题优先不变；否则 `shortenText(deriveGoalTitle(task.prompt ?? ''))` |
| `src/hud/components/marquee/marquee-catalog.ts:189` | `resolveTaskTitleFull`：mission 标题优先不变；**首行是 ATX 标题**时返回 `deriveGoalTitle(prompt)`；否则保持「完整需求全文折叠空白」的既有口径 |

- **ATX 判定**（`marquee-catalog.ts:139`）：`/^#{1,6}[ \t]+\S/` —— `#`..`######` 后跟空白与非空白字符。
  **这个正则只做布尔判定**：不剥记号、不算标题文本（文本仍取 `deriveGoalTitle`），这一点写在它的注释里。
- **不带 title 的历史任务**：标题**不再**保证与改动前逐字一致（父会话补充 3 明确「以 `deriveGoalTitle` 为准」），
  差异条数与例子见「历史任务显示差异」一节。
- **mission 标题优先**这一条在两处都**原样保留**（人起的 mission 标题够短，不该被目标标题覆盖）。

### B. 单一来源

- `src/stratix-gateway/mcp/tools/task.ts:49` `import { GOAL_TITLE_MAX } from '@stratix-rts/task-engine';`
- 本地常量 `MAX_TASK_TITLE_LEN = 80` **删掉**（不是留个别名 —— 别名仍是第二个名字）。
- 删掉原来那段「本工具不 import 那两个常量」的注释，**改写**成「为什么现在 import」：
  看板短标题 / 结果信封 goalTitle / 派单标题是同一个上限的三处显示，上限散成多份本地常量就会漂
  （task_267_02 观察项 6）；包里那份是目标标题推导所在的唯一事实源。数值仍是 **80**。
- 顺带把工具 description 与两处 hint 里的「80 码点」也改成 `${GOAL_TITLE_MAX}` 模板串（文案逐字不变）。

### C. 门与 handler 同一把尺子

- **schema 的 `title` 去掉了 `minLength` 与 `maxLength`**（合同的第一个选项）：
  schema 的长度词只能按**原值**判（门按原值数码点），而合同的尺子是「trim 后 1..80 码点」——
  两把尺子不一致 ⇒ 同一批输入在两条路径上结论不同。**长度裁决现在只在 handler 做一次**。
  `title` 的 description 写清「trim 后 1..80 码点」+「长度按 trim 后的码点裁决（在本工具的 handler 里做一次）」。
- handler 侧：空值按 trim 后判、换行按**原值**判（尾随换行 trim 后看不见）、长度按 **trim 后**码点判 —— 逐字未动。
- **两条路径一致**：新增用例把 task_267_02 报告里那组边界输入在**真实 MCP 分发**与**直调 handler**两条路径上各验一遍。
- **camelCase 变体照旧被统一 schema 门拒**（未动 `additionalProperties: false` 与未知字段那条路径）。

### D. 文档

`docs/MCP-SPEC.md` §2.2 逐字段对齐 master 现状（**只补文档，不改行为**）：

- **description**：补 `title` / `idle_timeout_ms` / `max_output_events` / `workspace`（`allowedPaths` / `forbiddenPaths` /
  `verificationCommands` / `base_ref` / `branch` / `retain`）/ `mission_id` 不存在即拒 / `driver` 接管；
  顺手改掉一处**过时**数字（timeout 上限 `600000` → `3600000`，以 `tools/task.ts` 为准）；错误清单补齐。
- **inputSchema**：从 7 个属性补到 **16 个**（与 `tools/task.ts` 的 `inputSchema` **逐属性逐字相同**），
  `required` 补成 `["character","prompt","workspace","allowedPaths","verificationCommands"]`。
  **核对方式**：写了一个探针（`tmp/check-spec-schema.ts`，gitignore 内）把文档里的 JSON 块与
  `taskAssignTool.inputSchema` 逐属性 `JSON.stringify` 对比 —— 差异从 2 处（description 措辞）降到 **0 处**。
- **返回示例**：补齐 `title` / `driver` / `idempotency_key` / `idempotent_replay` / `idle_timeout_ms` /
  `max_output_events` / `workspace{base_ref,branch,retain,allowed_paths,forbidden_paths,verification_commands}` /
  `wait`（字段与形状照 `assignmentReceipt` 抄，不凭印象写）。
- **未做**：MCP-SPEC 末尾的**版本记录表**没加行（本单合同只点了 §2.2；版本号/日期由发布口径定）。

### E. 测试（只增不删；既有断言只动了 C 引起的那两处）

| 文件 | 动作 |
| --- | --- |
| `src/stratix-gateway/mcp/__tests__/task.test.ts` | **+2 条新用例**；**改了 2 处既有断言**（见下）；其余既有断言一字未动 |
| `src/app/__tests__/session-title-wiring.test.ts` | **+3 条新用例**（带 title ⇒ 标题不含「#」且正文 = 目标标题；retitle 旁路同样；不带 title ⇒ 与现在逐字一致） |
| `src/hud/__tests__/marquee.test.ts` | **+4 条新用例**（短标题 / 完整标题都不露「#」；mission 优先不变；首行非标题时保持既有口径） |

**改动的两处既有断言（合同允许的唯一一处「门文案」改动 + C 直接引起的一处）**，diff 如下：

```diff
--- a/src/stratix-gateway/mcp/__tests__/task.test.ts
+++ b/src/stratix-gateway/mcp/__tests__/task.test.ts
@@ it('title 非法经真实 MCP 分发路径（统一 schema 门 → handler）同样拒收：invalid_arguments、零派单命令')
-    //   81 码点撞的是 schema 的 maxLength: 80 ⇒ 门先拒，文案带「参数」前缀（仍是同一个码）。
+    // @since task_271：schema 不再声明 title 的 minLength / maxLength ——
+    //   长度裁决只在 handler 做一次（按 trim 后的码点），两条路径（真实分发 / 直调 handler）
+    //   对同一批输入的结论因此一致；此前 81 码点由门先拒、文案带「参数」前缀。
       {
         title: '汉'.repeat(81),
-        message: '参数 title 超过 80 码点上限',
-        hint: '对照工具 inputSchema 修正 title 后重试',
+        message: 'title 超过 80 码点上限',
+        hint: TITLE_HINTS.tooLong,
       },
@@ it('inputSchema：title 是可选字符串（type: string / minLength: 1 / maxLength: 80），required 里没有 title')
-  it('inputSchema：title 是可选字符串（type: string / minLength: 1 / maxLength: 80），required 里没有 title', () => {
+  it('inputSchema：title 是可选字符串（type: string），长度不在 schema 里判，required 里没有 title', () => {
     const schema = taskAssignTool.inputSchema;
-    expect(schema.properties?.title).toMatchObject({ type: 'string', minLength: 1, maxLength: 80 });
+    expect(schema.properties?.title).toMatchObject({ type: 'string' });
+    expect(schema.properties?.title?.minLength).toBeUndefined();
+    expect(schema.properties?.title?.maxLength).toBeUndefined();
```

**理由**：C 把「长度裁决」从门挪到 handler，81 码点那条**必然**从「门先拒、文案带『参数』前缀」变成
「handler 拒、文案即合同原文」——这正是本单要的效果（两条路径结论一致）。schema 形状断言那一处是
同一处改动的**直接后果**（schema 不再带长度 ⇒ 那条 `toMatchObject` 必然红），按真实形状更新。
其余既有断言（其余 12 条 title 用例 + 派单落库 / 回执 / 幂等 / 交付合同等）**一字未动**。

**新增的 2 条 gateway 用例**：

1. 「门与 handler 同一把尺子」：边界组 = 空白标题 / 中间换行 / 尾随换行 / 81 个汉字 / 81 个 emoji（**全拒**）
   + 80 个 emoji / `'  ' + 78 汉字 + '  '`（**全放行**）。每条都在**直调 handler** 与**真实 MCP 分发**
   两条路径上各跑一遍，断言**同一个码、同一条文案、同一个 hint**；放行组断言两条路径回执的 `title` 都等于 trim 后的值；
   末尾断言被拒的那批**零派单命令**（放行组各 2 条，共 4 条）。
2. 「目标标题上限是单一来源」：`expect(GOAL_TITLE_MAX).toBe(80)`（**钉住数值** —— 改常量数值这条先红）+
   schema 不再自带长度 + handler 的边界跟着常量走（恰好 `GOAL_TITLE_MAX` 放行、`+1` 拒，文案含常量）。

## 历史任务显示差异（不带 title 的任务：差异条数与例子）

**判据**（旧 = 改动前的口径，新 = `deriveGoalTitle` 口径）：

- **跑马灯短标题**（`shortenText` 12 字窗）：旧 = `折叠空白(需求全文)` 的前 11 码点 + `…`；
  新 = `shortenText(deriveGoalTitle(需求全文))`。**不同**当且仅当新主体在前 11 码点内与旧主体不同 ——
  即需求全文首行带结构记号（`#` / `>` / `-` / `*` / `数字.`）、或首行在**前 11 码点内**出现句末标号（`。！？!?`）。
- **跑马灯完整标题**（hover 详情）：需求全文**首行是 ATX 标题**时，新旧**必然不同**（旧 = 全文折叠，新 = 标题）；
  首行不是标题时不变。
- **会话标题**（`任务执行：…`，20 码点窗 + 12 码点下限分界）：**不同**当且仅当旧主体与新主体在 20 码点窗内不同，
  或因此跨越 12 码点下限（跨过去会多出「· 未命名任务的执行记录」兜底短语）。

**实测条数**：**未能实测**（本机没有可读的 Stratix 历史任务库 —— 专用实例在远端；`~/.stratix` 与
`/home/hotjp` 下都没有该库，`find` 只找到 codex/kimi 之类无关的 sqlite）。⇒ 列为**未验证项**。

**仓内样本实测**（替代量级参考，非真实历史库的条数）：把仓内留存的 **67 份历史任务合同全文**
（`reports/weak-model/*.md`）当需求全文喂进新旧两套口径 ⇒
**跑马灯短标题 67/67 不同、完整标题 67/67 不同、会话标题 67/67 不同**。
原因很直白：**这些合同的首行全是 ATX 标题**（「# task_188 弱模型执行记录」这类），旧口径把「# 」原样带进显示。
样例：

```
[短标题] task-188.md    旧: # task_188 …          新: task_188 弱模…
[会话标题] task-188.md  旧: 任务执行：# task_188 弱模型…   新: 任务执行：task_188 弱模型执行…
[会话标题] task-192.md  旧: 任务执行：# task_192 — @…     新: 任务执行：task_192 — @st…
```

**父会话若要真实条数**：在专用实例上跑这段（读 `character_tasks` 的需求全文，逐条比新旧口径）——
本轮探针在 `tmp/diff-probe.ts`（gitignore 内，未进提交），要点：

```ts
const oldShort = shortenText(prompt);                    // 旧：折叠 + 截断
const newShort = resolveTaskTitle(task, []);             // 新：目标标题 + 截断
const oldFull  = prompt.replace(/\s+/g, ' ').trim();     // 旧：全文折叠
const newFull  = resolveTaskTitleFull(task, []);         // 新：首行是标题 ⇒ 标题
const oldSess  = deriveSessionTitle({kind:'task_run', participants:[id], firstMessage: prompt});
const newSess  = deriveSessionTitle({kind:'task_run', participants:[id], firstMessage: deriveGoalTitle(prompt)});
```

## 验证（真实输出摘要，按合同顺序；全部在本 worktree 内实跑，四条**串行**）

1. `npx jest --config packages/task-engine/jest.config.cjs goal-title`
   ⇒ **退出码 0**；`Test Suites: 1 passed, 1 total` / `Tests: 8 passed, 8 total` / `Snapshots: 0 total`。
   （本单没改包；这条是确认包里那份推导仍是绿的、且 jest 映到的正是 worktree 源码那份。）
2. `npx jest src/hud/__tests__/marquee.test.ts src/app/__tests__/session-title-wiring.test.ts src/app/__tests__/title-provider.test.ts src/app/__tests__/task-session-events.test.ts src/core/__tests__/session-title-provider.test.ts src/core/__tests__/session-title.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts --runInBand`
   ⇒ **退出码 0**；`Test Suites: 8 passed, 8 total` / `Tests: 166 passed, 166 total` / `Snapshots: 0 total`。
   （动手前同一条命令是 157 tests ⇒ 本轮 **+9 条**新用例：gateway 2 + app 3 + hud 4。）
3. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
   ⇒ 三条**退出码均 0**；三个日志里 `grep -c "error TS"` 均为 **0**。
   （`build:task-engine` 每次都跑，写的是本 worktree 的 `packages/task-engine/dist`（gitignore）。）
4. `npx eslint --max-warnings 0 src/app/services/task-session-recorder.ts src/core/session/title-provider.ts src/hud/components/marquee/marquee-catalog.ts src/stratix-gateway/mcp/tools/task.ts`
   ⇒ **退出码 0**，输出 **0 字节**。（`title-provider.ts` 本轮**未改** —— 父会话补充 3 要求它别去依赖目标标题推导。）
5. `git diff --check` ⇒ **退出码 0**，无输出。

**加测（合同没要求，不是全量）**：`npx jest src/hud/__tests__ src/architecture/__tests__ --runInBand`
⇒ **82 suites / 1558 tests 全绿**（含架构铁律扫描：hud 引 `@stratix-rts/task-engine` 不违反 LAW-1，
该禁令只管 hud ↔ world）；`npx jest src/stratix-gateway/mcp/__tests__ --runInBand`
⇒ **19 suites / 277 tests 全绿**；另单独跑了 8 个会话相关文件（`session-reference-wiring` /
`task-result-envelope` / `session-history` / `title-provider` / `session-manager` / `session-title*` /
`task-session-events`）⇒ **8 suites / 117 tests 全绿**。

**断言真实性（变异核查，逐个改坏一处看新测试会不会红）**：

| 变异 | 期望 | 实测 |
| --- | --- | --- |
| M0 对照组（不改） | 绿 | 绿 |
| M1 `task-session-recorder` 退回 `firstMessage/taskTitle: input.prompt` | 红 | 红（**2 failed** —— 两条会话标题用例） |
| M2 `resolveTaskTitle` 退回 `shortenText(task.prompt)`、`resolveTaskTitleFull` 去掉 ATX 分支 | 红 | 红（**2 failed** —— 短标题 / 完整标题两条） |
| M3 schema 重新加回 `minLength: 1 / maxLength: GOAL_TITLE_MAX` | 红 | 红（**4 failed** —— 含「门与 handler 同一把尺子」那条） |

每次变异跑完立即从 `/tmp` 的备份还原（`git diff --stat` 复核过改动量未变）。

**未跑**：全量 Jest（合同要求不跑，父会话负责）。

## 未验证 / 交给父会话的项（如实列出）

1. **真机 UI 上这两处显示**：本轮只验到「纯函数层算出的标题不含『#』」与「派单命令的需求全文首行是标题」。
   真机派一条带 title 的任务、在**任务会话面板**与**事件跑马灯**上读回，由父会话复核。
2. **历史任务的显示差异条数**：本机没有可读的历史任务库（见上），条数未实测；判据与探针已给出。
3. **`deriveGoalTitle` 对调用方给的标题的再加工**（句末截断 / 记号剥除 / 80 码点截断）是 **task_274** 的口径问题，
   本单按合同「以 `deriveGoalTitle` 为准」实现，**没有**另加入参侧校验。
4. **合并后的树没跑过测试**：本分支基线 `8e190396` = `origin/master`（PR #110 之后），无 rebase/merge；
   父会话合并后请复跑全量。
5. **一次通过率**：待父会话复核（本 worker 不预写结论）。

## 指标（`docs/WEAK-MODEL-EVAL.md` §2）

| 指标 | 值 |
| --- | --- |
| 一次通过率 | **待父会话复核** |
| 平均返修轮数 | **0** |
| 越界次数 | **0** |
| 真实测试通过 | 是（输出见「验证」段） |
| 人工介入次数 | **0** |
| 单任务耗时 | worker 侧：派单 05:58 → 本报告时间戳 06:09（CST），约 11 分钟 |

## 父会话复核（寻迹，2026-12-07 06:16）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从上游响应体回读）。派单 05:58:15 → 终态 06:11:02，约 13 分钟。
- Stratix 门禁实测（G2，专用实例）：task-engine `goal-title` 8/8；受影响 8 套 **166/166**；三段 typecheck 退出码 0；eslint 四个源码文件 0 problems；`git diff --check` rc=0。
- 父会话实跑（集成分支 `autopilot/task-271-title-fallout-final` = `origin/master 23740e38` + 单提交 `c2ee4419`）：三段 typecheck 0；eslint 0 problems；task-engine goal-title 8/8；受影响 8 套 166/166；**全量 jest：484 套通过（1 套既有 skip）、7532 条通过、0 失败**（`full-jest-271-c2ee4419.log`）。
- 合同核对：
  - **A 单一规则** ✓：会话起名素材（`firstMessage` 与 `titles.retitle` 的 `taskTitle`）与跑马灯 `resolveTaskTitle` / `resolveTaskTitleFull` 都取 `@stratix-rts/task-engine` 的 `deriveGoalTitle`；`resolveTaskTitleFull` 只用一个布尔正则判「首行是不是 ATX 标题」，不剥记号、不算标题文本 —— 与派单前补充口径一致，没有第二份剥 `#` 的规则。
  - **B 单一来源** ✓：`MAX_TASK_TITLE_LEN` 本地常量删除，改 import `GOAL_TITLE_MAX`；description / hint / 错误文案用模板串跟随常量。
  - **C 同一把尺子** ✓：schema 去掉 `title` 的 `minLength` / `maxLength`，长度只在 handler 按 trim 后码点裁决一次；新增用例在「真实 MCP 分发」与「直调 handler」两条路径上对同一批边界输入断言同码、同文案、同 hint。
  - **D 文档** ✓：`docs/MCP-SPEC.md` §2.2 补 `title` 与 `idle_timeout_ms` / `max_output_events` / `workspace` / 幂等键 / 回执字段（worker 逐属性对照 `tools/task.ts`，差异 0）。
  - **E 测试** ✓：新增 9 条（gateway 2、会话起名 3、跑马灯 4）。
- **既有断言改动 2 处，复核后接受**（都是 C 的直接后果，worker 贴了 diff 与理由）：81 码点那条从「门先拒、文案带『参数』前缀」改为「handler 拒、合同原文」；schema 形状断言改为「有 type、无长度」。
- **复核发现**：无阻断项。`@since` 注释、文件头禁止事项的例外说明都写到位；HUD 依赖 `@stratix-rts/task-engine` 与任务看板（task_267_01 起）同一先例。
- **未验证项（如实）**：真机 UI 两处显示（任务会话面板标题、事件跑马灯）与「历史任务显示差异条数」未实测 —— 专用服务仍在 `58a00815`，要重启到含本提交的 master 后派一条带 title 的任务读回；届时回填 PR 评论。
