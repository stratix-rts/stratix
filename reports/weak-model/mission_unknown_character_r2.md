# 交付报告 · unknown_character R2：在档但被换出活跃副本 ⇒ 自解释错误码 + 名册带活跃副本 + 副本切换日志

- 编组任务：`mission_1796650494948_11`（P1）· 任务：`task_1796761030598_19` · 本轮 R2，无返修。
- 角色：筑衡（openclaw 通道）· 模型标识：`newapi/glm-5.4`（取自运行时上下文）。
- 运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；经同一条 `env` 打印 `node -v` = v23.11.1、`npm -v` = 10.9.2（未另做子进程版本探针）。
- 任务号来源：派单文本 + worktree 目录名；主会话当天日记 `memory/2026-12-09.md` 里 `grep -c -F` 命中 1 处；`world-snapshot.json` 里任务号 0 命中（编组任务号命中 1 处）。
- 耗时以 Stratix 时间戳为准（战场快照：12-09 04:17 派单；交付时间看 commit）。机器钟只作旁证：全量验收开跑时 `04:34:43`。
- 一次通过率：待父会话复核。

## 0. 开工现场（实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796761030598_19/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-unknown-character-r2
$ git log --oneline -3          （开工时 HEAD = origin/master）
f0012029 Merge pull request #174 from stratix-rts/autopilot/mission-unknown-character-root-cause-final
a327986b test(service): 钉「整份替换之后角色守门不丢角色」+ unknown_character 根因复核报告（task_1796759461671_10）
093fe39b Merge pull request #173 from stratix-rts/autopilot/reports-20261209-c
```

- 基线：`git rev-parse --short origin/master` = `f0012029`，`git log HEAD..origin/master` 为空 —— 无漂移。开工 `git status --short` 为空。
- `git -C /home/hotjp/Work/stratix worktree list | grep autopilot/mission-unknown-character-r2`：只匹配到本任务 worktree 一条。

## 1. 做了什么（合同 A–F；行号抄自 `grep -n`）

| 项 | 落点 | 说明 |
|---|---|---|
| A 宿主端口 | `src/stratix-gateway/mcp/types.ts:271`、`src/stratix-gateway/mcp/context.ts:43`、`:189` | `McpHost.findCharacterRecord?`；`CoreMcpHostOptions.resolveCharacter?` 接到它；没给不挂键 |
| B 接线 | `src/stratix-gateway/service/boot.ts:275`（接口）、`:924`（返回）、`src/stratix-gateway/index.ts:399`、`:411` | `booted.resolveCharacter` 原样导出（`:418` 的函数，逻辑未改），两处 `createCoreMcpHost` 都传 |
| C 守门分开报 | `src/stratix-gateway/mcp/tools/common.ts:104`（签名第 4 参）、`:115`（分支）、`:123`（`unknown_character` 照旧） | store 里没有：回查得到 ⇒ `character_not_in_active_instance`；仍没有 ⇒ `unknown_character` 文案逐字不变 |
| D 自述与文档 | `src/stratix-gateway/mcp/tools/task.ts:232`、`:328`、`:506`；`src/stratix-gateway/mcp/tools/chat.ts:63`、`:84`、`:127`；`docs/MCP-SPEC.md:226`、`:227`、`:300`、`:301`、`:591`、`:592` | 见第 6 节偏差 1、4 |
| E 名册带活跃副本 | `src/stratix-gateway/mcp/tools/registry.ts:85`（data）、`:34`（description）；`docs/MCP-SPEC.md:629`、`:650`、`:653` | `active_instance_id` 追加在 `totals` 之后，既有字段与次序不变 |
| F 副本切换日志 | `src/stratix-gateway/service/boot.ts:369`（`startInstanceSwitchLog`）、`:348`（行格式）、`:900`（订阅）、`:910`（`stop()` 退订） | 见第 6 节偏差 2 |

硬性要求逐条：守门拒绝语义未改（该拒照拒，用例里断言零副作用）；`src/core/`、`src/app/` 与 `boot.ts` 之外的 service 源码零改动；`docs/COMMAND-PARITY.md` 未碰；无新增依赖。

## 2. 改动文件清单（15 个，全部在写范围内）

源码 8：`src/stratix-gateway/mcp/types.ts`、`mcp/context.ts`、`mcp/tools/common.ts`、`mcp/tools/task.ts`、`mcp/tools/chat.ts`、`mcp/tools/registry.ts`、`src/stratix-gateway/service/boot.ts`、`src/stratix-gateway/index.ts`。
用例 5：`src/stratix-gateway/mcp/__tests__/task.test.ts`、`chat.test.ts`、`registry-tool.test.ts`、`registry.test.ts`、`src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`。
文档 2：`docs/MCP-SPEC.md`、本报告。`src/stratix-gateway/__tests__/` 未动（没有需要同步的 index 接线用例）。

## 3. 用例清单（新增 10 条，改钉 1 条；既有断言除改钉那条外一条未动）

| 文件:行 | 用例 | 钉什么 |
|---|---|---|
| `task.test.ts:2026` | ① 在档但不在 `state.characters` ⇒ `character_not_in_active_instance` | 走完整分发路径；`error` 五个键 `toEqual`（code / message / retryable / hint / details 三字段），零命令发出 |
| `task.test.ts:2047` | 大厅态 | 活跃副本为 null：文案写「大厅」，`details.active_instance` 保持 null |
| `task.test.ts:2068` | ② 两处都没有 | 仍 `unknown_character`，文案逐字（对照） |
| `task.test.ts:2082` | ③ 宿主没挂 `findCharacterRecord` | 键不存在；被换出的角色仍 `unknown_character`，文案逐字（旧行为） |
| `chat.test.ts:294` | 同①，走 `stratix_chat_send` | `toEnvelope()` 带 details；一轮对话都没跑 |
| `registry-tool.test.ts:155` | `active_instance_id` | 有活跃副本 = 它的 id；大厅态 = null；键次序 |
| `registry.test.ts:203` | 宿主给了 `resolveCharacter` | `host.findCharacterRecord` 存在且按 id 返回 |
| `registry.test.ts:213` | 宿主没给 | 这个键不存在 |
| `registry.test.ts:227` | 过渡码现状钉子 | 目录里还没有这一枚码；抛出仍是完整业务信封；两件工具的 `errors` 已声明 |
| `character-survives-entity-replace.test.ts:272` | 副本切换日志 | 真 boot + 真 core 命令切三次：恰好三行（from / to 两个副本 id +「角色 N → 0」计数）；不含角色名；`stop()` 之后不再记 |
| `character-survives-entity-replace.test.ts:225` | **改钉**（原「现状断言（未修的缺口）」） | 停在别的副本期间 `ch-snap` ⇒ `character_not_in_active_instance`；回查口就是 `booted.resolveCharacter`；不给回查口仍 `unknown_character`；「切回本副本后恢复」留着；文件头注释同步 |

## 4. 变异抽检（写报告之前做；每次改坏后都 `cp` 还原并 `cmp`，退出码均为 0）

| 轮 | 改法 | 结果 | 判定 |
|---|---|---|---|
| 1 | `common.ts:115` `if (record && false)` | `Tests: 0 total`，三个套件 `Test suite failed to run`（ts-jest 编译失败） | 不算杀死，换类型合法的改法 |
| 2 | `common.ts:115` `if (record && characterId === '__mutation_never__')` | `Tests: 4 failed, 75 passed, 79 total`；红的是用例①、大厅态、chat、service 改钉那条 | **杀死**（合同第 6 条要求的两处都红） |
| 3（加做） | `boot.ts:379` 把「整份替换那一帧不更新基线」改成无条件更新 | `Tests: 1 failed, 2 passed, 3 total`；实得 `角色 0 → 0` | **杀死**（证明偏差 2 那条规则不是多余的） |

## 5. 验收（最后一次改动之后按派单顺序跑；全量开跑前 `nproc` = 20，load 1.46 / 0.73 / 0.74，未与别的重命令并行）

| # | 命令 | 基线 | 落盘后 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 0（无 TS 报错） |
| 2 | `npx jest src/stratix-gateway/mcp src/stratix-gateway/service/__tests__ --runInBand` | 0 · `48 passed` · `Tests: 565 passed, 565 total` | 0 · `Test Suites: 48 passed, 48 total` · `Tests: 575 passed, 575 total` · 11.528 s（**增量 10 = 新增用例数 10**） |
| 3 | `npx jest src/architecture --runInBand` | 0 · `5` / `31` | 0 · `Test Suites: 5 passed, 5 total` · `Tests: 31 passed, 31 total` · 5.388 s |
| 4 | `npx jest --maxWorkers=4` | 未单跑 | 0 · `Test Suites: 1 skipped, 533 passed, 533 of 534 total` · `Tests: 19 skipped, 8687 passed, 8706 total` · 58.392 s |
| 5 | `git diff --check` | 0 | 0（暂存后再查 `git diff --cached --check`，提交链里） |

- 全量基线没单跑：上一轮报告在 `093fe39b` + 其新文件上的全量总数是 8696，本轮 8706，差 10 = 新增用例数。
- 施工中红过一次：副本切换日志用例首跑期望「角色 1 → 0」，实得「角色 2 → 0」（见偏差 3）。只改用例的取数方式，实现未动。
- 另跑：改动的 8 个源码文件 `npx eslint` 退出码 0。

## 6. 偏差（请父会话裁决）

1. **新码没有登记进错误码目录，`details` 也不是走 `McpToolError` 自带的 —— 合同 C / D 与写范围互斥。**
   - 卡点：`McpErrorCode` 联合在 `types.ts`（写范围内），但附录 A 的代码侧镜像 `MCP_ERROR_CATALOG` 是 `Record<McpErrorCode, …>` 穷举目录，在 `src/stratix-gateway/mcp/envelope.ts:42`（不在写范围）；`McpToolError` 的选项只有 `hint` / `retryable`，失败信封是四元组，没有 `details`。规范 v1.20 行也写着结构化 `details`「尚未启用」。
   - 实测（临时给联合加一支后跑 `npx tsc --noEmit -p tsconfig.json`，已还原、`cmp` 为 0）：`src/stratix-gateway/mcp/envelope.ts(42,14): error TS2741: Property 'character_not_in_active_instance' is missing in type '{…}'`。不加这一支则 `new McpToolError('character_not_in_active_instance', …)` 在 `common.ts` 直接类型不过。
   - 做法：联合不扩；`common.ts:65` 单点断言类型；`common.ts:68` 的 `CharacterNotInActiveInstanceError`（是 `McpToolError` 子类）覆写 `toEnvelope()` 补 `details`。**线上形状与合同逐字一致**，server.ts 仍按 `instanceof McpToolError` 走业务信封。上一轮同类处境（需求门 R2）是借既有码；这次借码就等于没做「分开报」，所以没走那条路。
   - 代价：目录里查不到这一枚码；只靠 `registry.test.ts:227` 的现状钉子守着。
   - 后续最小修法（需要 `envelope.ts` 的写权限，单独派单）：`envelope.ts:42` 的目录补 `character_not_in_active_instance: { message, retryable: false, hint }`；`types.ts` 的 `McpErrorCode` 加这一支；去掉 `common.ts:65` 的 `as`，钉子用例的 `not.toContain` 改 `toContain`。
2. **「替换前」的计数不取上一帧。** 合同 F 写「a / b 是替换前后的 `characters.length`」，但进出副本是两帧：先 `replaceEntities`（副本 id 还是旧的），再写 `activeInstanceId`。只看上一帧，每一次切换都会打成「角色 0 → 0」（变异第 3 轮的实得）。做法：`boot.ts:338` 认出整份替换那一帧（missions / characters / units / tasks 四类同时换新数组 —— `replaceEntities` 换的是五类，这里取四类做判据），不让它更新基线（`boot.ts:379`）；没有替换、只改副本 id 的切换，基线就是上一帧。局限：若某次普通写入恰好同时换了四类实体的数组，紧接着又切副本，基线会停得更早一帧。
3. **service 日志用例的角色数按开机名册取（实测是 2）。** 该文件各用例共用一个库，第一条用例建的角色写穿进了 characters 表，所以第二条开机是 2 个角色；日志如实记「角色 2 → 2 / 2 → 0 / 0 → 2」。期望值取 `store.getState().characters.length`（切换前），并断言 `≥ 1` 且含 `ch-snap`。
4. **文档比合同点名的多改了几处**：映射表加了两行（`:226` 在档被换出、`:227` 两处都没有 —— 要写清两档一行不够）；附录 A 加一行（`:2205`）；§5.5 追加 v1.22 行（`:1726`）、头部版本号 v1.21 → v1.22（`:3`）。依据是规范自己的 §5.3「新增错误码 ⇒ 附录 A 更新」与 §5.4「实现与规范同一个 PR」。
5. **hint 文案逐字照合同，但有一处与代码注释对不上**：合同写「重启服务（开机自动进入默认沙盒）」，而 `boot.ts` 的「开机即大厅态」一段写的是开机显式落大厅、由 HUD 决定进不进上次的项目。文案没改（合同写明固定），请父会话判断要不要调。

## 7. 已知限制

- **世界态仍跟着活跃副本走，这一轮没有修它**：被换出的角色照样派不了单、对不了话；这一轮只是把拒绝的理由说对、让名册说出活跃副本是谁、给切换留了日志。`stratix_world_snapshot` 没动，仍只给活跃副本的世界态。
- stdio 宿主等没接 `resolveCharacter` 的装配仍是旧行为（被换出 ⇒ `unknown_character`），按合同「没给 ⇒ 行为逐字不变」。
- 回查口不吞异常：`resolveCharacter` 读库失败时，这一条调用会从未捕获异常落成 `-32603`（此前是不碰库的 `unknown_character`）。与 `readSessionsFromDatabase` 的「读口失败不吞」同一口径，没有为了保住旧形状去包一层。
- 对调用方可见的变化：公共 `/mcp` 与副驾 `/mcp/copilot` 两个端点上，「在档但被换出」的角色从 `unknown_character` 变成 `character_not_in_active_instance`（仍是拒绝）。只认 `unknown_character` 的调用方需要补认这一码。两件工具在生产里只有 `mcp/server.ts` 这一条调用路径，没有别的入口会丢 `details`。
- 没在真机上重放（不碰运行中的专用实例）；行为级证据只到真 SQLite + 真 boot 的单测这一层。日志那一行在专用实例上的实际样子，要等发版后看 journal。
