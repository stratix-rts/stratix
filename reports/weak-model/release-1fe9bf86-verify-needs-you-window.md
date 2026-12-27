# 发版验收核对报告 · 「需要你」收件箱窗口按类别保底 · 专用实例 1fe9bf86（task_1796783960625_6）

- 编组：`mission_1796779051391_1`。本单是只读核对：没改任何源码 / 测试 / 文档，没派单、没取消、没建 / 改 / 确认任何任务，只新建了本文件。
- 角色：筑衡（OpenClaw 通道）；第 1 轮；一次通过率：待父会话复核。
- 自报模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）。
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（`.mise.toml` 钉 `node = "23.11.1"`；每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）。
- 耗时：以 Stratix 时间戳为准。开工 = `stratix_task_list` 里本单的 `startedAt = 1796783960626`（2026-12-09 10:39:20 Asia/Shanghai）；结束时间 = Stratix 落的 `endedAt`，写报告时还没落，不自报。下文几处 `10:4x` 是命令实际打印的本机时钟读数，只供对照，不是 Stratix 时间戳。

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796783960625_6/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-1fe9bf86-verify-needs-you-window
```

- `git rev-parse HEAD` = `1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db`。本地引用 `origin/master` = `1fe9bf86`，`git log --oneline 1fe9bf86..origin/master` 为空（开工时无漂移；没 fetch）。`git status --short` 为空。
- `git log --oneline -3`：`1fe9bf86` Merge PR #189 → `1c13945d` Merge PR #188 → `d2fd5ff3`。
- 任务号真源：`stratix_task_list`（MCP）里 `taskId = task_1796783960625_6`，goalTitle 与本单标题一致，`createdAt = 1796783960625`、`startedAt = 1796783960626`。

## 1. 逐条核对

### 1.1 版本 —— PASS

```text
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796783996268,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db","startedAt":1796782663941,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","distFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044"}}}
```

- `status` = `ok`；`commit` = `1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db`（以 `1fe9bf86` 开头）；`build.taskEngine.fresh` = `true`。
- 进程自报 `startedAt` = 1796782663941（2026-12-09 10:17:43），早于父会话读数一（10:18）。
- PR #188 的合并提交 `1c13945d` 是 `1fe9bf86` 的祖先：`git merge-base --is-ancestor 1c13945d 1fe9bf86` 退出码 0。
- 在线进程确实带着 PR #188 的改动（三条互相独立的证据）：
  1. 在线 `tools/list` 回的 `stratix_copilot_status` description 含「窗口最多 20 条，其中编组待确认最多 8 条、地图段最多 4 条（积压的编组不把批准 / 提问挤出窗口），counts 按全量」；这句话只在 PR #188 之后才有（`git show 1c13945d^1:src/stratix-gateway/mcp/tools/governance.ts | grep -c "编组待确认最多 8 条"` = 0，现树在 `:466`）。
  2. 真机行为：75 条积压只出 8 条（见 1.2；修前规则会出 20 条）。
  3. 修前树里没有 `pickWindow`、也没有 `v1.25`（`1c13945d^1` 上两处 `grep -c` 都是 0）。
- 附带一条口径有限的读数：在本 worktree 跑 `npm run typecheck` 时 task-engine 重建出的 fingerprint `ae8a857d…0844` 与 health 自报的 `sourceFingerprint` / `distFingerprint` 相同。它只覆盖 `packages/task-engine`，不覆盖 `src/`，所以不拿它当「`src/` 改动已上线」的证据。

### 1.2 真机读数 —— PASS（两处口径本轮真机没有 exercise 到，见本节末）

读之前先只读探测，没发 `project.enter`，也没发 `project.exit`：

```text
$ node /home/hotjp/.openclaw/workspace/tmp/ws-probe.mjs        （不带 --enter）
2026-12-09T02:40:25.131Z snapshot #1 seq=28 {"activeInstanceId":"wsp_sandbox","characters":18,"missions":97,"tasks":100,"units":18}
```

实例已在 `wsp_sandbox`，不在大厅态，所以不需要 enter。

```text
$ python3 /home/hotjp/.openclaw/workspace/scripts/stratix-mcp.py stratix_copilot_status '{}'
```

退出码 0，stderr 0 字节；读数时刻 `needs_you.generatedAt = 1796784039082`（2026-12-09 10:40:39）。`data.needs_you`：

- `counts` = `{"task_approval": 0, "mission_confirm": 75, "requirement_gate": 0, "eval_loop": 0, "atlas_block": 0}`
- `items` 条数 = **8**；按 `kind` 计数：`mission_confirm: 8`（别的是 0）
- `oldestWaitingMs` = `166289705`
- 第一条：`id = mission_confirm:mission_1796617749377_37`，`waitingMs = 166289705`，`ageUnknown = false`
- 最后一条：`id = mission_confirm:mission_1796617749490_67`，`waitingMs = 166289592`，`ageUnknown = false`

八条原样（序号 kind id waitingMs）：

```text
0 mission_confirm mission_confirm:mission_1796617749377_37 166289705
1 mission_confirm mission_confirm:mission_1796617749404_46 166289678
2 mission_confirm mission_confirm:mission_1796617749440_52 166289642
3 mission_confirm mission_confirm:mission_1796617749442_55 166289640
4 mission_confirm mission_confirm:mission_1796617749444_58 166289638
5 mission_confirm mission_confirm:mission_1796617749449_61 166289633
6 mission_confirm mission_confirm:mission_1796617749459_64 166289623
7 mission_confirm mission_confirm:mission_1796617749490_67 166289592
```

判：

- `items` 里 `mission_confirm` 的条数 ≤ 8：**8 ≤ 8，成立**。
- `counts.mission_confirm` 大于它：**75 > 8，成立**（全量计数没被窗口截）。`oldestWaitingMs` = 窗口第一条的 `waitingMs`，按全量算没走样。
- `waitingMs` 降序：**成立**（八条逐对非递增）。
- `ageUnknown` 的在后：本次读数里 `ageUnknown` 的条目是 0 条，这一句**空成立**，真机没有 exercise 到。
- 不回填：别的类别计数全 0，窗口是 8 条而不是 20 条，与「不回填」一致。

本轮真机没有 exercise 到的两处口径（都如实记下）：

1. `ageUnknown` 殿后、组内 `id` 字典序 —— 由 core 第 2 组「排序」两条用例守（本轮全过）。
2. 「其它类别的条目全部进窗口」—— 读数时别的类别一条都没有；复现它要建任务挂门，本单禁止。依据 = 父会话读数二 + 单测（core 4b 第 2 条、governance `:678`），这两条单测在 §2 的 m2 / m5 下会红。

附带（合同外）：同一时刻对照 `GET http://127.0.0.1:7724/api/needs-you` 与 MCP（两次读数 `generatedAt` 相差 207 ms）：`items` 的 id 逐条同序相同（8 条）、`counts` 相同、每条的键相同；每条 `waitingMs` 的差恰好都等于那 207 ms。

### 1.3 对照父会话证据 —— 同类

| 读数 | `counts.mission_confirm` | `items` |
|---|---|---|
| 父会话 读数一（10:18:1x） | 76 | 8 条，全是 `mission_confirm` |
| 父会话 读数二（10:3x，造了探针门） | 78（另 `requirement_gate: 1`） | 9 条 = 8 + 1 条 `requirement_gate` |
| 父会话 读数三（10:4x） | 76 | 8 条 `mission_confirm` |
| **本单**（10:40:39） | **75** | **8 条，全是 `mission_confirm`** |

- 与读数一 / 三同类：只有编组积压，别的类别计数全 0。
- 75 对 76 差 1 条，如实照抄；没追查是哪一条离开了待确认状态。
- 读数二那一类本轮没复现（要建任务，本单禁止），见 1.2 末。

「验收口径对照」表 —— **取自父会话证据**（`needs-you-window-fair-share-1fe9bf86-evidence.md` 第 33–38 行，原样抄，本单结论见 §4）：

| 口径 | 结论 | 证据 |
|---|---|---|
| 全局顺序不变（waitingMs 降序、ageUnknown 殿后、组内 id 字典序） | 成立 | core 第 2 组用例未改且全过；读数二里 8 条编组按等待时长在前 |
| 每类上限：mission_confirm ≤ 8、atlas_block ≤ 4、其余不设；总数 ≤ 20；不回填 | 成立 | 读数一 / 三：76 条编组只出 8 条；core 新增用例 4 / 5 / 6 |
| counts / oldestWaitingMs 仍按全量 | 成立 | 读数一：counts.mission_confirm = 76 ≠ items 条数 8 |
| 真机：同一实例下 items 含 8 条 mission_confirm，其它类别的条目全部进窗口 | 成立 | 读数二 |

### 1.4 用例 —— PASS

两份一起跑：

```text
$ npx jest src/core/__tests__/needs-you-summary.test.ts src/stratix-gateway/mcp/__tests__/governance.test.ts --runInBand
Test Suites: 2 passed, 2 total
Tests:       80 passed, 80 total
Time:        4.447 s
```

退出码 0。

`--verbose` 跑 core 那一份：`Tests: 65 passed, 65 total`，退出码 0。第 4 组 3 条 + 4b 组 5 条 = **8 条**，与父会话预期一致。

第 4 组「截断与计数」（`describe` 在 `src/core/__tests__/needs-you-summary.test.ts:281`）：

1. items 是等得最久的 8 条编组 + 3 条任务，共 11 条（编组超出类上限的 17 条不占窗口）
2. counts 按全量算（25 条编组 + 3 条任务），不是截断后的 20 条
3. oldestWaitingMs 是那 25 条里最大的

4b 组「窗口按类别保底：积压的待确认编组不把批准 / 提问挤出窗口（task_1796780416387_8）」（`describe` 在 `:313`）：

1. 两个常量从 ../needs-you 出口取得到，值与合同一致，表是冻结的
2. 74 条编组积压 + 1 条待批准任务 + 1 条需求门 ⇒ 窗口 10 条：最久的 8 条编组、需求门、待批准任务
3. 10 条 Atlas 段 ⇒ 窗口里只有等得最久的 4 条（类上限 4）
4. 不回填：30 条编组、别的类没有 ⇒ 窗口 8 条（不是 20）
5. 总上限仍在：3 条编组 + 25 条自循环（都带 since）⇒ 窗口 20 条，不是 28

governance 那份（`--verbose` 实跑，`Tests: 15 passed, 15 total`）里钉本规则的两条：

- 25 条 pending 编组 ⇒ items 只取 8 条（编组待确认的类上限），counts 按全量（`src/stratix-gateway/mcp/__tests__/governance.test.ts:662`，断言 `toHaveLength(8)` 在 `:673`）
- 积压下批准仍可见：25 条 pending 编组 + 1 条待批准任务 ⇒ items 含那条 task_approval、mission_confirm 恰 8 条（task_1796780416387_8）（`:678`，断言在 `:692`、`:694`）

实现落点（`grep -n` 现值）：`NEEDS_YOU_MAX_ITEMS` 在 `src/core/needs-you/needs-you-summary.ts:172`；`NEEDS_YOU_WINDOW_BY_KIND` 在 `:184`，五类上限在 `:185-189`（`mission_confirm: 8` 在 `:188`、`atlas_block: 4` 在 `:189`）；`pickWindow` 在 `:424`，总上限 `break` 在 `:434`、类上限 `continue` 在 `:435`；`items: pickWindow(items)` 在 `:509`。

### 1.5 文档 —— PASS

```text
$ grep -n "v1.25" docs/MCP-SPEC.md | head -5
3:> **状态**：第一期工具面冻结（Spec v1.25）＋ §6 v2 设计章（**未实现**，见 §6 抬头）　**性质**：规范文档（不含实现代码）
1728:| v1.25 | 2026-12-09 | **「需要你」收件箱窗口按类别保底**（mission_1796779051391_1 S2.5 / task_1796780416387_8；…
```

命中 2 行：第 **3** 行（抬头）、第 **1728** 行。1728 行所在章节是 `### 5.5 版本演进记录（只加不删）`（标题在 `:1722`）。抬头与 §5.5 都有。

### 1.6 父会话数字 —— 转述；全量我没按合同复跑（合同外另跑了一遍，见右列）

| 项 | 父会话（取自证据文件；集成树 = 任务分支 dda18d30 + origin/master 71d3e88a） | 本单（worktree = `1fe9bf86`） |
|---|---|---|
| typecheck ×3 | 0 错误 | 验收清单里自己跑了：3 × 退出码 0，`error TS` 0 / 0 / 0 条 |
| 定向 9 套 129 条 | 全过 | 只跑验收清单的 3 个文件：3 套 88 条全过；另外 6 套没跑 |
| eslint | 0 问题 | 合同外自己跑了同样两个文件：退出码 0，无输出 |
| 全量 | 8865 条 0 失败 | 合同外自己跑了：`Test Suites: 1 skipped, 543 passed, 543 of 544 total`；`Tests: 19 skipped, 8938 passed, 8957 total`；0 失败；退出码 0 |

- 左列是父会话给的，不是我量的。
- 全量两边数字不同是因为不是同一棵树（`1fe9bf86` 在 PR #188 之上还合了 PR #189），套数与条数不能直接相减，我没去对差额；两边都是 0 失败。
- 本单的全量：`npx jest --maxWorkers=6`，跑前负载 2.38 / 2.15 / 1.86，`Time: 51.575 s`，本机时钟 10:46:15 → 10:47:07；跑完 `git status --short` 为空。

### 1.7 只读预期 —— 如实列出

`stratix_task_list '{}'`（`view` 缺省 `active`，`limit` 缺省 20，`next_cursor = null`，没有下一页）回 2 条，都是 `running`：

- `task_1796783960625_6` —— 本单（「发版验收：收件箱窗口按类别保底 · 专用实例 1fe9bf86（mission_1796779051391_1）」，`characterId = character_1796731600171_1`，`createdAt / startedAt` = 2026-12-09 10:39:20）。
- `task_1796782912289_3` —— 「需要你」收件箱 S3b-2：挂进主屏（右栏披露条入口 + 槽位）+ HTTP 读口接线（`characterId = character_1796562375340_2`，`driver = external:xunji`，`createdAt / startedAt` = 2026-12-09 10:21:52）。

除本单外还有 1 个在办任务。没动它。

## 2. 合同外加测：变异抽检（在 /tmp 导出树上做，worktree 没动）

「用例全过」只说明它们能过，不说明规则被删掉时它们会红。所以多做了这一步。

做法：`git archive HEAD | tar -x -C /tmp/rel-nyw_mt`，`ln -s` 主检出的 `node_modules`；导出的 `needs-you-summary.ts` 与 worktree 文件 `cmp` 无差异。先跑基线（`Tests: 80 passed, 80 total`）。每处变异用 python 精确字符串替换（断言恰好命中 1 处），打完用 `diff` 对一眼改动行，再跑 core + governance 两份（`--runInBand`）。跑完 worktree 该文件 sha256 前后同为 `1cee2294ae5df346703cfbc81bf9d17c2eac5ba65ca0270a79c8ddf0534082c2`，`git status --short` 为空；导出树已删。

| 变异 | 改动行 | 结果 | 变红的用例 |
|---|---|---|---|
| m1 编组上限改回 20（`mission_confirm: 8,` → `mission_confirm: NEEDS_YOU_MAX_ITEMS,`） | `188c188` | **杀死**：`Tests: 6 failed, 74 passed, 80 total` | 第 4 组第 1 条；4b 第 1、2、4 条；governance 两条 |
| m2 删掉类上限那一行（`if (taken[item.kind] >= NEEDS_YOU_WINDOW_BY_KIND[item.kind]) continue;`）＝ 回填 | `435d434` | **杀死**：`6 failed, 74 passed` | 第 4 组第 1 条；4b 第 2、3、4 条；governance 两条 |
| m3 Atlas 上限改回 20（`atlas_block: 4,` → `atlas_block: NEEDS_YOU_MAX_ITEMS,`） | `189c189` | **杀死**：`Tests: 2 failed, 78 passed, 80 total` | 4b 第 1 条（常量）、第 3 条（Atlas） |
| m4 删掉总上限那一行（`if (window.length >= NEEDS_YOU_MAX_ITEMS) break;`） | `434d433` | **杀死**：`Tests: 1 failed, 79 passed, 80 total` | 4b 第 5 条（总上限） |
| m5 类上限那一行改成跟总上限比（＝ 修前行为：按序直接取到 20） | `435c435` | **杀死**：`6 failed, 74 passed` | 同 m2 |

5 处全部杀死，0 存活；五次都是用例红，没有一次是 `Test suite failed to run`（不是编译失败式的红）。m4 只让 1 条变红：总上限这一条口径只有 4b 第 5 条守着。

## 3. 验收命令（本 worktree，钉住的运行时，按派单顺序各跑一遍）

| # | 命令 | 退出码 | 输出 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 / 0 / 0 | `error TS` 0 / 0 / 0 条 |
| 2 | `npx jest src/core/__tests__/needs-you-summary.test.ts src/stratix-gateway/mcp/__tests__/governance.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts --runInBand` | 0 | `Test Suites: 3 passed, 3 total`；`Tests: 88 passed, 88 total` |
| 3 | `git diff --check` | 0 | 无输出 |

说明：这三条跑的时候本报告还没建（新文件、未跟踪），第 3 条等于在干净工作区上跑。所以报告写完、暂存之后再查一次 `git diff --cached --check`，结果见交付消息。

## 4. 总判（逐条口径）

| 验收口径 | 本单结论 | 依据 |
|---|---|---|
| 全局顺序不变（waitingMs 降序、ageUnknown 殿后、组内 id 字典序） | 成立；真机只量到「降序」这一半 | 真机八条 `waitingMs` 降序；`ageUnknown` 殿后与组内 `id` 字典序本轮真机没有这种条目，由 core 第 2 组两条用例守（全过） |
| 每类上限：mission_confirm ≤ 8、atlas_block ≤ 4、其余不设；总数 ≤ 20；不回填 | 成立 | 真机：75 条积压只出 8 条。`atlas_block ≤ 4` 与总上限 ≤ 20 真机没数据，由 4b 第 3、5 条守；m1–m5 全部杀死 |
| counts / oldestWaitingMs 仍按全量 | 成立 | 真机 `counts.mission_confirm = 75 ≠ 8`；`oldestWaitingMs = 166289705` = 窗口第一条 |
| 真机：同一实例下 items 含 8 条 mission_confirm，其它类别的条目全部进窗口 | 前半成立；后半本轮真机未 exercise | 前半：恰 8 条。后半：读数时别的类别计数全 0，本单禁止建探针任务；依据 = 父会话读数二 + core 4b 第 2 条 + governance `:678`（m2 / m5 下这两条会红） |
| MCP-SPEC 记 v1.25 | 成立 | `docs/MCP-SPEC.md:3`、`:1728` |

核对 1–7 里没有发现与验收原文不符的地方。一处要父会话知道：「其它类别的条目全部进窗口」这条真机口径，本轮只有父会话读数二那一次读数作证，我没能独立再读一次。

## 5. 偏差与备注（请父会话裁决）

1. **开工流程有一处不合规矩**：把「读 worker 技能」和第一条命令放在同一批并行了（技能要求先读完再敲命令）。那条命令里已经先 `cd` 进任务 worktree，输出里的 `pwd` 是任务 worktree，没跑错目录；之后所有命令都先 `cd`。
2. **合同外多做了四件事**（都不碰 worktree 源码、不碰专用实例状态）：HTTP 与 MCP 对照（1.2）、变异抽检（§2）、eslint、全量 jest（1.6）。合同第 6 条写的是「你没复跑全量」，实际复跑了，左列仍照合同注明为父会话数字。
3. **行号与 worker 报告不一致**：worker 报告写 `governance.ts` 那句 description 在 `:454`；在 `1fe9bf86` 上是 `:466`（PR #188 合并提交 `1c13945d` 上已是 466，是合并后行号挪了，不是内容丢了）。本报告一律用 `grep -n` 现值。
4. **真机读数没发 `project.enter`**：探测时实例已在 `wsp_sandbox`，发了反而是多余的状态变更。
5. **第 4 组第 2 条用例名里还留着「不是截断后的 20 条」这个旧数字**（worker 报告已记；断言本身对）。没动，要改请另行派单。
6. **真机 75 对父会话 76**：差 1 条，没追查是哪一条（见 1.3）。
7. `/tmp/rel-nyw_*` 的日志（MCP 原始读数、各次 jest、变异日志）留在 `/tmp` 供复核；`/tmp/rel-nyw_mt` 导出树已删。
