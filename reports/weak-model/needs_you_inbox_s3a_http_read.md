# 「需要你」收件箱 S3a：HTTP 只读读口 `GET /api/needs-you` · 执行报告

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796779191256_3/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/needs-you-inbox-s3a-http-read
```

- 任务号：`task_1796779191256_3`（编组任务 `mission_1796770596007_7` P0 的 S3a 切片；与派单信封【任务工作区】段、worktree 目录名一致；主会话当天日记的在制记录里也是这个号。数据目录的 `world-snapshot.json`（mtime 09:17）早于派单时刻（09:19），里面还没有这条任务，不作为出处）
- 自报模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）　角色：验潮
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`；用 `NODE_OPTIONS="-r <探针>"` 包住 `npm run typecheck:tests` 确证过子进程：8 个进程全部自报 `v23.11.1` + mise 目录下的 `node`）
- 基线核对：开工时 `HEAD == origin/master == 6bf50086`，工作区干净，`git log HEAD..origin/master` 为空（无 master 漂移）；任务期间 HEAD 没动过，Stratix 没有往工作区打 WIP 提交。
- 耗时：以 Stratix 的任务时间戳为准（本报告不自行推算总耗时）。终轮验收这一轮 `date -u` 实测 `START 2026-12-09T01:35:46Z` → `END 2026-12-09T01:37:13Z`（五条验收命令顺序跑完）。
- 轮数：第 1 轮（非返修）。一次通过率：待父会话复核。

## 1. 做了什么（一句话）

`governance.ts` 导出 `readNeedsYou` / `NeedsYouReadHost` / `NeedsYouSection`（MCP 工具的 handler 一行没动，既有代码的转译产物逐字节不变）；新路由 `GET /api/needs-you` 调同一个拼装函数；组合根挂上 `/api/needs-you`。只读、不缓存、未附着 503。`src/core`、界面、`mcp/types.ts` 一个字没动。

## 2. 改动文件表（file:line 均取自 `grep -n`）

| 文件 | 位置 | 改了什么 |
|------|------|----------|
| `src/stratix-gateway/mcp/tools/governance.ts` | `:45` | `export type NeedsYouReadHost = Pick<McpHost, 'getWorldState' \| 'requirementGates' \| 'evalLoops'>`（JSDoc 在 `:36`–`:44`：为什么单独导出 —— 界面不能调 MCP，但必须与副驾同一份拼装） |
| 同上 | `:272`–`:273` | `scopedRequirementGates` 的 `host`：`McpHost` → `NeedsYouReadHost` |
| 同上 | `:314` | `type NeedsYouSection` → `export type NeedsYouSection` |
| 同上 | `:336` | `evalLoopSource` 的 `host`：`McpHost` → `NeedsYouReadHost` |
| 同上 | `:386`–`:387` | `needsYouSection` 入参的 `host`：`McpHost` → `NeedsYouReadHost` |
| 同上 | `:560`–`:567` | 新增 `export function readNeedsYou(host, instanceId, now = Date.now())`：取世界态 → `buildMissionQueue(…, DEFAULT_MISSION_WIP_LIMIT).blocked` → `scopedRequirementGates` → `needsYouSection` |
| `src/stratix-gateway/api/routes/needs-you.ts`（新建，87 行） | `:1`–`:17`、`:24`–`:27`、`:30`、`:42`–`:55`、`:60`–`:85` | 文件头（职责 / 口径 / 禁止事项）；`NeedsYouRoutesOptions { host }`；`MAX_INSTANCE_ID_LENGTH = 128`；`parseInstanceIdQuery`（缺省 / 空串 ⇒ null，非字符串 / 超 128 码点 ⇒ 中文原因）；`createNeedsYouRoutes`：`GET /`，未附着 503 `unavailable`、参数不合法 400 `bad-request`、200 `{ success, data: readNeedsYou(…) }` |
| `src/stratix-gateway/index.ts` | `:68`、`:439`–`:441` | `import { createNeedsYouRoutes } from './api/routes/needs-you'`（按字母序放在 `lra` 与 `openclaw` 之间）；`/api/rate-limit` 那一行之后 `app.use('/api/needs-you', createNeedsYouRoutes({ host: mcpHost }))` |
| `src/stratix-gateway/api/routes/__tests__/needs-you.test.ts`（新建，312 行） | `:152`–`:312` | 10 条用例（见 §3） |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | `:26`、`:707`–`:740` | import 行加 `readNeedsYou`；文件末尾追加 1 个 describe、1 条用例。既有用例一条没动 |
| `reports/weak-model/needs_you_inbox_s3a_http_read.md` | 全文 | 本报告 |

「handler 行为一个字不变」的证据（改前 / 改后差分）：用项目自带的 TypeScript 5.9.3 `transpileModule`（CommonJS、`removeComments: true`）分别转译 `git show 6bf50086:src/stratix-gateway/mcp/tools/governance.ts` 与工作区源码，`diff -u`：**+9 / −1** —— `exports.readNeedsYou = readNeedsYou;`（1 行）、`readNeedsYou` 函数体（7 行）、末尾 sourceMappingURL 数据行换了一行（−1 / +1，源文本变了 base64 自然变）。既有代码（含两个工具的 handler）的产物逐字节一致。

## 3. 新增用例清单（共 11 条；带范围 jest 基线 52 → 63，增量 11 对得上）

`needs-you.test.ts`（真 express + supertest，10 条）：

1. `:153` 读口未附着 ⇒ 503，body 整体 `{ success: false, error: 'needs-you host not attached', code: 'unavailable' }`（带不带 `instance_id` 都一样）。
2. `:165` **与 MCP 同源**：同一个宿主（真 core store + 需求门账本替身 + 自循环读口替身，经 `createCoreMcpHost` 装配），`jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)` ⇒ HTTP 的 `data` 与 `copilotStatusTool.handler({}, host)` 回执里的 `data.needs_you` 去掉 `generatedAt` 后 `toEqual`，整份也 `toEqual`；两处 `generatedAt` 都等于钉住的值；三路数据源都 available；顺序 `mission_confirm:child-a` → `mission_confirm:mine-a` → `requirement_gate:gated-a:…` → `eval_loop:loop-a`；被依赖挡住的那条 detail 含「被依赖挡住：前置任务」；没发命令、世界态没动；`finally` 里 `mockRestore`。
3. `:212` `instance_id` 缺省 ⇒ 只列活跃副本（`project-a`）的 4 条，`project-b` 的不入列。
4. `:225` `?instance_id=project-b` ⇒ 只列 `project-b` 的（`mission_confirm:theirs-b` + 它那道门）。
5. `:236` 空串 / 纯空白 ⇒ 与缺省同一份。
6. `:252` 没有活跃副本 ⇒ 默认沙盒。
7. `:263` 129 个字符 ⇒ 400、`code: 'bad-request'`。
8. `:275` 128 个码点 ⇒ 200（给了不存在的副本 ⇒ 如实回空收件箱，不回落活跃副本）；129 个码点 ⇒ 400（用 U+20000 钉「按码点计，不按 UTF-16 码元」）。
9. `:290` 不是字符串（`?instance_id=a&instance_id=b` ⇒ 数组）⇒ 400、`code: 'bad-request'`。
10. `:301` 只读：`POST /api/needs-you`、`POST /api/needs-you/confirm`、`DELETE /api/needs-you` ⇒ 404，读口不发命令。

`governance.test.ts`（末尾追加，1 条）：

11. `:708` store 里 `project-a` / `project-b` 各一条 pending 编组，钉住时钟 ⇒ `readNeedsYou(host, 'project-b', 固定 now)` 与 `copilotStatusTool.handler({ instance_id: 'project-b' }, host)` 回执里的 `needs_you` `toEqual`；两处 `generatedAt` 都是钉住的值；不传 `now` 的 `readNeedsYou(host, 'project-b')` 与之相等（钉缺省取 `Date.now()`）；只含 `mission_confirm:theirs`。复用文件级的 `harness` / `mission` / `call`。

## 4. 变异抽检（写报告之前做；脚本 `/tmp/ny3a_mut.py`，每轮：备份 → 精确替换且必须恰好命中一处 → 打印 diff → 跑用例（stderr 合并进 stdout）→ 还原 → `cmp`）

| # | 改坏哪一处 | 实得 |
|---|-----------|------|
| M1（派单指定） | 路由 `parsed.value ?? …` 改成恒用活跃副本（忽略 `instance_id`） | **红**：`Tests: 2 failed, 8 passed`，红的含第 3 条「`?instance_id=project-b` ⇒ 只列 project-b 的」 |
| M2（派单指定） | `readNeedsYou` 里 `instanceId` 写死 `'project-a'` | **红**：governance `Tests: 1 failed, 13 passed`，红的正是追加那条；needs-you `3 failed` |
| M3 | 路由非字符串不再拒（改成 `String(raw)` 收下） | **红**：`1 failed` |
| M4 | 码点上限改成按 UTF-16 码元数 | **红**：`1 failed`（128 码点那条） |
| M5 | 上限 `>` 改成 `>=` | **红**：`1 failed`（128 码点那条） |
| M6 | 纯空白不再按缺省 | **红**：`1 failed` |
| M7 | 未附着回 200 而不是 503 | **红**：`1 failed` |
| M8 | `readNeedsYou` 的 `now` 缺省改成 `0` | **红**：governance `1 failed`、needs-you `1 failed` |
| M9 | `readNeedsYou` 丢掉 `blocked` 清单 | needs-you **红**（`1 failed`）；governance 追加那条存活（夹具按派单只有两条普通 pending 编组，没有可挡的依赖） |
| M10 | `readNeedsYou` 不读需求门账本（`scopedGates = null`） | needs-you **红**（`4 failed`）；governance 追加那条存活（用的是裸 `harness`，本来就没有账本） |

10 处全部被至少一条用例咬住；每处还原后 `cmp` 退出码 0。M3 第一版改法（`if (false)`）是编译失败（`Tests: 0 total`，`raw` 没被收窄），不算杀死，换成类型合法的改法重跑如上。为取 M1 / M2 红用例名的重跑前后，工作区哈希一致（`git diff \| sha256sum` 与两个新文件的 sha256 前后相同，`cmp` 退出码 0）；重跑之后按派单顺序把五条验收又完整跑了一遍，下面抄的是这一轮。

## 5. 验收命令（终轮，最后一次改动之后；基线 = `6bf50086`）

| # | 命令 | 基线 | 改后（终轮） |
|---|------|------|-------------|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 退出码 0 / 0 / 0 | 退出码 **0 / 0 / 0** |
| 2 | `npx jest src/stratix-gateway/api/routes/__tests__/needs-you.test.ts src/stratix-gateway/mcp/__tests__/governance.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts src/architecture --runInBand` | `Test Suites: 7 passed, 7 total`　`Tests: 52 passed, 52 total`（去掉还不存在的 `needs-you.test.ts`） | 退出码 0　`Test Suites: 8 passed, 8 total`　`Tests: 63 passed, 63 total`　**增量 11 = 新增用例 11** |
| 3 | `npx eslint src/stratix-gateway/api/routes/needs-you.ts src/stratix-gateway/mcp/tools/governance.ts src/stratix-gateway/index.ts --max-warnings 0` | 退出码 0、0 字节输出（`governance.ts` + `index.ts`；`needs-you.ts` 当时不存在） | 退出码 **0**、**0 字节输出** |
| 4 | `npx jest --maxWorkers=4` | 未单独跑全量基线（派单只要求第 1–3 条留基线） | 退出码 **0**　`Test Suites: 1 skipped, 541 passed, 541 of 542 total`　`Tests: 19 skipped, 8849 passed, 8868 total`　`Snapshots: 0 total`　`Time: 41.042 s`（跑之前 `nproc` = 20，`load average: 1.89, 2.97, 2.80`，没有和别的重命令并行） |
| 5 | `git diff --check` | 退出码 0、无输出 | 退出码 **0**、无输出 |

第 5 条在提交之后要再跑一次带范围的 `git diff --check origin/master..HEAD`：它只能在提交之后跑，而本报告在提交里，写不进它的结果 —— 提交前的等价检查是暂存之后的 `git diff --cached --check origin/master`（连未跟踪的新文件一起查），结果见回合末汇报。`git diff --check` 不查未跟踪文件，所以新文件的空白检查以暂存后的那一次为准。

## 6. 真实输出（第 2 条用例里 HTTP 的 `data`）

取证方式：临时在第 2 条用例里加一行把 `response.body.data` 写到 `/tmp/ny3a_http_data.json`，单跑该文件（`Tests: 10 passed, 10 total`），然后从备份还原用例文件并 `cmp` 确认逐字节还原（退出码 0，`NY3A_PROBE` 命中数 0）。

```json
{
  "items": [
    {
      "id": "mission_confirm:child-a",
      "kind": "mission_confirm",
      "blockedKind": "decision",
      "title": "任务 child-a",
      "missionId": "child-a",
      "since": 100,
      "waitingMs": 1699999999900,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_mission_confirm",
        "args": {
          "mission_id": "child-a"
        }
      },
      "detail": "被依赖挡住：前置任务"
    },
    {
      "id": "mission_confirm:mine-a",
      "kind": "mission_confirm",
      "blockedKind": "decision",
      "title": "任务 mine-a",
      "missionId": "mine-a",
      "since": 100,
      "waitingMs": 1699999999900,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_mission_confirm",
        "args": {
          "mission_id": "mine-a"
        }
      },
      "detail": "待确认开工：确认或拒绝走 stratix_mission_confirm"
    },
    {
      "id": "requirement_gate:gated-a:requirement-clarify",
      "kind": "requirement_gate",
      "blockedKind": "question",
      "title": "挂门的编组",
      "missionId": "gated-a",
      "since": 500,
      "waitingMs": 1699999999500,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_mission_status",
        "args": {
          "mission_id": "gated-a"
        }
      },
      "detail": "需求澄清门等回答：1 个问题待答：要不要落库？"
    },
    {
      "id": "eval_loop:loop-a",
      "kind": "eval_loop",
      "blockedKind": "decision",
      "title": "评估-优化自循环（任务 task-a）",
      "since": 800,
      "waitingMs": 1699999999200,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_driver_claim",
        "args": {
          "instance_id": "project-a"
        }
      },
      "detail": "自循环等活跃副驾确认（needs_driver）：等副驾确认合并"
    }
  ],
  "counts": {
    "task_approval": 0,
    "mission_confirm": 2,
    "requirement_gate": 1,
    "eval_loop": 1,
    "atlas_block": 0
  },
  "oldestWaitingMs": 1699999999900,
  "generatedAt": 1700000000000,
  "sources": {
    "world_state": {
      "status": "available"
    },
    "requirement_gates": {
      "status": "available"
    },
    "eval_loops": {
      "status": "available"
    },
    "atlas_segments": {
      "status": "not_available",
      "reason": "Atlas 段没有列出端口（AtlasMcpHost 只有按 requestId 的 dispatchStatus），本路恒为空，不表示没有被挡的段"
    }
  }
}
```

## 7. 偏差与已知限制

偏差（原条款 → 做法 → 理由，请父会话裁决）：

1. 原条款「`instance_id` 缺省 / 空串 ⇒ 活跃副本」→ 纯空白串（trim 后为空）也按缺省处理 → 与 MCP 工具的 `optionalString` 同一口径，不拿空白串去匹配副本。
2. 原条款只说「trim 后 ≤ 128 码点」→ 传给 `readNeedsYou` 的是 trim 后的值 → 上限按 trim 后计，用的也该是同一个值。
3. 原条款第 2 条的夹具是「`project-a` 一条 pending、`project-b` 一条 + 需求门账本」→ 我多放了两个副本各一条挂门的 running 编组、`project-a` 一条被运行中前置挡住的 pending 编组（`child-a` ← `dep-a`）、自循环读口替身 → 只放两条 pending 编组时，同源比对盖不到 blocked 清单与需求门那两路（M9 / M10 那样的错杀不死）。连带：第 3 条「缺省」的断言是 `project-a` 的 4 条而不是 1 条。
4. 原条款列了路由 3 条 + governance 1 条 → 实际 11 条 → 每条分支至少一条用例（空串 / 纯空白、默认沙盒、非字符串、128 边界、只读无写端点）。
5. 原条款「末尾追加 1 条（复用 `harness` / `mission` / `call`）」→ 追加在文件末尾的**新 describe** 里，为此改了既有文件的 import 行（`:26`）→ S2 那个 describe 里的 `gate` / `gatesOf` / `loop` 是块级作用域，文件末尾拿不到，所以追加那条没有接账本与自循环端口；既有用例一条没动。
6. 原条款「不缓存」→ 按 `rate-limit.ts` 范本的口径实现为服务端不缓存，没有另设 `Cache-Control` 响应头（范本也没有）→ 不替界面定缓存策略。

已知限制：

- **组合根的接线没有用例真正执行**：`index.ts` 是进程入口，没有测试加载它，`app.use('/api/needs-you', …)` 这一行只过了 typecheck 与 eslint。合同不许碰运行中的专用实例，所以**没有做真机验证**（起真实 gateway 请求一次 `GET /api/needs-you` 这一步留给发版后的验收）。
- `readNeedsYou` 的 `instanceId` 按合同签名不在函数内缺省，缺省回落（`activeInstanceId ?? DEFAULT_INSTANCE_ID`）在路由里；路由为取活跃副本会多调一次 `host.getWorldState()`，与 `readNeedsYou` 内部那次在同一个同步 tick 里、是同一份快照。
- 给了不存在的副本 id ⇒ 200 + 空收件箱（与 MCP 工具同口径：不回落活跃副本，也不报 404）。
- Atlas 段沿用 S2 口径恒为 `not_available`、恒为空，不表示没有被挡的段。
- 写范围外的连带影响：`src/architecture` 的法则用例全绿；给共享契约加成员的事本单没做（没碰 `McpHost`）。
