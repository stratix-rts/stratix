# 警觉P1 openclaw 通道墙钟强收对齐（boot 重启重生堵口 + 三通道守卫钉子）

- 任务：`task_1797397222409_4`（警觉P1 · wall-clock / openclaw 通道）
- 执行者：**试锋**（Stratix worker）；通道：**dsh**
- 未 push / 未开 PR / 未 merge；只写自己的 worktree 与交付分支。

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797397222409_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797397222409_4
$ git rev-parse HEAD
086e59bf2f4f83238a0902de0de0ea451d2241ee
```

- 基线：`086e59bf`（工作树干净起跑；交付分支 `stratix/task_1797397222409_4`）。
- 本单改动（未提交，留待验收）：
  - `src/stratix-gateway/service/boot.ts`（+126 / −2）
  - `src/stratix-gateway/__tests__/wall-clock-resume-guard.test.ts`（新增，3 例）
  - `src/app/services/cli-transport/__tests__/wall-clock-three-channel-guard.test.ts`（新增，3 例）
  - `reports/weak-model/wall-clock-openclaw-20261216.md`（本报告）

## 一、结论

**openclaw 通道与 claude-code / dsh 通道在「墙钟强收」上对齐为同一律；重启重生这条唯一的漏收路径已在 boot 堵死。**

两层事实：

1. **通道层（transport）本就三通道同律**：deadline 看门狗长在 `cli-transport/runtime.ts` 的
   `effective`（= `adapter.prepare` 之后的 spawn 合同）上，与 adapter 形态无关 —— openclaw 的
   exec 形态（`prepareOpenclawExec`）只做纯展开（sessionId 归 null / TMPDIR 注入 / env 合并），
   `timeoutMs` / `idleTimeoutMs` 原样透传。新增三通道守卫测试把这一律钉成门禁钉子。
2. **服务层（boot 对账交接链）确有一处漏收**，已堵：超墙钟的 running 行躲进
   「服务重启 → 开机对账转 queued → 交接泵重生」这条路径 —— 对账转 queued 那一拍不查墙钟，
   且 `startedAt` 已被对账抹成 null ⇒ 续接轮的墙钟账清零 ⇒ 重生出一个只读新进程，
   到真墙钟点时既不退也不产出，只能手工取消。已在 boot 装配墙钟复核壳堵死。

## 二、事故复盘（task_39 时间线，真机证据）

| 时刻 | 事件 | 病理 |
|---|---|---|
| 10:19 | openclaw 角色接单（timeoutMs=1800000 = 30 分钟） | 派单正常 |
| 10:26 | 任务起跑（started_at 落库） | 墙钟账开始走 |
| 10:28–10:39 | 中间产物正常产出 | 任务本身活着 |
| 11:12 | 服务进程重启；开机对账把 running 行转 queued 交交接泵 | **对账不查墙钟**；`startedAt` 被抹成 null ⇒ 原始起跑时间丢失 |
| — | 交接泵重排队 → 重生只读新进程 | **续接轮墙钟按轮重算**（超时账清零）；重生进程零 CPU 僵挂 |
| 11:26 | 真墙钟到点（10:26 + 30 分钟） | 重生进程既不退也不产出（它的墙钟账是新起的） |
| 11:26+ | 用户手工取消 | 超墙钟 37 分钟才收束 |

**对照组（同一时段，证明 transport 层无差）**：CC 通道 3600s 恰点强收、dsh 通道 1800s 恰点强收
—— 两例都是「墙钟到点 ⇒ SIGTERM 杀树 ⇒ 终局 error{timeout}」准点落地，没有重启介入 ⇒
通道层看门狗工作正常。唯一漏收的是 openclaw 通道**叠加了重启**的那一条 ⇒ 缺口在
「重启 → 对账 → 交接」链，不在 adapter。

**根因链（三环，缺一不僵挂）**：

1. `reconcileOrphanedTasks` 判「续接证据齐全」转 queued 时**不检查墙钟**（instance-loader-node.ts）；
2. 对账重排队把 `startedAt` 抹成 null（`{status:'queued', output:'', startedAt:null, endedAt:null}`）
   ⇒ 交接层拿不到原始开工时间；
3. 兜底巡检 `reapTimedOutTasks` 收不了重启旧账（门槛要求 `activeRuns` 里有这条任务的执行环，
   重启后旧 running 行没有执行环）⇒ 「重启重生」是唯一缺口。

修复前：三环齐备 ⇒ 重生僵挂。修复后：boot 在对账起跑前拍 running 行快照（原始 startedAt /
timeout_ms 只在 pre-reconcile 的库行上），交接时复核墙钟 —— 超钟的行落 failed 终态，
不再交接 ⇒ 环 1、2 被同时切断。

## 三、修复本体（src/stratix-gateway/service/boot.ts，+126/−2）

### 3.1 `createWallClockResumeHandoff`（模块级导出工厂，可不经 bootStratixService 直测）

- **装配拍**：`loadRunningTasks(db)` 拍下复核基线（`Map<taskId, PersistedTaskRecord>`）；
  读失败 ⇒ 基线为 null ⇒ 堵口退化为不设防（只记日志，不挡 boot —— 与对账「失败不挡 boot」同口径）。
- **交接拍**（对账把 record 交给 `onTaskRequeued` 的同一签名壳）：
  - 基线缺行 / `startedAt` 非数字 ⇒ 照旧交内层 handoff（没有起跑时间就没有超时账可算，**不猜、不误杀**）；
  - `timeoutMs` 取该行自己的值（非正 / 非有限 ⇒ 缺省 `DEFAULT_TASK_TIMEOUT_MS = 600_000`，
    与执行环 `effectiveDeadlineMs` 同一把尺）；
  - `now - 原始 startedAt >= timeoutMs` ⇒ **不交接**，落既有 failed 终态：
    `upsertTask(db, { ...snapshot, status:'failed', output:'墙钟硬超时（…）：服务重启后不再重生只读新进程…', endedAt })`
    （status / output / started_at / ended_at 按 excluded 覆盖，timeout_ms 等按 COALESCE 保旧 ——
    upsertTask 的既有列清单正合堵口需要）；
  - `task_meta` 清 `restartResume` 标记（自写 SQL read-modify-write 保未知键，与
    instance-loader-node 的 `updateTaskMeta` 同口径；该 helper 是模块私有，不可改文件，故在
    boot 侧自备）—— 否则出队守门还会把这条 failed 行当可续接的排队单；
  - `options.storage?.syncTaskProjection` 在场时同步账本投影（SAC FIX6 · L1-M1 铁律：旁路写必须带投影）；
  - 落账抛错只记日志（不挡 boot、不挡其它行的交接）。
- 未超墙钟 ⇒ 照旧交内层 handoff（`createResumePumpHandoff` 产物），合法续接行为逐字不变。

### 3.2 bootStratixService 接线（一处装配、两处对账共用）

- `guardedTaskRequeued` 在 `onTaskRequeued`（内层交接泵）之后装配 —— 基线快照因此落在
  **两个对账调用点起跑之前**；
- `instanceLoader`（project.enter 侧）与 `orphanReconcile`（开机侧）的
  `onTaskRequeued` 都换成复核壳 —— 同一把尺，两条对账路径都堵。

## 四、守卫测试（新增两个文件，6 例全绿）

### 4.1 `src/stratix-gateway/__tests__/wall-clock-resume-guard.test.ts`（boot 堵口）

真实 sql.js Database + `ensureCharacterTasksTable` + `upsertTask` 种行 + `restartResume`
标记直种 `task_meta` 列（DAO 读口不认这个键，SQL 种标与 instance-loader-node 写入口径一致）：

1. **超墙钟行**：不交接（handedOff 空）+ failed + output 含「墙钟硬超时」+ ended_at 复核时刻 +
   标记已清 + 日志留痕；
2. **未超墙钟行**：照旧交接，库行不被碰（running 原样）；
3. **timeout_ms 缺省 ⇒ DEFAULT_TASK_TIMEOUT_MS 当尺**（起跑 700s 前、缺省墙钟 600s ⇒ 拦截）；
   **基线缺行 ⇒ 不猜、照旧交接**（行在基线拍完后才种库）。

边界语义与执行环一致：`elapsed >= timeout` 判超（恰在到点那 1ms 交接 = 已超 ⇒ 拦截；
差 1ms 交接 = 合法续接）。

### 4.2 `src/app/services/cli-transport/__tests__/wall-clock-three-channel-guard.test.ts`（通道层）

仿 `runtime-exit-settle.test.ts` 剧本，三通道各一例（claude-code / dsh / openclaw-exec）：
`createFakeProcessFactory({autoClose:false})` born-silent 僵挂 + `timeoutMs:100`（墙钟）、
`idleTimeoutMs:5000`（远大于墙钟 ⇒ idle 看门狗不抢跑，死因只能是墙钟）+ jest 假时钟：
`advanceTimersByTimeAsync(100)` ⇒ 断言 `kills === ['SIGTERM']`；`collect()` 自然返回
⇒ 终局 `error{timeout}`、message 含「调用超时」、零残留 promise。
openclaw 例走 `createOpenclawAdapter({ exec: true })`（本单事故形态）——
`effective = await adapter.prepare(options)`（runtime.ts:811）在 prepare **之后**才读
`timeoutMs` / `idleTimeoutMs`，exec prepare 的纯展开透传这两个值 ⇒ 看门狗武装成立。

## 五、门禁数字（全部本单亲跑，串行 maxWorkers=1）

| 门禁 | 命令 | 结果 |
|---|---|---|
| ① 主 typecheck | `npm run typecheck` | ✅ 0 错（含 task-engine 双 tsconfig 构建） |
| ② 测试 typecheck | `npm run typecheck:tests` | ✅ 0 错 |
| ③ 通道守卫 | `npx jest src/app/services/cli-transport --maxWorkers=1` | ✅ 9 套件 / **61 过 / 0 失败**（含新增 3 例） |
| ④ boot 堵口守卫 | `npx jest src/stratix-gateway/__tests__/wall-clock-resume-guard.test.ts --maxWorkers=1` | ✅ 1 套件 / **3 过 / 0 失败** |
| ⑤ boot 回归面 | m2-12-lobby-card + resume-pump-handoff + multi-instance-aggregate + pull + mission-wip-observability + task-list-status-same-source（maxWorkers=1） | ✅ 7 套件 / 92 过 / 0 失败 |
| ⑥ 对账回归面 | instance-loader + task-orphan-reconcile + task-orphan-queued-reconcile（maxWorkers=1） | ✅ 3 套件 / 29 过 / 0 失败 |

**回归面确认（动手前核查）**：4 个 bootStratixService 相关测试套均不经「db + 种 running 行 +
走开机对账」路径种 running 行（m2-12 无 db；resume-pump-handoff 直调 reconcile 并自带 handoff；
aggregate / pull / observability 直塞 store 或走票面），理论上不触发复核壳 —— ⑤/⑥ 实跑全绿证之。

## 六、写范围与口径自检

- **allowed_paths 合规**：改动仅 `src/stratix-gateway/service/boot.ts`、
  `src/stratix-gateway/__tests__/**`（新建目录，属允许清单）、
  `src/app/services/cli-transport/__tests__/**`、`reports/weak-model/**`。
  未触碰 `instance-loader-node.ts` / `claude.ts` / `dsh.ts`（openclaw.ts 也未改 —— 通道层无缺陷，
  只补守卫钉子）。
- **零残留口径**：堵口不新增状态词（failed 是既有终态）、不新增表列、不改对账本体判定 ——
  修复全部收敛在 boot 装配层的一个壳函数；未超墙钟的合法续接路径行为逐字不变。
- **术语**：按 docs/UBIQUITOUS-LANGUAGE.md —— 「任务合同」（预算与超时是合同字段）、
  「确认开工 ≠ 派活」等口径未违背；「墙钟 / timeout_ms / 续接窗口」为本表未收录的实现词，
  按规则 1 在本报告首次出现处就地定义（墙钟 = 任务级硬超时预算，尺源 timeout_ms，
  缺省 DEFAULT_TASK_TIMEOUT_MS）。
