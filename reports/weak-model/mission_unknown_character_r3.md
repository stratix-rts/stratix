# 交付报告 · unknown_character R3：错误码登记目录 + 结构化 details 转正 + 修正 hint 事实

- 编组任务：`mission_1796650494948_11`（P1）· 任务：`task_1796762516479_22`（原轮）、`task_1796763451054_25`（本轮 = R3 返修轮，见 §7）；接 R2 分支的提交 `3bf039f8`（尚未进 master）。
- 角色：筑衡（openclaw 通道）· 模型标识：`newapi/glm-5.4`（取自运行时上下文）。
- 运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；经同一条 `env` 打印 `node -v` = v23.11.1、`npm -v` = 10.9.2（未另做子进程版本探针）。
- 任务号来源：派单文本 + worktree 目录名（两者一致）。主会话当天日记 `memory/2026-12-09.md` 里 `grep -c -F` 命中 0；派单不许调运行中专用实例的 MCP，所以**没有第二来源核实**。
- 耗时以 Stratix 时间戳为准（战场快照：12-09 04:41 派单；交付时间看 commit），不自报起止。机器钟只作旁证：第一条命令的 `uptime` 是 `04:42:03`，最后一轮全量验收开跑是 `04:51:57`。
- 一次通过率：待父会话复核。

## 0. 开工现场（实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796762516479_22/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-unknown-character-r3
$ git -C /home/hotjp/Work/stratix worktree list | grep autopilot/mission-unknown-character-r3
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796762516479_22/worktree  3bf039f8 [autopilot/mission-unknown-character-r3]
```

- `git log --oneline -1`：`3bf039f8 feat(mcp): 在档但被换出活跃副本 ⇒ …（task_1796761030598_19）`；开工 `git status --short` 为空。
- 基线核对：`git rev-parse --short origin/master` = `f0012029`（`3bf039f8` 的父提交），`git log 3bf039f8..origin/master` 为空 —— 无漂移。只读试合并 `git merge-tree --write-tree --name-only origin/master HEAD` 退出码 0、无冲突文件。
- 开工先读了 `stratix-worker-dispatch` 技能。

## 1. 做了什么（合同 A–D；行号抄自 `grep -n`）

| 项 | 落点 | 说明 |
|---|---|---|
| A 登记目录 | `src/stratix-gateway/mcp/types.ts:171`、`src/stratix-gateway/mcp/envelope.ts:61`、`src/stratix-gateway/mcp/tools/common.ts:46` | `McpErrorCode` 加一支；目录紧跟 `unknown_character` 加一项（message / retryable / hint 与合同逐字一致）；`as McpErrorCode` 与「⚠️ 过渡口径」注释删除，常量改成类型标注 |
| B details 转正 | `src/stratix-gateway/mcp/envelope.ts:31`（`McpErrorPayload.details?`）、`:163`、`:175`（`fail` 的 overrides 与放键处）、`:197`、`:214`（`McpToolError` 选项与 `toEnvelope()` 放 details 的那一行）；`src/stratix-gateway/mcp/tools/common.ts:56`（工厂）、`:100`（守门抛出点） | 子类与 `toEnvelope()` 覆写删除，换成普通工厂 `characterNotInActiveInstanceError(characterId, owner, active): McpToolError`；message 与 `details` 三个键的形状与 R2 逐字相同 |
| C hint 修正 | `src/stratix-gateway/mcp/envelope.ts:61`、`src/stratix-gateway/mcp/tools/common.ts:71` | 两处同一句：让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试 |
| D 文档 | `docs/MCP-SPEC.md:2189`、`:2199`、`:1726`、`:1728`、`:301`、`:2207`、`:1310` | 见第 5 节偏差 1–3 |

hint 的事实核对（先量再改）：`src/stratix-gateway/service/boot.ts:775`（⓪-ter 开机即大厅态，显式写 `activeInstanceId = null`）、`:794`（② 世界态恢复：快照 missions + 角色 → store，再从库里补）、`:799`（`restoreWorldFromSnapshot`）—— 与新 hint 一致，旧句「开机自动进入默认沙盒」不成立。

硬性要求逐条：守门的拒绝语义未改（`common.ts:100` 那一档照旧抛错，`task.test.ts` 用例里仍断言零命令发出）；需求门两处借码没碰（`requirement-gate-tools.test.ts:736`、`:737` 的 `not.toContain` 钉子照旧绿）；没给 `details` 的信封形状不变（第 4 节差分）；无新增依赖。

## 2. 改动文件清单（9 个 + 本报告，全部在写范围内）

源码 3：`src/stratix-gateway/mcp/envelope.ts`、`types.ts`、`tools/common.ts`。
用例 5：`src/stratix-gateway/mcp/__tests__/registry.test.ts`、`error-envelope.test.ts`、`task.test.ts`、`chat.test.ts`、`src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`。
文档 1：`docs/MCP-SPEC.md`。报告 1：本文件。

## 3. 用例清单（新增 5 条，改钉 1 条 → 3 条；既有断言只同步了 hint 原文）

| 文件:行 | 用例 | 钉什么 |
|---|---|---|
| `registry.test.ts:228` | 目录里有这一枚码，紧跟 `unknown_character`；目录项逐字一致 | `Object.keys(MCP_ERROR_CATALOG)` 含它、下标 = `unknown_character` + 1；`toEqual` 整个目录项 |
| `registry.test.ts:239` | 不带文案的 `fail(code)` 得到完整四元组 | 不崩；键恰为四个（没有 `details` 键） |
| `registry.test.ts:254` | 守门抛出的是 `McpToolError` 本体 | 原型就是 `McpToolError.prototype`；信封五个键（R2 的 message / details 断言原样保留）；两件工具的 `errors` 已声明 |
| `error-envelope.test.ts:472` | ① `new McpToolError(code, msg, { details })` | `toEnvelope().error` 带 `details`、其余三项不变（只给 details 取目录默认值；显式给了 retryable / hint 则原样带出）；键序 details 在最后；**线上**：真 express + fetch，`structuredContent` 与 `content` 文本两处都带 `details` |
| `error-envelope.test.ts:560` | ② 不给 `details` | 六种形态的 `error` 键排序后恰为 code / hint / message / retryable；`not.toHaveProperty('details')`；序列化文本不含 `details`；**线上**：HTTP 响应文本里没有 `"details"` |
| `error-envelope.test.ts:613` | ③ `fail(code, undefined, { details })` | 同①（其余三项取目录默认值） |
| `task.test.ts:2040`、`chat.test.ts:320`、`character-survives-entity-replace.test.ts:258` | 同步 hint | 只换那一句原文；`error` 仍是 `toEqual` 五个键，`details` 三个键不变 |

## 4. 变异抽检与验收（都做完才写的本报告）

### 4.1 变异抽检（改坏 `envelope.ts` → 跑 → `cp` 还原 → `cmp` 逐字节一致，四次还原的 cmp 均为 True）

| # | 改法（diff 已打印对过，改坏的正是预想那一处） | 结果 | 判定 |
|---|---|---|---|
| 1 | 去掉 `toEnvelope()` 放 `details` 的那一行（`:214`） | `Tests: 3 failed, 89 passed, 92 total`；红的是 `task.test.ts` 的 ① 与「大厅态」、`error-envelope.test.ts` 的 ① | **杀死**（合同点名的两处都红） |
| 2 | 删掉目录项（`:61`） | `npm run typecheck` 退出码 2：`src/stratix-gateway/mcp/envelope.ts(50,14): error TS2741: Property 'character_not_in_active_instance' is missing in type '{ invalid_arguments: …; unknown_character: …; character_unbound: …` | **杀死**（编译期守门）。同一变异下 `registry.test.ts` 是 `Test suite failed to run` / `Tests: 0 total`——那是 ts-jest 编译失败，不算运行期杀死，如实记 |
| 3（加做） | `fail()` 去掉放 `details` 的那一行（`:175`） | `Tests: 2 failed, 24 passed, 26 total`；红的是 ① 与 ③ | **杀死** |
| 4（加做） | 没给 `details` 也占一个 `details: undefined` 键 | `Tests: 1 failed, 25 passed, 26 total`；红的是 ② | **杀死** |

### 4.2 信封差分（「除本码外任何信封的形状不变」的证据）

把 `git show 3bf039f8:src/stratix-gateway/mcp/envelope.ts` 与工作区版本各用项目自带的 `typescript` 转成 CommonJS，对**基线目录里 18 枚码 × 7 种调用形态**（`fail` 四种、`new McpToolError` 三种）比对 `JSON.stringify`：`TOTAL 126 DIFF_COUNT 0`。落盘后目录 19 枚码。范围说明：这只证明 `envelope.ts` 的产出字节没变，替换掉的依赖不在证明范围。

### 4.3 验收命令（最后一次改动之后按派单顺序跑；全量之前 `nproc` = 20，`uptime` load 1.32 / 1.23 / 1.28，未与别的重命令并行）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | 无 TS 报错 |
| 1 | `npm run typecheck:app` | 0 | 无 TS 报错 |
| 1 | `npm run typecheck:tests` | 0 | 无 TS 报错 |
| 2 | `npx jest src/stratix-gateway/mcp src/stratix-gateway/service/__tests__ --runInBand` | 0 | `Test Suites: 48 passed, 48 total` · `Tests: 580 passed, 580 total` · 11.789 s |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 31 passed, 31 total` · 6.205 s |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 533 passed, 533 of 534 total` · `Tests: 19 skipped, 8692 passed, 8711 total` · 58.471 s |
| 5 | `git diff --check` | 0 | 空输出；报告是未跟踪文件，暂存后在提交链里再查 `git diff --cached --check` |

- 第 2 条的 `Tests:` 总数：基线 `575 passed, 575 total`（落盘前跑的一次，与 R2 报告一致）→ 落盘后 `580`，**增量 5 = 新增用例数 5**。全量总数 8706（R2 报告）→ 8711，同样 +5。
- 另跑：改动的 3 个源码文件 `npx eslint` 退出码 0。
- 施工中红过：无。中途两次是脚本自身的问题（补丁脚本一条自检断言写错、`envelope.ts` 整批编辑因头注释一行没对上而未应用），都在落盘前修正，不涉及用例或验收。
- 多条命令被通道转成后台会话（`rapid-falcon` / `kind-crest` / `tender-zephyr`），均用 `process poll` 等到 `Process exited` 才继续，没有带着在跑的命令收尾。

## 5. 偏差（请父会话裁决）

1. **「失败信封形状的定义处」不是搜「四元组」能找到的那几行。** 合同 D 第一条让搜「四元组」；`docs/MCP-SPEC.md` 里带这个词的只有 `:301`、`:1726`、`:1728` 与附录 A 的码行，信封形状的真正定义处在附录 A `:2189`（原文不含「四元组」）。做法：在 `:2189` 改成合同给的「四元组 + 可选 `details`（…；v1.22 起）」，并在示例之后补了一段「带 `details` 的失败信封」的形状说明（`:2199`，新加两行，附录 A 的码行因此下移到 `:2207`）。
2. **`:592` 没动。** 该行不涉及 hint 原文（只写了 `retryable:false` 与「信封带 `details`」，仍成立），无从同步。`:301` 与附录 A 的 `:2207` 原本也只是 hint 的半句引述、不含错误事实；按合同补成了 C 的整句。
3. **多改了 `docs/MCP-SPEC.md:1310`（§2.22）半句。** 合同没点名，但那里写着「专用码 … 与结构化 `details` 尚未启用」，本单之后就是假话；改成「专用码 … 尚未启用（结构化 `details` 自 v1.22 起启用；本处的借码不动，仍是过渡口径）」。需求门的借码本身没动。
4. **service 测试文件除 hint 之外还动了三处类型引用。** 合同写「仅第 2 节第 4 条」；但 `character-survives-entity-replace.test.ts:36`、`:74`、`:78` 以类型方式引用被合同 B 删掉的子类 `CharacterNotInActiveInstanceError`，不改则 `typecheck:tests` 红。做法：改成 `McpToolError`（`details` 现在是它自带的字段，`:258` 之外的业务断言一字未动）。
5. **两个类型都删了。** `git grep` 核对：`CharacterNotInActiveInstanceDetails` / `…Envelope` 没有任何测试引用，按合同「否则删掉」处理；三个键的含义挪进工厂的注释（`common.ts:56` 上方）。
6. **`CHARACTER_NOT_IN_ACTIVE_INSTANCE` 常量保留导出。** `tools/task.ts`、`tools/chat.ts` 仍从 `common.ts` 引它，那两个文件不在写范围；只把 `as` 换成类型标注（`common.ts:46`），编译期守门还在。
7. **§5.5「旧行不改」与合同 D 第二、三条。** v1.22 行未发布（`git show origin/master:docs/MCP-SPEC.md | grep -c "v1.22"` = 0），按合同原地改、不加新版本行。v1.20 行是已发布行，合同明写「补半句」，照做后出现两个连续的括号（读起来略拗口），没有擅自合并措辞。
8. **registry 用例从 1 条拆成 3 条。** 合同第 2 节第 1 条列了三件要钉的事，拆成三条独立的 `it`，方便变异后看清是哪一件红。

## 6. 已知限制

- **需求门的两个专用码仍是借码，本单没动**：`requirement_gate_unavailable` / `requirement_gate_not_passed` 仍不在目录里，`requirement-gate-tools.test.ts:736`、`:737` 的 `not.toContain` 钉子照旧；`src/stratix-gateway/mcp/tools/mission.ts` 的借码处未碰。`details` 的机制这次已经通了，登记那两枚码时可以直接用。
- 世界态仍跟着活跃副本走，这一轮没有修它（与 R2 相同）：被换出的角色照样派不了单，只是拒绝的理由、hint 与信封字段说对了。
- 没在真机上重放（不碰运行中的专用实例）：`details` 出到线上的证据只到真 express + fetch 的单测这一层，运行中的专用实例要等发版后才带 `details`。
- 对调用方可见的变化：这一枚码的 `hint` 文案变了（「开机自动进入默认沙盒」→「开机会从快照与库整份恢复名册」）；只认旧 hint 原文的调用方需要同步。
- `fail(code, undefined, { details: undefined })` 按「没给」处理（不出键），用例 ② 钉住了这一口径。

## 7. 返修说明

- 本轮任务号：`task_1796763451054_25`（R3 返修第 1 轮）。来源：派单信封的「任务号」字段 + worktree 目录名，两者一致；数据目录 `world-snapshot.json` 里 `grep -c -F` 命中 0，没有第二来源核实。
- 上一条任务号：`task_1796762516479_22`（§0–§6 记的是那一轮），终态 `failed`，失败码 `write_scope_violation`，越界文件只有 `src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`。
- 原委（原轮交付没有问题，是派单合同自相矛盾）：原轮合同把上面这个文件列进了 `allowedPaths`（合同明许改它的 hint 原文与类型引用），同时把前缀 `src/stratix-gateway/service` 列进了 `forbiddenPaths`（本意是禁 service 源码）。门禁口径是 forbidden 优先于 allowed ⇒ 这个文件怎么改都越界。
- 佐证（本轮只读）：`world-snapshot.json` 对 `task_1796762516479_22` 命中 1 处，记录的是同一段原委（五条验收全 0、全量 8692 过 / 0 失败，终态却是 failed / write_scope_violation）；门禁落码位置 `src/app/services/task-delivery-node.ts:175`（写范围检查 failed ⇒ `failureCode = 'write_scope_violation'`）。
- 本轮做法：内容原样续做。`git cherry-pick 3955cc72281ac6eea5b61f1282747e4078109859` 无冲突，落成本分支提交 `5886669f`（在本节提交之前）；`5886669f` 的树对象与 `3955cc72` 相同（`f4b652d378c242dba27b1796bcb584c7c1920049`），`git diff 3955cc72 5886669f --stat` 为空。不 amend、不改写原提交，原分支 `autopilot/mission-unknown-character-r3` 未改动。
- 与 `3955cc72` 的差异：只有本节，加上开头「任务：」那一行改成同时列出两个任务号。源码、测试、`docs/MCP-SPEC.md` 与 `3955cc72` 逐字节一致，本轮一个字没动。
- 本轮开工现场：HEAD `3bf039f8`、`origin/master` = `f0012029`（与原轮一致；`f0012029..origin/master` 0 个提交，无漂移）、`git status --short` 为空。
- 运行时与身份：Node v23.11.1 / npm 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）；模型标识 `newapi/glm-5.4`（取自运行时上下文的 Current model identity）；返修轮数 1；一次通过率：待父会话复核。
- 验收：本节提交之后按派单顺序跑五条验收命令，实测输出见交付回报（提交后不回写本文件）。派单给的预期值：第 2 条 `580 passed`，全量 `8692 passed / 19 skipped / 0 failed`。
- 写于 2026-12-08T21:04:42Z（`date -u`）。
