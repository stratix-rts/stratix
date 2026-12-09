# 「需要你」收件箱 S3b-1：HUD 只读收件组件本体 · 执行报告

- 任务号：`task_1796779378078_5`（编组任务 `mission_1796770596007_7` P0 的 S3b-1 切片；取自派单信封【任务工作区】段，与 worktree 目录名一致；未对照数据目录的 `world-snapshot.json`）
- 自报模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）　角色：砌墨
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）
- 开工现场（在本任务目录里执行）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796779378078_5/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/needs-you-inbox-s3b1-hud-component
```

- 基线核对：开工时 `HEAD == origin/master == 6bf50086`，工作区干净，无 master 漂移；施工期间没有出现 Stratix 的 WIP 提交。
- 耗时：以 Stratix 时间戳为准（本报告不自行推算总耗时）。开工时间戳取 Stratix 任务列表里的 `12-09 09:22`；收尾以交付提交的 git 时间戳为准。终轮验收这一轮 `date -u` 实测 `START 2026-12-09T02:00:29Z` → `END 2026-12-09T02:02:23Z`（五条验收命令顺序跑完）。
- 轮数：第 1 轮（非返修）。一次通过率：待父会话复核。

先把状态画清楚：这一单只交组件本体，**没有挂进主屏**。

## 1. 做了什么（一句话）

两个新建文件 + 两份用例：纯视图模型（`needs-you-catalog.ts`，零 DOM 零 IO）把读口回的一份收件箱翻成「数量 → 类别 → 逐条等待时长 → 读不到的数据源说明 → 新鲜度」；`needs-you-inbox.ts` 交 `<strat-needs-you-chip>`、`<strat-needs-you-inbox>` 与 `mountNeedsYouInbox`（依赖面上没有 `dispatch`，默认收起、只有人点芯片才开）。没有改任何既有文件。

## 2. 文件与导出清单（file:line 均取自 `grep -n`）

| 文件 | 行数 | 内容 |
|------|------|------|
| `src/hud/panels/needs-you-catalog.ts` | 457（新建） | 见下表 |
| `src/hud/panels/needs-you-inbox.ts` | 832（新建） | 见下表 |
| `src/hud/__tests__/needs-you-catalog.test.ts` | 466（新建） | 37 条用例 |
| `src/hud/__tests__/needs-you-inbox.test.ts` | 860（新建） | 36 条用例 |
| `reports/weak-model/needs_you_inbox_s3b1_hud_component.md` | 全文 | 本报告 |

`needs-you-catalog.ts`：`:33` `NeedsYouSourceView`、`:38` `NeedsYouInboxSources`、`:46` `NeedsYouInboxData`、`:51` `NeedsYouReadPort`、`:60` `NEEDS_YOU_KIND_LABELS`、`:69` `NEEDS_YOU_BLOCKED_KIND_LABELS`、`:78` `NEEDS_YOU_SOURCE_LABELS`、`:228` `formatWaitingMs`、`:244` `formatNeedsYouClock`、`:255` `formatFreshness`、`:377` `buildNeedsYouViewModel`、`:435` `buildNeedsYouError`；另有 `:141` `NeedsYouItemView`、`:155` `NeedsYouViewState`、`:158` `NeedsYouFreshness`、`:168` `NeedsYouViewModel`，以及文案常量 `:103`–`:134`（未知时长原文、分组说明、空态两句话、0 的说明句、形状不对的说法、`上次成功 · ` 前缀、`NEEDS_YOU_STALE_AFTER_MS = 60_000` 等）。四个契约类型全部 `import type` 自 `core/needs-you`，没有另定义。

`needs-you-inbox.ts`：`:45` `NEEDS_YOU_CHIP_TAG`、`:46` `NEEDS_YOU_INBOX_TAG`、`:49` `NEEDS_YOU_TOGGLE_EVENT`、`:51` `NEEDS_YOU_CLOSE_EVENT`、`:54` `NEEDS_YOU_READ_MIN_INTERVAL_MS = 3000`、`:57` `NEEDS_YOU_UNWIRED_LABEL`、`:274` `StratNeedsYouChipElement`（接口）、`:284` `NeedsYouChipElement`（类）、`:369` `defineNeedsYouChip`、`:379` `StratNeedsYouInboxElement`（接口）、`:387` `NeedsYouInboxElement`（类）、`:574` `defineNeedsYouInbox`、`:587` `NeedsYouInboxDeps`、`:598` `NeedsYouInboxHosts`、`:603` `NeedsYouInboxHandle`、`:622` `mountNeedsYouInbox`。关键位置：`:643` 没接读口的分支、`:680` 落地、`:697` 发起读、`:724` 收尾（旧副本结果作废）、`:746` 定时器、`:761` 立刻读、`:769` 广播处理、`:796` 开合、`:431`–`:432` ESC 的两处监听。全部导出名在 `origin/master` 的 `src tests packages` 里命中 0 处（提交前逐个 `git grep -F` 核对）。

## 3. 用例清单（共 73 条；带范围 jest 基线 36 → 109，增量 73 对得上）

`needs-you-catalog.test.ts`（37 条）：

1. `:89` 合同第 1 条：`formatWaitingMs` 八个取值逐个断言原文；另有档位边界 / 向下取整、非有限数按未知处理两条。
2. `:165` 合同第 2 条：`count` 取 counts 之和（4，不是 items 的 3）、「最久」取自 `oldestWaitingMs`、两组顺序与服务端一致、只列非零类。
3. `:214` 合同第 3 条：`truncatedLine` = `显示 8 / 共 74 项`。
4. `:288` / `:300` 合同第 4 条：`empty` 与 `empty-degraded`（末行是「所以这里的 0 不代表没有事等你」）；另有一条「读不到却没给原因」。
5. `:382` / `:398` 合同第 5 条：`count` 为 null、headline 以「读不到：」开头；带 `last` 时 label 以「上次成功」开头。
6. `:331` 合同第 6 条：`items` 不是数组 ⇒ error 不抛；`test.each` 另有 7 种坏形状。
7. `:363` 合同第 7 条：未知时长那一行恰好是原文且不含数字。
8. `:432` 合同第 8 条：同数据同 `now` 签名相等，换 `now` 后不等。

其余是我补的：钟点与新鲜度（含 60 秒边界、时钟回拨、NaN）、词表冻结、不重排、时长按 `now` 走、`oldestWaitingMs` 为 null、ready 下也列读不到的数据源、`actionText` 的值一律 `String()` 与缺工具名、过期前缀、`last` 的数据源说明留在 error 视图、标题变化让签名变。

`needs-you-inbox.test.ts`（36 条，替身只有 `read` 与 `subscribe`，`jest.useFakeTimers()`）：

9. `:206` 合同第 9 条。 10. `:259` 合同第 10 条。
11. `:339` 合同第 11 条主流程（读还没落地就推进定时器：到点时读在飞，落地后补读，合计 3 次）、`:363` 同一条的另一种走法（中间先落地：定时器直接补读）、`:380` 合同第 11 条「另」。
12. `:447` 合同第 12 条。 13. `:514` 合同第 13 条。 14. `:580` 合同第 14 条。 15. `:599` 合同第 15 条。 16. `:770` 合同第 16 条。 17. `:798` 合同第 17 条。

其余是我补的：绝不自动展开（读完 / 广播变更 / 读失败都不开）、空收件箱徽标是 0、对宿主直接派 ESC、每次打开都读且不受间隔约束、打开时读在飞不重复发、芯片只派一个冒泡 toggle、无关广播不读、`missions` 引用变了也读、定时器到点时读在飞、副本切换不受间隔约束、`instanceId` 可注入、读取中切副本旧结果作废、reject 不是 Error / 同步抛错 / 形状不对、运行时塞进 `dispatch` 也没人调、详情展开收起与重画后保持、分组说明、HTML 转义、面板各区域画了什么、空态两句话、过期标记、收起再展开不重建行、读在飞时卸载、`refresh()` 的三种行为、间隔常量。

18. 变异抽检见下一节。每条用例收尾都断言 `jest.getTimerCount() === 0`。

## 4. 变异抽检（写报告之前做：备份 → 改坏 → `diff` 对一眼 → 跑用例 → 还原 → `cmp`）

| 变异 | 改动的行 | 结果 | 结论 |
|------|----------|------|------|
| M1 `formatWaitingMs(null)` 改成返回 `'0 秒'` | `needs-you-catalog.ts:229` 一处（1 行变 2 行） | `exit=1`，`Tests: 4 failed, 33 passed`；红的是合同第 1 条、合同第 7 条，以及「时长按 now 走」「ageUnknown 与 waitingMs 对不上」两条 | 杀死 |
| M2 去掉节流（变更广播都立刻读） | `needs-you-inbox.ts:787` 一处 | `exit=1`，`Tests: 3 failed, 33 passed`；红的是合同第 11 条（另），以及合同第 12 条、合同第 17 条（这两条恰好依赖节流） | 杀死 |

两处全部杀死，没有存活。每轮之后 `cmp` 源文件与备份一致（`M1 CMP_OK` / `M2 CMP_OK`）。两份测试文件是新建的，基线上不存在，所以红都归因于变异。日志在 `/tmp/ny3b_m1.log`、`/tmp/ny3b_m2.log`。

## 5. 验收命令（最后一次代码改动之后，按派单顺序各跑一遍，严格串行）

| # | 命令 | 退出码 | 关键行 |
|---|------|--------|--------|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三份日志 `error TS` 各 0 处 |
| 2 | `npx jest <两个新文件> src/hud/__tests__/empty-state.test.ts src/architecture --runInBand` | 0 | `Test Suites: 8 passed, 8 total`　`Tests: 109 passed, 109 total` |
| 3 | `npx eslint src/hud/panels/needs-you-catalog.ts src/hud/panels/needs-you-inbox.ts --max-warnings 0` | 0 | 无输出 |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 542 passed, 542 of 543 total`　`Tests: 19 skipped, 8911 passed, 8930 total`　`Time: 70.258 s` |
| 5 | `git diff --check` | 0 | 无输出；暂存后 `git diff --cached --check` 同为 0 / 无输出 |

增量对账：第 2 条的基线（动代码之前，去掉两个新文件）是 `Test Suites: 6 passed`、`Tests: 36 passed`；改后 109，增量 73 = 新增用例数（37 + 36）。第 1 条的基线三段退出码都是 0。第 4 条全量 jest **没有留基线**（动代码之前只跑了合同要求的第 1、2 条），所以只能报改后总数、报不出全量增量。全量之前 `nproc` = 20、load average 1.27 / 1.44 / 1.96。

## 6. 一段真实视图模型的 JSON（第 2 条用例的 `buildNeedsYouViewModel` 输出，`now = generatedAt`）

用 `npx tsx` 直接调源文件导出（脚本 `/tmp/ny3b_dump.ts`）：

```json
{
  "state": "ready",
  "count": 4,
  "headline": "4 项 · 最久 等了 2 分",
  "kindCountsLine": "任务待批准 1 · 编组待确认 1 · 自循环等确认 1 · 地图段被挡 1",
  "timed": [
    {
      "id": "task_approval:t-1",
      "blockedKindLabel": "等批准",
      "kindLabel": "任务待批准",
      "title": "事项 task_approval:t-1",
      "detail": "说明文字",
      "actionText": "处理：task.approve task_id=t-1",
      "waitingLabel": "等了 2 分",
      "ageUnknown": false
    },
    {
      "id": "mission_confirm:m-1",
      "blockedKindLabel": "等裁决",
      "kindLabel": "编组待确认",
      "title": "事项 mission_confirm:m-1",
      "detail": "说明文字",
      "actionText": "处理：stratix_mission_confirm mission_id=m-1 mode=confirm",
      "waitingLabel": "等了 45 秒",
      "ageUnknown": false
    }
  ],
  "unknownAge": [
    {
      "id": "atlas_block:a-1",
      "blockedKindLabel": "等裁决",
      "kindLabel": "地图段被挡",
      "title": "事项 atlas_block:a-1",
      "detail": "说明文字",
      "actionText": "处理：stratix_copilot_status",
      "waitingLabel": "不知道等了多久",
      "ageUnknown": true
    }
  ],
  "sourceNotes": [],
  "truncatedLine": "显示 3 / 共 4 项",
  "freshness": {
    "generatedAt": 1796776200000,
    "label": "生成于 08:30:00（0 秒前）",
    "stale": false
  },
  "signature": "[\"ready\",4,\"4 项 · 最久 等了 2 分\",\"任务待批准 1 · 编组待确认 1 · 自循环等确认 1 · 地图段被挡 1\",[[\"task_approval:t-1\",\"等了 2 分\",\"等批准\",\"任务待批准\",\"事项 task_approval:t-1\",\"说明文字\",\"处理：task.approve task_id=t-1\",false],[\"mission_confirm:m-1\",\"等了 45 秒\",\"等裁决\",\"编组待确认\",\"事项 mission_confirm:m-1\",\"说明文字\",\"处理：stratix_mission_confirm mission_id=m-1 mode=confirm\",false],[\"atlas_block:a-1\",\"不知道等了多久\",\"等裁决\",\"地图段被挡\",\"事项 atlas_block:a-1\",\"说明文字\",\"处理：stratix_copilot_status\",true]],[],\"显示 3 / 共 4 项\",false]"
}
```

## 7. 偏差（原条款 → 做法 → 理由，请父会话裁决）

1. **等待时长按 `now` 外推。** 原条款：headline「X 用 `oldestWaitingMs`」、条目 `waitingLabel`；用例第 8 条写「改一条的 `waitingLabel`（换 `now`）」。做法：`waitingLabel = formatWaitingMs(waitingMs + max(0, now − generatedAt))`，「最久」同样外推；时钟回拨不倒扣。理由：`waitingMs` 是生成快照那一刻的时长，换 `now` 要能让它变，只能按 `now − since` 推；`since` 是实体上已有的时间戳，不是另编的。
2. **第 2 条用例的 `truncatedLine`。** 原条款写「`truncatedLine` 为 null（没有隐藏项时）」，但同一条的数据是 counts 之和 4、items 3 条 —— 按合同自己的公式（count − 显示数 > 0）就有 1 条隐藏，两句自相矛盾。做法：按公式出 `显示 3 / 共 4 项`；另在「不重排」那条里钉住「4 条都画出来 ⇒ null」。
3. **形状检查比合同列的严。** 合同点名 `items` 与 `counts` 缺键；我把「counts 的值不是非负有限数」「`generatedAt` 不是有限数」「`sources` 不是对象」「整段不是对象」也判成形状不对。理由：这些情况下算出来的数字都不可信。
4. **签名是合同字段的超集。** 合同列 `state|count|headline|每条 id 与 waitingLabel|sourceNotes|truncatedLine|stale`；我多放了 `kindCountsLine` 与每条的类别 / 阻塞类型 / 标题 / 详情 / 处理文案。理由：全是未知时长的收件箱里等待文案永远不变，标题或详情改了签名却不变，旧行会一直留在屏上。
5. **error 且没有 `last` 的新鲜度**（合同没说）：`generatedAt = NaN`、label =「还没有成功读到过」、`stale = true`。理由：没有成功读过就不编一个时刻。
6. **error 且带 `last` 的 `sourceNotes`**（合同只说「下面照画」）：沿用 `last` 里读不到的数据源说明，不带「所以这里的 0」那句（error 视图里没有 0）。
7. **定时器到点时读还在飞。** 合同写「到点：有待读就清掉标记并立刻读」。做法：不重复发，待读留着，等在飞那次落地后立刻补读。理由：同一时刻只允许一个读在飞，照字面清掉标记会把这笔待读弄丢。
8. **读取中切副本**（合同只说「同样只允许一个读在飞」）：在飞那次若是为旧副本发的，落地即作废（不上屏、不当 `last`），并立刻按新副本重读。
9. **没接读口时不订阅**（合同只说显示「未接读口」、点了不展开）：按钮 disabled，也不占订阅。理由：一次读都发不出去。
10. **新鲜度的 60 秒边界按字面**：恰好 60 秒是「1 分前」但不算过期（过期口径是「大于」）。
11. **对外形状多了三样**：芯片的 `setUnavailable(text)` 与 `controls` 属性、面板派的 `needs-you-close` 事件。合同只写了 `setView` / `setOpen`；「未接读口」与 `aria-controls` 需要这几个口子。
12. **类名与接口名不同名**（`NeedsYouChipElement` 实现 `StratNeedsYouChipElement`）：同名会触发 `@typescript-eslint/no-unsafe-declaration-merging`。
13. **徽标颜色是我的取法**：> 0 用 `--srf-accent` 作字色，= 0 用 `--srf-text-muted`，`?` 用 `--srf-warn`，未接读口用 muted；文字本身（数字 / 0 / ? / 未接读口）是第一重编码。

## 8. 已知限制与未验证项

- **本单没有挂进主屏**：模板槽位、挂载、`GET /api/needs-you` 读口接线都在下一单。
- **没有真浏览器几何读数**：行折行、省略号、徽标在缩略视角与小屏下的可读性都没有量过，jsdom 不算数；下一单做 A/B。
- ESC 只在焦点落在面板里时生效；点芯片打开后焦点仍在芯片上，此时按 ESC 不会收起。是否把焦点移进面板、要不要文档级 ESC（会和遮挡栈的双关打架），留给下一单的主屏接线定。
- `aria-controls` 从芯片的影子树指向影外的面板 id，跨影子树的 IDREF 浏览器不一定解析得到；待真浏览器用可访问性树核验。
- 空态时标题行与空态组件各画一遍同一句话（按合同字面），是否合并留给 A/B。
- 全量 jest 没留基线（见第 5 节）；基线的第 1、2 条开工时是并行跑的，违反了「重命令不并行」，终轮验收严格串行。

## 9. 施工中红过的命令（原因与修法）

- ESLint：`import/order`（parent 与 sibling 两组之间少空行，`--fix` 补了一行）、`no-unsafe-declaration-merging`（类与接口同名，改类名）。
- jest 编译失败：`jest.fn<T>()` 单泛型在这份 jest 类型里不存在，换成 `jest.fn<Promise<…>, [string]>()`；闭包里赋值的变量被流分析收窄成 never，换成对象 holder。
- 用例自身写错：几条用例在「打开面板触发的读还没落地」时就断言下一次读，补 `await flush()`；第 13 条的 `mockRejectedValueOnce` 原本落在挂载那次读上，挪到首次成功之后；只有一组的用例没把 counts 同步改；详情用例的读口每次现生成数据，换成固定一份。
- 用例咬出了实现的两个错：error 且没有 `last` 时把「四路都读不到」列了出来（已改：没有 `last` 就不列）；读口回的形状不对时视图没带「上次成功」（已改：走 `buildNeedsYouError` 并带上 `last`）。
- 用例咬出一个接线问题：影子树里派发的、不带 composed 的 keydown 走不到宿主，ESC 没收起（已改：影子根与宿主各挂一个监听，接住即停传）。
