# CC 适配器 unrecognized_model：轻模型映射修复 + 归类通道级 transient

> 单号：task_1797084849002_14 ｜ 警觉单：mission_1797081877141_5 ｜ 日期：2026-12-12
> 通道：claude-code（验枢）｜ 工作区：`stratix/task_1797084849002_14`

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797084849002_14/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797084849002_14
```

## 0. 一句话结论

`[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}` 是 **Claude Code 的警告级提示**（真机 P1：exit 0、调用成功、回执 `canonicalModel=minimax-m3.1-flash`），
**它不是那次 50 分钟死亡的直接死因** —— 死因之所以「看起来」是它，是因为 **CC 的失败原因文本就是 stderr 尾巴**，
而 CC 每轮 stderr 只有这一行启动期提示 ⇒ 归因被这条噪声顶掉了。
本单据此落三条修复：① 轻量/后台调用的模型**随主模型**（堵「后台调用打到端点不认的 id ⇒ 长任务死在压缩点」这一类）；
② `unrecognized_model` **归类为通道级 transient**（归因不足 ⇒ 可重试、保会话续接；编组任务**不**被打成 cancelled）；
③ 单测钉住映射表内容与归类判定。

## 1. 现场（task_1797077460977_13）

- 收尾写文档时 CLI 异常退出，任务判 failed，现场由验尸门禁救回（commit `cd70995f`，17 文件）。
- 失败原因（`task-artifacts/task_1797077460977_13/session.log` 末行）：

  ```
  {"type":"failed","payload":{"reason":"CLI 异常退出：[claude-code:unrecognized_model] {\"model\":\"MiniMax-M3.1-Flash\",\"query_source\":\"sdk\"}"}}
  ```

- 对照组：同通道 R3（task_1797077743118_18）零改动即败，原因是**另一条**（熔断 half-open 试通 → `quota_exhausted`），
  与本单无关（SPEC 已声明「熔断时 assign 前置拒绝」是另一条单）。

## 2. 调用链（file:line）

| # | 环节 | 位置 |
|---|---|---|
| 1 | 角色档案的模型绑定（写侧） | `src/core/character/manager.ts:732`（`updateModel`）、`src/core/runtime.ts:860`（`character.model.update`） |
| 2 | 派单时把绑定**原样**交给传输层 | `src/app/services/task-service.ts:4869`（`model: character.model ?? null` ⇒ `SpawnOptions.model`） |
| 3 | 传输层 → adapter 的模型旗标 | `src/app/services/cli-transport/transport.ts:347`（`MODEL_FLAG_KINDS` 含 claude-code）、`src/app/services/cli-transport/adapters/claude.ts:642`（`args.push('--model', model)`） |
| 4 | 会话续接旗标 | `src/app/services/cli-transport/adapters/claude.ts:655`（`args.push('--resume', sessionId)`） |
| 5 | 子进程环境组装 | `src/app/services/cli-transport/adapters/claude.ts:627`（`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1` + adapter 级 env）、`:666`（`prepare` 合并 `spawnOptions.env`，**逐次 env 赢**） |
| 6 | **失败事件的消息 = stderr 尾巴** | `src/app/services/cli-transport/runtime.ts:705`（`const tail = stderrTail(...)`）、`:748`（`code: 'nonzero_exit'`，`message: tail`） |
| 7 | 任务失败原因 = 标签 + 消息 | `src/app/services/task-service.ts:476`（`nonzero_exit: 'CLI 异常退出'`）、`:1539`（`taskErrorText`） |
| 8 | 编组任务收尾（failed → cancelled） | `src/stratix-gateway/service/mission-report.ts`（`settleMissionFromTaskReport` 的 failed 分支）—— **本单改这里** |
| 9 | **产生 `query_source=sdk` 调用的位置** | **不在仓内** —— 这行提示由 **Claude Code CLI 自己**打在 stderr 上。仓内只有一处提到它（`src/app/services/cli-transport/manifest.ts:169` 的说明文字）；`query_source` 是 CC 的**遥测字段名**（在 CC 2.1.346 二进制的字段名表里与 `mainLoopModel` / `preNormalizedModel` / `original_model` 并列，见 §3 P3/P4 取证）⇒ Stratix 的抓手只有「**模型标识**」与「**模型相关环境变量**」 |

⇒ 链路一句话：**角色模型绑定 → `--model` 旗标 → CC 的 SDK 查询 → 端点**；
提示是 CC 对「这个 id 不在我的词表里」的**警告**；而 Stratix 侧唯一能让它消失或改变归因的地方是
**① 传给 CC 的模型 id（`--model`）** 与 **② CC 决定后台调用打哪个模型的那几个环境变量**。

## 3. 真机取证（CC 2.1.346，本机，2026-12-12）

命令形态与 Stratix 生产调用一致（`claude -p "<prompt>" --output-format stream-json --verbose --model <id>`），
工作目录 `/tmp/ccprobe`：

| 探针 | 输入 | exit | stderr | 结论 |
|---|---|---|---|---|
| **P1** | `--model MiniMax-M3.1-Flash` | **0** | 一行 `[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}` | **提示是警告级**：调用成功（回执 `modelUsage.canonicalModel=minimax-m3.1-flash`、`provider=firstParty`、`contextWindow=262144`） |
| **P2** | `--model sonnet`（CC 别名） | 0 | 同上，**仍报解析后的 id** | **别名不消除提示**（提示跟的是解析后的 id） |
| **P3** | `ANTHROPIC_DEFAULT_HAIKU_MODEL=bogus-model-xyz` | 0 | 仍报 `MiniMax-M3.1-Flash` | 提示跟的是**主模型**，不是轻量模型 ⇒ 换轻量模型 env **不会**改这条提示 |
| **P4** | `--model bogus-main-model-xyz` | **1** | 报 `bogus-main-model-xyz`，`result.is_error=true` | 提示里的 id 就是 CC 真发出去的那个；端点不认 ⇒ 非 0 退出 ⇒ **提示与失败同源，但提示本身不杀进程** |
| **P5** | `ANTHROPIC_MODEL=probe-global-model`（进程环境） | 0 | CC 仍用 settings.json 的 `MiniMax-M3.1-Flash`（debug 日志 `dispatching to firstParty model=MiniMax-M3.1-Flash`） | **settings.json 的 `env` 优先于进程环境** ⇒ 靠进程环境覆盖 settings 的键无效 |

补充：CC 2.1.346 支持的轻量/后台模型环境变量（从二进制字符串表取证）：
`ANTHROPIC_DEFAULT_HAIKU_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL` / `ANTHROPIC_DEFAULT_OPUS_MODEL` /
`ANTHROPIC_DEFAULT_FABLE_MODEL` / `ANTHROPIC_SMALL_FAST_MODEL` / `CLAUDE_CODE_SUBAGENT_MODEL`；
四个 `DEFAULT_*_MODEL` 对应 CC 自认的四个别名档（sonnet / opus / haiku / fable）。

### 3.1 由取证得到的归因修正（重要）

SPEC 的原假设是「后台轻量调用被映射到 minimax 池的模型名 ⇒ CC SDK 不认 ⇒ 长任务过压缩点即死」。
**取证不支持「这条提示是死因」**：P1 显示同一台机器、同一模型 id，提示照旧出现而运行 exit 0。
真实死因**没有被记录**（stderr 里只有这一行提示，退出码只落在 `nonzero_exit` 上，没有别的证据）。
⇒ 能站住的因果链只有一条：**CC 每轮 stderr 只有这一行启动期提示；而 Stratix 的 `nonzero_exit` 消息 = stderr 尾巴
⇒ 失败原因文本被这条提示顶掉 ⇒ 归因错误**（P1/P4 证明提示与失败同源但不同级别）。

这正是本单 (b) 要治的病：**归因不足的失败，不该按「任务做砸了」收尾**。

## 4. 修复（三件）与取舍

### (a) 轻量/后台调用的模型映射 —— 取**「直接随主模型」**

- 表（`src/stratix-gateway/service/cc-channel.ts`）：
  `CC_LIGHTWEIGHT_MODEL_ENV_KEYS = [ANTHROPIC_DEFAULT_HAIKU_MODEL, ANTHROPIC_SMALL_FAST_MODEL, CLAUDE_CODE_SUBAGENT_MODEL]`
  （CC 靠这三个键决定标题生成 / 上下文压缩 / 子代理这些**非主循环**调用打哪个模型）。
- 口径：这三个键**钉成与主模型同一个 id**（角色绑定那个 `--model` 传的 id）。
- **为什么不用「映射到 CC 认可的模型别名」**：
  1. P2 已证明别名**不消除**提示（提示跟解析后的 id），收益为零；
  2. 第三方端点下别名会解析成 Anthropic 内置 id（`claude-haiku-*` 等）⇒ 端点不认 ⇒ 后台调用直接 400 —— **负收益**；
  3. 随主模型打的是端点**已经验证过的**那个 id（P1：主模型回执 canonicalModel 正确）⇒ 堵掉
     「压缩 / 标题这类后台调用打到端点不认的 id ⇒ 长任务死在压缩点」这一整类。
- 落地：`src/stratix-gateway/service/task-execution.ts:169`（service 侧 transport 工厂）→ 只对 `claude-code` 包一层；
  包装层在每次 spawn 时按 `SpawnOptions.model` 注入这三个环境变量（**已有人定过的键不覆盖**；主模型没绑 ⇒ 一个字都不加，不猜）。
- ⚠️ **已知边界（P5）**：`~/.claude/settings.json` 的 `env` 块**优先于进程环境** ⇒ 部署若在 settings 里钉死了
  `ANTHROPIC_DEFAULT_HAIKU_MODEL` 等键，本映射对那些键**无效**（只有 settings 没覆盖的键，如
  `ANTHROPIC_SMALL_FAST_MODEL`，才吃得进）。要彻底生效得由部署侧改 settings —— 不在本单范围，此处如实登记。
  本机 settings 恰好把四个 `DEFAULT_*_MODEL` 与 `CLAUDE_CODE_SUBAGENT_MODEL` 全钉成 `MiniMax-M3.1-Flash`
  （= 主模型）⇒ 本机等价于「随主模型」已成立。

### (b) `unrecognized_model` 归类为**通道级 transient**

- 归类口径（`classifyCcChannelFailure`）：**把提示行去掉之后，若什么都不剩 ⇒ 归因不足 ⇒ 通道级 transient**；
  **剩别的证据 ⇒ 任务级**（既有口径不变）。
  why 要「排除其它证据」：这条提示在**每一次** CC 运行都会出现（P1）⇒ 它是 stderr 里的常态噪声；
  见提示就判瞬态会把真正的失败（端点 400 / 配额耗尽）降级成瞬态 ⇒ 掩盖真问题。
- 三个落点：
  1. **可重试（保会话续接）**：`src/stratix-gateway/service/cc-transport.ts` —— 包装层捕获通道级瞬态的失败事件，
     **不把它上送**，改为**重投一次**：第二轮带上第一轮的会话 id（`--resume`，adapter 侧映射见 `claude.ts:655`）⇒ 会话不丢；
     重试到顶仍失败 ⇒ **照旧上送失败**（既有语义不变）。重试次数有上限（缺省 1）。
  2. **不把编组任务打成 cancelled**：`src/stratix-gateway/service/mission-report.ts` —— failed 回报且归类为通道级瞬态 ⇒
     **不调 `cancelMission`**，编组任务留在原相位（可重派），并留痕（warn 日志 + Notice）。
  3. **不再以 worker failed 收尾**：本单能落的是「失败**前**先重试一次」——重试成功则这一轮**根本不会**以 failed 收尾；
     重试也失败才落 failed（既有语义）。**任务终态字段本身由 app 侧 task-service 落**（`src/app/services/task-service.ts`，
     属本单 forbidden 范围）⇒ 该半句只能做到「不因归因不足而直接判死」，此处如实登记边界。
- **不动熔断判据**（SPEC 明确）：熔断器（`cli-transport/rate-limit-breaker.ts`）与「熔断时 assign 前置拒绝」一条未改；
  **不动 minimax 池的配额语义**。

### (c) 单测

见 §5。

## 5. 测试清单

新增（3 个文件，15 条断言）：

| 文件 | 覆盖 |
|---|---|
| `src/stratix-gateway/service/__tests__/cc-channel.test.ts` | **映射表内容**（三个轻量模型键 + 四个别名 + 通道种类逐字钉死）；随主模型的落值；已定键不覆盖；主模型缺省不写；**归类判定**（只剩提示 ⇒ 通道级 transient／带别的证据 ⇒ 任务级／压根不是这条 ⇒ 任务级／空串与 null） |
| `src/stratix-gateway/service/__tests__/cc-transport.test.ts` | 轻量模型 env 随主模型注入；没绑模型不加 env；**通道级瞬态 ⇒ 重试一次且保会话续接**（第二轮带 session id、失败事件不上送、session 事件只上送一次）；重试到顶照旧上送失败；带别的证据不重试 |
| `src/stratix-gateway/service/__tests__/mission-report-channel-transient.test.ts` | 通道级瞬态 ⇒ **不 cancelled**（留在 running）+ Notice 留痕；带别的证据 ⇒ 照旧 cancelled；completed 回报不受影响（仍 awaiting_review） |

门禁（实测）：

- `npm run typecheck` → **0 错**（详见 §7 的环境缺陷记录：本工作区原共享主检出的 node_modules，
  `tsc` 读到主检出**旧版** `@stratix-rts/task-engine`，报 `supplementTaskAllowedPaths` 不存在 —— **该错与本单无关**，
  已在本工作区把 `node_modules` 改成「指向主检出各项 + 本工作区 task-engine」的本地镜像，未碰主检出）。
- `npx jest --silent --maxWorkers=4`（全量）→ **660 套通过 / 1 套跳过 / 0 失败**，11071 条通过、19 条跳过，用时 81s。
- `npx jest src/stratix-gateway --silent` → 87 套 1261 条全过。
- `npx eslint`（只列改动的 4 个源文件；测试文件按仓内 ignorePatterns 不列）→ **无输出（干净）**。

## 6. 对「50 分钟死亡场景」的推演（修后会怎样）

前提：同一台机器、同一模型（`MiniMax-M3.1-Flash`）、同一角色绑定、同一长任务（约 50 分钟后 CLI 非 0 退出）。

1. **轻量模型映射 (a)**：三个轻量/后台键被钉成主模型 id（未绑主模型时才不写）。
   ⇒ 压缩 / 标题 / 子代理这些后台调用打的是端点已验证可用的 id，**不再有「打到端点不认的 id ⇒ 压缩失败」这条路**。
   （本机 settings 已把那几个键钉成同一个 id ⇒ 此处是「本来就成立」，修后仍然成立。）
2. **归类 + 重试 (b-1)**：这一轮若仍以非 0 退出，失败原因文本里只剩那条提示 ⇒ 归类为通道级 transient ⇒
   **不立即判死**：包装层用第一轮的会话 id **同会话续一轮**（`--resume`）⇒
   - 若这一轮续上并跑完 ⇒ 任务**根本不落 failed**（上层看到的是 `done`）——**这就是「不再以 worker failed 收尾」在可落范围内的实现**；
   - 若续上也死 ⇒ 照旧上送失败事件（既有语义不变）。
3. **编组任务 (b-2)**：若最终仍落 failed 且失败原因里只剩那条提示 ⇒ 编组任务**不被打成 cancelled**，留在原相位（可重派），
   并有 warn 日志 + Notice 留痕（不静默）。
4. **归因质量**：修后同一场景的失败原因文本**仍然是**那条提示（提示本身不会消失，除非端点换成 Anthropic 本家）——
   但它的**含义**变了：不再被当成「这单做砸了」，而是「通道抖了一下，已重试过」。

⇒ 推演结论：**50 分钟死亡场景在修后不再以「worker failed + 编组任务 cancelled」收尾**；
要么同会话续跑完，要么至少**不中止编组任务**且留痕可追。
**未验证**：压缩点是否真是死因（无现场证据，见 §3.1）—— 若死因另有其物（例如端点超时/限流），
本单只保证**归因不被噪声顶掉 + 通道级抖动可重试**，不保证那条死因消失。

## 7. 环境缺陷记录（非本单引入）

- 现象：`npm run typecheck` 报 `src/stratix-gateway/service/task-path-authorization.ts(5,3): TS2305:
  Module '"@stratix-rts/task-engine"' has no exported member 'supplementTaskAllowedPaths'`。
- 根因：本工作区的 `node_modules` 是指向**主检出**的软链，而主检出停在**更早**的提交，
  其 `@stratix-rts/task-engine` 没有这个导出 ⇒ `tsc` 读到陈旧 dist（jest 不受影响：`jest.config.js` 的
  `moduleNameMapper` 把 `@stratix-rts/task-engine` 映射到本仓 `packages/task-engine/src/index.ts`）。
- 处理：**不碰主检出**（合同 forbidden）—— 把本工作区的 `node_modules` 换成「各项指向主检出 + `@stratix-rts/task-engine`
  指向本工作区 `packages/task-engine`」的本地镜像（720 个软链，秒级），typecheck 随即 0 错。
- 该错**与本单改动无关**（出错的文件本单没碰），如实登记。

## 8. 边界与未验证项

- 改动面：`src/stratix-gateway/service/cc-channel.ts`（新）、`cc-transport.ts`（新）、`task-execution.ts`（改）、
  `mission-report.ts`（改）、三个 `__tests__`、本报告。**未碰** `src/app`、`src/hud`、`packages`、`docs`；
  未 push / 未开 PR / 未 merge。
- 渲染侧（Electron main）那条执行环**没接**这套包装（service 拓扑才接）—— 渲染侧接线属 app 侧（forbidden），如实登记。
- 未验证项：① 50 分钟死亡的**真实**死因（无现场 stderr / 退出码证据）；② settings.json 钉死轻量模型键时，
  本单映射对其**无效**（P5）；③ 压缩点是否真是触发点（未构造出复现）。
