# Worker 报告：MCP stratix_world_snapshot 投影 notices（拒因对外可见）

任务号：task_1797178408926_16（派单文本原样；核实情况见下「任务号核实」）
分支：stratix/task_1797178408926_16
worker：负暄（openclaw 通道）

## 开工现场（派单要求贴的输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797178408926_16/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797178408926_16
```

## 自报：实际使用的模型 / 通道

- 模型：newapi/qwen4-35b-a3b（取自本轮运行时上下文的 Current model identity，非伪造）
- 通道：openclaw
- 角色：负暄（Stratix 基础活 worker，绑定本地模型）

## 任务号核实

按纪律从真源核对：`/home/hotjp/Work/stratix-autopilot-data/world-snapshot.json` 里
`grep -c -F 'task_1797178408926_16'` = 0、`grep -c -F '1797178408926'` = 0
（该快照只含 version/savedAt/missions/characters 四键，本任务不在其中）。
派单文本、worktree 目录名、分支名三处一致，按派单任务号原样使用，**未能在快照中核实**。

## 基线与运行时

- 开工基线：分支 HEAD = origin/master = `e680c70d`，`git log --oneline e680c70d..origin/master` 为空 —— **无基线漂移**。
- 运行时钉住：`.mise.toml` / `.nvmrc` = node 23.11.1；开工实测 `node -v` = v23.11.1、`npm -v` = 10.9.2；
  全部验收命令前缀 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`。
- 类型解析证明：`npx tsc -p tsconfig.json --noEmit --listFiles | grep task-engine/dist` 命中的是
  本 worktree 的 `packages/task-engine/dist/cjs/*.d.ts`（未借自动驾驶检出的旧 dist）。

## 先读源码的结论（notices 的真实来源）

- `WorldState.notices: Notice[]`（src/core/types.ts:1560），Notice 字段 id/level/text/createdAt/expiresAt/source?/missionId?（src/core/types.ts:1108-1129 一带）。
- WS 推流面：world-sync 协议校验 WorldState wire 时要求 `notices` 数组在位（src/stratix-gateway/api/websocket/world-sync/protocol.ts:567）；HUD 消费的 snapshot 即 WorldState 全量投影，notices 随流直出。
- 过期剔除：core 只在**写入时**剪枝（src/core/store.ts:249 `pruneNotices`：`filter((n) => n.expiresAt > now).slice(0, MAX_NOTICES)`；pushNotice 前置插入、新在前，src/core/store.ts:310-311）——读取时刻队列里仍可能躺着未剪的过期项，所以 MCP 投影必须在调用时按 `expiresAt > now` 现滤。
- 既有列口径：world.ts 各段条目列名一律 snake_case（character_id / created_at / unit_count / agent_kind），可空字段回 null 不编造（unit.characterId ?? null）。

结论：notices 来源（WorldState.notices）就在本工具已注入的 `host.getWorldState()` 上，**不需要动写范围外任何文件**。

## 改动（一个 commit，全部在写范围内）

### src/stratix-gateway/mcp/tools/world.ts

- :34 `DOMAINS` 词表增 `notices`（schema 枚举经 :209 `enum: [...DOMAINS]` 自动同步到 tools/list）。
- :42 新增 `DEFAULT_DOMAINS`（既有四段）：缺省段不含 notices，缺省载荷形状对既有调用方零变化。
- :335-356 handler 增 notices 投影段：`filters.domains.includes('notices')` 时现读现算，
  按 `expiresAt > now` 滤除过期项（:341），列口径 level / text / source / created_at / expires_at
  （:348-354，source 缺省回 null :352），复用既有 `section()` 的 limit 截断与 truncated 标记，
  `totals.notices` = 滤除后总数（:343）。顺序沿用 WorldState.notices 既有顺序（新在前）。
- 工具 description 与 filters.domains 的 schema description 同步写明 notices 段语义。

### src/stratix-gateway/mcp/__tests__/world.test.ts

新增 5 条用例（:217-318），makeState 增 notices 参数（缺省空数组，既有用例零改动）：

- :219 投影未过期项：五列口径逐字段断言 + source 缺省回 null + 列集合精确等于五列（不含 id/missionId）。
- :259 过期项默认滤除：expiresAt 已过期的不进 items、不进 totals。
- :273 limit 生效：5 条未过期 + limit 2 → returned 2 / total 5 / truncated true。
- :292 notices 不在缺省四段：缺省调用无 notices 段、totals 无 notices 键、四段计数照旧（钉住「缺省形状不变」决策）。
- :305 filters schema 有 notices：inputSchema 的 domains 枚举与 description 都含 notices。

## 验收（最终轮，最后一次代码改动之后按派单顺序重跑；只抄这一轮输出）

1. `npm run typecheck` —— **EXIT=0**，日志中 `error TS` 计 0 条（/tmp/task_1797178408926_16_final1.log）。
2. `npx eslint src --max-warnings 200` —— **EXIT=0**，日志除 EXIT 行外零输出（无 warning/error）（final2.log）。
3. `npx jest --silent` 全量 —— **EXIT=0**（final3.log），汇总逐字：

```
Test Suites: 1 skipped, 724 passed, 724 of 725 total
Tests:       19 skipped, 11784 passed, 11803 total
```

- 目标套件 `world.test.ts`：改前基线 9/9 过；改后 14/14 过（新增 5 条全绿）。
- 全量 19 skipped / 1 skipped suite 为既有状态，非本次引入。
- 句柄丢失说明：全量 jest 跑到一半时 exec 句柄丢失（Gateway 侧不跟踪），按纪律**未重跑**：
  以 /tmp 重定向日志为退出证据（尾部 `Time: 199.35 s` + `EXIT=0` + Tests 汇总行齐全），
  pgrep 复核无本任务 jest 进程残留，`git status --short` 副作用仅两个预期文件。

## 变异抽检（新用例咬合度）

备份 → 精确替换恰好一处 → diff 确认改上并打印改动行 → 跑 world.test.ts（--verbose，stderr 并入）→ 还原 → cmp。结果：**5 处改上、5 处全部被杀死、0 存活**（日志 /tmp/task_1797178408926_16_mut.log、mut2.log）：

| 变异 | 改坏点 | 杀死的用例 |
|---|---|---|
| expire-filter-always-true | `expiresAt > now` → `expiresAt > 0`（恒真） | 「过期 notices 默认滤除」✕ |
| source-fallback-fabricated | `source ?? null` → `source ?? 'core/unknown'`（编造来源） | 「投影未过期项、列口径…」✕ |
| schema-enum-drops-notices | 枚举 `filter(d => d !== 'notices')` | 「filters schema 有 notices」✕ |
| handler-gate-requires-characters | gate 加 `includes('characters') &&` | 三条投影用例 ✕（14 中 3 红） |
| notices-in-default-domains | DEFAULT_DOMAINS 塞进 notices | 「notices 不在缺省四段」✕ + 既有「默认回四段摘要」✕ |

第一轮脚本另有一条 NOT-APPLIED（替换串与源码不匹配：写了 `'notices' as const`、源码实为 `'notices'] as const`；
且「从 DOMAINS 元组删成员」属类型非法改法——ts-jest 带类型检查会整套件编译失败、不算杀死），
已换成上表两条类型合法的等价变异补跑。抽检后 `git status --short` 与开跑前 diff 无输出、源文件 cmp 一致。

## 越界次数：0

`git status --short` 全程仅 `M src/stratix-gateway/mcp/tools/world.ts`、`M src/stratix-gateway/mcp/__tests__/world.test.ts`
（外加本报告）。禁止清单文件零触碰；未 push、未开 PR、未 merge、未写主检出。

## 偏差（原条款 → 做法 → 理由，留给父会话裁决）

1. **「默认只含未过期项」的落点**：实现为 notices 段内按 `expiresAt > now` 现滤（无 include_expired 反向开关——
   SPEC 只要求 limit 入 filters，未要求过期可见开关；过期项是已死信息，恒滤除）。
2. **notices 不进缺省四段**：SPEC 目标是「MCP 面补齐观测、外部可见」，未写明缺省段变更；
   既有调用方（含既有单测钉住的缺省 totals 四键）载荷形状保持不变，要 notices 显式传 `filters.domains: ["notices"]`。
   WS 面已是 notices 的真实消费面，MCP 面补的是「要得到」而非「默认给」。若父会话要求缺省也带，改一行 DEFAULT_DOMAINS 即可（变异表第 5 行证明用例会立刻咬住）。
3. **列名 snake_case**：SPEC 写 createdAt/expiresAt（core Notice 的字段名），投影列按 world.ts 既有列口径
   （tasks 段的 created_at）落为 `created_at` / `expires_at`；SPEC 要求的读源码条目「保持列口径一致」以此为准。
4. **不投影 id / missionId**：SPEC 列的投影字段恰为 level/text/source/createdAt/expiresAt 五列，逐字执行；
   用例显式断言条目不含 id。若外部 driver 需要按 id 去重，需父会话另行裁决扩列。
5. **docs/UBIQUITOUS-LANGUAGE.md 基线上不存在**：按纪律只读找回——在 `/home/hotjp/Work/stratix-docs`
   （分支 docs/product-atlas，`git merge-base --is-ancestor` 判 NOT-IN-MASTER）找到该文件，
   但其中 grep Notice/拒因/快照 均零命中，无可用术语条目；术语口径以 src/core/types.ts:1108-1129 的 Notice 定义为准。
6. **docs/MCP-SPEC.md:338 示例已过时**（写范围外，未改）：该行 domains 枚举仍为四段旧词表。
   建议后续任务把 MCP-SPEC.md 示例同步为五段词表 + notices 缺省语义（一行改动）。

## 未验证项 / 后续建议

- 上条 MCP-SPEC.md:338 的文档同步（写范围外）。
- 真机 MCP 面验证（tools/call 带 `filters.domains:["notices"]` 实调）不在本单验收命令内，未跑；
  schema 同步已有单测钉住（:305），真机验证建议并入下一次 world-sync 验收单。

## 轮数与耗时

- 一次通过（无返修轮）；施工中验收命令无红（变异红是抽检的预期行为）。一次通过率：待父会话复核。
- 耗时：以 Stratix 时间戳为准（不自报起止时刻）。

## 交付清单

- commit ×1（message 含任务号），含 world.ts、world.test.ts、本报告三个文件。
