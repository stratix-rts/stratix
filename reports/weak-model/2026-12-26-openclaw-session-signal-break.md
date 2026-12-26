# 弱模型战报 2026-12-26 · openclaw 会话信号断链（误杀健康 worker）

> 任务：task_1798275970352_96（mission_1798269375075_101）
> 血统：task_1798268852485_80 误杀事故的修复单
> 结论：**根因 = (b) 观察的会话 ≠ 实际执行会话（会话 id 传递断链）**；(a) 与 (c) 均以真机数据排除。

## 一、事故摘要（真机，2026-12-26）

| 项 | 事实 | 取证 |
|---|---|---|
| 被杀任务 | `task_1798268852485_80`（演示盘点，openclaw-kind / glm-5.4） | 交付信封 `stratix-autopilot-data/task-artifacts/task_1798268852485_80/` |
| 死因 | `model_request_timeout`（180s 零产出），**两轮尝试各杀一次** | journal：`[model-request-timeout] timeout kind=openclaw window=180000ms attempt=1 / attempt=2` |
| 误杀 | 子会话同期在正常推进（`exec` / `read` 工具连续动作），transcript rawSeq 125→131 | 见下第二节 |
| 连坐 | 编组任务 `mission_1798268782756_90` 因 task failed 回 pending（可再次确认重派） | journal 15:13:40 |

两次判死的时刻与 openclaw 会话的起止**逐秒对齐**，坐实是护栏按窗口到点主动杀的：

```
15:07:36  首轮窗口起算 → 15:10:36 attempt=1 判死 → 15:10:37 重试
15:10:37  次轮窗口起算 → 15:13:37 attempt=2 判死 → 15:13:38 chat.abort
```

## 二、真机取证（只读，先于写码）

### 2.1 openclaw 状态库：**有行**，且持续推进

`sqlite3 "file:~/.openclaw/state/openclaw.sqlite?mode=ro"`：

```
-- 两次尝试对应的两条独占会话（session_key 形如 agent:main:explicit:<uuid>）
session_id                                  行数  起        止         相邻事件最大间隔
519f0df6-2d1a-403d-b7e1-17cba0aaf098（首轮）    72  15:07:38  15:10:37  13.4s
be0ac78f-53c8-4666-bc80-04e6723c9cfc（次轮）    86  15:10:39  15:13:38  10.3s

-- kind 分布：tool_action 95258 / agent_run 4078（全库）
-- 次轮会话的工具分布：exec 72 / read 12   ⇒ 正在读 world 仓，不是挂死
```

⇒ **排除 (c)**：「`audit_events` 在纯推理/工具执行期间结构性无行」不成立 —— 两条会话全程有行，
最大间隔 10–13s，远小于 180s 窗口。

### 2.2 状态库路径：**对得上**

事件所在文件正是 `openclaw-session-events.ts` 的 `openclawStateDbPath()` 解析出的
`~/.openclaw/state/openclaw.sqlite`（`OPENCLAW_STATE_DIR` 未设 ⇒ `<home>/.openclaw`），
会话键形如 `agent:main:explicit:<uuid>`，与该读口文档里的 openclaw 会话键口径逐字一致。

⇒ **排除 (a)**：stateDir / 库路径解析没错。

### 2.3 生产读口实测：**拿到对的 id 就判活**

用**生产读口**（`readOpenclawLastEventAt` + `classifySessionEventLiveness`）复刻判死那一刻：

```
状态库路径 = /home/hotjp/.openclaw/state/openclaw.sqlite
最近活动事件时刻 = 2026-12-26T07:13:38.107Z
②级探活裁决 = alive | 会话事件流最近事件 0s 前
⇒ 拿到生效会话 id 时，护栏会判「有产出」⇒ 不误杀: true
对照（查不到本会话）⇒ 裁决 = unknown | 会话事件流探不到（定位不到会话）
```

⇒ 读口本身是好的。**它拿不到 id，是因为没人给它 id。**

## 三、根因：(b) 会话 id 传递断链

`model-request-timeout.ts` 的 ④ 号信号「会话事件推进」查的是 **openclaw 状态库里本会话的最近活动事件**，
按**本轮独占会话 id** 查。而该 id 的真实来源是：

```
src/app/services/cli-transport/adapters/openclaw.ts:724
  if (!spawnOptions.sessionId && !options.agentId) {
    return { ...spawnOptions, sessionId: randomUUID() };   // ← prepare 自己种 uuid
  }
```

断链的三段：

1. **派单侧**：`task-service.ts:7981` 普通首发传 `sessionId: null`；本护栏的重试更是**显式**把它置 `null`
   （「重试不续上一轮那可能已经挂死的会话」）。⇒ 调用方给的那份恒为 `null`。
2. **传输层**：`runtime.ts` 在 `adapter.prepare()` **之后**拿到生效的那份（`effective.sessionId`），
   自己的空闲看门狗用的就是它（`runtime.ts` 的 `launchSessionId`）⇒ **传输层这一层一直是好的**。
3. **护栏层**：本护栏站在**传输层之上**，`options0.sessionId` 是 prepare **之前**的那份（`null`）
   ⇒ `launchSessionId` 恒为 `null` ⇒ ④ 号信号**整级缺席**（连 unknown 都不是，是「压根没查」）
   ⇒ 裁决只剩「输出事件 / 工作区提交」两个信号 ⇒ openclaw 缓冲通道 stdout 全程静默
   ⇒ 180s 零产出 ⇒ 判死。

```
派单侧 sessionId=null
      ↓
transport.spawn({sessionId:null})
      ↓  adapter.prepare()  ← 断链点：uuid 在这里才产生
   effective.sessionId = be0ac78f-…   （只有传输层看得见）
      ↓
护栏（传输层之上）只拿到 options0.sessionId = null ⇒ ④号信号缺席 ⇒ 误杀
```

**日志文案把复盘带偏了**：事故那两行写的是「会话事件未推进」，
实际是「压根没查」（本护栏连探针都没问）—— 文案与事实不符，是这次误判的直接原因。

## 四、修复

**统一入口**：不在护栏里猜 id、不在装配层复制 adapter 的会话策略，而是让**生效的那份 id 沿既有链路回传**。

| 文件 | 改动 |
|---|---|
| `src/app/services/cli-transport/transport.ts` | `SpawnOptions` 增 `onLaunchSessionId?: (sessionId: string \| null) => void`（可选钩子；缺省 = 零行为变更） |
| `src/app/services/cli-transport/runtime.ts` | 在 `prepare` 之后、**拉起进程之前**回执生效的独占会话 id（`launchSessionId` 计算上移到 prepare 之后，值不变）；钩子抛错只记日志 |
| `src/stratix-gateway/service/model-request-timeout.ts` | 每次尝试接住回执（重试是新会话 ⇒ id 换新的）；④ 号信号改查这份 id；判死日志区分「查了没推进」/「压根没查」/「本轮没有独占会话」 |

口径要点：

- **回执 = 事实**：runtime 回执的 id 与 argv 里 `--session-id` 的值**逐字一致**（单测钉住，非两份拷贝）。
- **null 有确定语义**：按 agent 路由的形态 / openclaw 的 exec 形态 ⇒ 回执 `null`
  （=「本轮确定没有独占会话」，与「还没知道」分得开）⇒ ④ 号信号不查 ⇒ fail closed 逐字不变。
- **只紧不松**：本护栏的判死条件、窗口、重试次数、失败码、死亡来源链**一个字没动**；
  `process-death-watchdog`（进程树护栏）**零触碰**。
- **这不是「放宽」**：判死判据「输出事件 / 工作区提交 / 会话事件推进 三信号皆无才算挂起」
  是模块既有口径，本单**一个字没改**；改的是**信号输入本来是空的**
  （④ 号信号对 openclaw 结构性缺席 ⇒ 护栏实际只按 2/3 个信号裁决）。
  本单把**判据本来就点名要用的那份信号**接上（读口本来就写好了、id 本来就存在），
  不是把判据改松。验收②（真死路径）与「没有独占会话 id ⇒ 照旧 fail-fast」两条用例钉住这一点。
- **文案改真**：事故那类日志今后会写「会话事件流未接入（尚未拿到本轮的独占会话 id）」，
  不再谎称「会话事件未推进」。

## 五、验收

### 5.1 合同验收项

| 验收项 | 结果 |
|---|---|
| ① 子会话持续推进但桥不转发 ⇒ 不得 fail | ✅ 新增用例：传输层回执会话 id、stdout 全程不吐 ⇒ 护栏判活、本轮照常收场（`out = ['done']`），且 ④ 号信号问的正是回执那份 id |
| ② 真死路径保留（确无推进仍 fail-fast） | ✅ 新增用例：会话事件陈旧 ⇒ 仍按现行超时 fail-fast（2 轮 spawn + `code=timeout` + 死亡来源链 `cat=model_request_timeout`） |
| ③ typecheck exit 0 + 全量 jest 0 失败 | ✅ 见 5.2 |
| ④ 撤单 / 取消路径不受影响 | ✅ 取消路径仍走既有 abort → killTree 收尾；本单只增一个可选只读钩子，不改取消语义 |

另钉两条边界：

- **没有独占会话 id ⇒ ④ 号信号整级缺席** ⇒ 照旧 fail-fast（探针一次都没被问）——
  修复**不许**顺带把这一格放宽（fail closed 逐字不变）。
- **重试那一轮是新会话** ⇒ ④ 号信号必须跟着换到新会话 id（不拿上一轮的 id 冒领）。

### 5.2 门禁

| 门禁 | 结果 |
|---|---|
| `npm run -s typecheck` | exit 0 |
| `eslint`（本单改动的 3 个源文件） | 0 新增问题（runtime.ts 的 3 条 `import/order` error 为**存量**：HEAD 副本逐条同红，已用 `git show HEAD:` 副本对照坐实） |
| 全量 jest（标准门禁 `scripts/jest-full-logged.mjs`，冷缓存 + 4096MB 堆，`--maxWorkers=4`） | **exit 0**：847 套件全过（1 skip）/ 12161 例过、17 skip、**0 失败**，352s |
| `git diff --check` | exit 0（干净） |

**关于首轮全量跑出现的 2 例红**（`task-timeout-renewal.test.ts` 差 1ms、
`gateway-boot-health-sequence.test.ts` 预算超 19ms）：二者都是**负载相关的计时边界抖动**，
与本单改动无关 —— 单独复跑 8/8 全绿；标准门禁（冷缓存）复跑全量 0 红。
两条都不碰 openclaw / 会话 id 路径。

### 5.3 新增用例

- `src/stratix-gateway/service/__tests__/model-request-timeout.test.ts`（+5 例）：护栏侧 ④ 号信号口径。
- `src/app/services/cli-transport/__tests__/launch-session-id-receipt.test.ts`（新文件，4 例）：
  传输层回执与 argv `--session-id` 逐字一致 / 调用方给的 id 原样透传 / agent 路由形态回执 null /
  回执缺席零行为变更。

## 六、残留风险（明确不在本单修）

1. **agent 路由形态（`--agent`）没有独占会话** ⇒ ④ 号信号恒缺席 ⇒ 该形态下健康 worker 仍可能被
   180s 零产出误杀。修它需要读「agent 主会话」的活动流，而那会**串味**到别的任务
   （现读口刻意不查，`session-event-liveness.ts` 有明确注释）。⇒ 单独立项，不在本单放宽。
2. **单次工具调用 / 单次模型推理超过 180s 仍会被判 stale** ⇒ 照旧 fail-fast。
   读口只认 `tool_action` / `agent_run` 事件，而 openclaw 的工具事件是
   `tool.action.started` / `tool.action.finished` **成对**写 ⇒ 一个跑 200s 的 `exec`
   期间，最近事件停在 `started` 那条 ⇒ ④ 号信号判 stale。
   这是既有超时语义（事故那两条会话的工具间隔是 4–13s，撞不到这个形态），
   本单**只紧不松**地保留；真要覆盖需要「工具执行中也算活性」这一类新证据，另立项。
3. `readOpenclawLastEventAt` 的扫描下界是 `max(sinceMs, nowMs - 1h)`，**没有上界**
   （理论上会取到 `nowMs` 之后的行）。真机上事件都是当刻写的，影响可忽略；本单未动该读口。
