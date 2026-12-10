# SAC E16 · 工作链会话衔接（Link 模型）实施报告

> 切片：E16（会话衔接）。合同：`designs-2026-12-09/sac/specs/E16-session-linkage.md`；
> 模型背景：PLATFORM-DESIGN §6.4（owner 2026-12-10 16:44/16:45 定案）。
> 分支 `sac/e16-session-links`（基线 master 头 1761f479）；交付一（决策器 + 落账）、
> 交付二（adapter 接线 + RETAINED 池）、交付三（文档）、测试、门禁五条、报告、提交。本报告覆盖全量改动。

## 1. 改动清单（file:line）

### 1.1 链类型与判定器（交付一 · 纯模块）

- `packages/task-engine/src/types.ts:313-347`：`LINK_STATES = ['open','stalled','closed']` + `LinkState`
  + `isLinkState` 守卫 + `TaskLinkRecord`（linkId / taskId / approachFingerprint / sessionId? /
  scoreHistory / rounds / state / createdAt / closedAt?）；`CharacterTask` 增可选 `link` 字段
  （:135）—— **链状态是 links 自己的字段，不是任务相位**（:133 注释钉住）。
- `src/core/link/resolve-link.ts`（新建，197 行，纯函数零 IO）：`resolveLink` 三分支
  （:159-193，判定顺序即合同：open 链 → fresh / 指纹不同 → reapproach(angle-change) /
  tailIsStalled → reapproach(stalled) / 无凭证 → fresh+note / 否则 continue）；
  `tailIsStalled` 全局爬山语义（:133-145，「无提升」= 不高于此前所有轮最高分，与 E15 accept
  同口径；史长不足 killRounds+1 不判）；`normalizeKillRounds`（:118-121，非有限 / <1 回缺省）；
  `normalizeScore`（:124-125，NaN/∞ = 无信号）；`approachFingerprintOf`（:86-93，FNV-1a 32 位
  8 位 hex）；`advanceLinkRound`（:104-111，结算位推进用纯函数）；`DEFAULT_KILL_ROUNDS = 2`。
- `src/core/link/index.ts`（新建）：桶导出，app 层只从这里 import。
- `src/core/types.ts:555-556`：E16 再导出块（core/types 是**显式再导出**而非 export *，
  新类型要手动补 —— 本切片踩过一次 tsc 才补上）。

### 1.2 落账（交付一 · links 持久化 + 投影联动）

- `src/app/services/persistence/task-record-dao.ts`：
  `PersistedTaskRecord.link?`（:205-207）；DDL 加 `link TEXT`（:246 段）；`ensureLinkColumn`
  兜底（:458-465，PRAGMA → ALTER ADD，幂等）+ `ensureCharacterTasksTable` 末尾调用（:537）；
  INSERT 列清单 / VALUES（:565-566）与 upsert COALESCE（`link = COALESCE(excluded.link, 表.link)`
  —— 不带链的旧快照不抹账）；9 处 SELECT 列清单全带 link；`serializeLink` / `parseLink`
  （:742-786，读口粗筛不抛：必填四串 + isLinkState + rounds 非负整数 + createdAt 有限 +
  scoreHistory 有限数数组，sessionId / closedAt 可选键）。
- `src/stratix-database/StratixDatabase.ts`：`TARGET_SCHEMA_VERSION = 21`（:173）+ v21 注释块
  （:162，与 v19/v20 同先例）；建表 DDL 加 link 列（:465）+ `migrateTaskExecutionColumns`
  补列兜底（:405 段）。
- `src/app/services/task-service.ts:1551`：事件 → 持久记录带 `link`（与 goal 同一张车）。
- `src/app/services/persistence/instance-loader-node.ts:147`：副本装载带回 link。
- `src/core/ledger/ledger-projection.ts`：源行形状加结构子集 `link?`（:120-129，本文件零
  import 纪律）；`trailLinkLine`（:266-279，`link <linkId> state=<state> rounds=<n>[ session=<id>]`，
  linkId / state 可用才渲染，rounds 缺数渲染 `?`）；派生序 claim → stage → **link** → outcome
  （:299-300）；`renderLedgerTask` 的 trail 从 `slice(0, 3)` 改 `slice(-3)`（:213）——
  「recent trail」取**最新** 3 条，链行是新事件不能被 claim 挤掉。
- `src/app/services/goal-service.ts:485-521`：`readLatestGoalTrailLine`（新导出，同步读、
  从尾往回找第一条可解码且分数有限的行；文件缺失 / 没 goal ⇒ null 不抛）—— 链判定的
  分数信号来源（分数 + 轨迹行时刻指纹 `at`）。

### 1.3 adapter 接线（交付二）

- `src/app/services/wake-adapter.ts`：
  - 开关缺省翻转：`parseSessionReuseSwitch` 没设 / 空串 ⇒ **on**（:94-103；E14 时代 off）；
  - 链参数：`RETAIN_TTL_MS` / `REWORK_KILL_ROUNDS` 裸名环境变量（:110-113），
    `DEFAULT_RETAIN_TTL_MS = 30*60_000`、`MAX_RETAINED_SESSIONS = 128`（:116-119），
    `parseBoundedIntSwitch`（:131-146，非 ≥min 整数 fail-safe 回缺省 + 告警）；
    options 覆盖 > env > 缺省（:399 / :409）；`nowOf`（:410）；
  - 状态：`sessionsByPool` 条目加 `lastDeliveredAt`（:154-159）；`consumedScoreAt`
    （:413-418，taskId → 已消费轨迹行 `at`，分数防重；重启失守至多一次重记）；
  - `sweepRetainedExpired`（:427-437，判定读口前清扫，超 TTL 销毁 + 日志）；
  - `judgeLink`（:446-490）：每次 wake 一次（重试不重判）；开关 off / 链端口缺 / 任务读不到
    ⇒ null（链层让位）；分数信号经 consumed 判定后传 resolveLink；continue 日志明说
    「exec 通道无续接旗标，本单按冷启动形态起」；reapproach **判定位一笔关链写**
    （:479-483，stalled / closed 按 reason + closedAt）；fresh 带 note；
  - `wakeOnce` 第三参 `linkJudgement`（:492-495）；`chainTakesOver`（:536-537）：
    链接管（continue / reapproach）时 E14 池级决策不跑（:538）；
  - `settleLinkAdvance`（:598-635，**结算位**）：exit 0 + 信封凭证才写；有 open 链 ⇒
    rounds+1 / 首绑凭证 / 分数按 `at` 防重追加；无 open 链（fresh 轮或链刚被本单
    reapproach 关掉）⇒ **开新链**（rounds=1「开链那一单算第 1 轮」、凭证当场绑定、
    createdAt = nowOf()）；异常只进日志不绑架退出上报；
  - `settleSessionRegistration`（:644-672）：登记盖 `lastDeliveredAt`（TTL 起点）+
    全局 128 条兜底的最老让位循环（:648-660）+ exit-0-with-credential 分支调
    `settleLinkAdvance`（:668）；窗口内非 0 退出不走这里（泵重试路，登记原样）；
  - 外层 wrapper：`judgeLink` 在重试循环外（:745），两次 `wakeOnce` 传同一份判定（:748/755）；
  - 文件头禁止事项 6 / 7 更新（缺省 on 红线 + 判定位 / 结算位记账纪律）。
- `src/app/services/dispatch-pump-service.ts:179-189`：`DispatchPumpPorts` 加链三口
  `getTaskLink` / `setTaskLink` / `readTaskScore`（结构化类型；成对接入才启链层，:519-524）。
- `src/stratix-gateway/service/stratix-service.ts:738-757`：组合根接线 —— getTaskLink 读
  store 世界态 `task.link`；setTaskLink 函数式 setState 替换 + `persistLinkTask`
  （taskEventToRecord → persistTask，try/catch warn 不绑架）；readTaskScore 接
  `readLatestGoalTrailLine`（pumpDataDir + 任务 goal）。

### 1.4 文档（交付三）

- `docs/SAC-SESSION-LINKS.md`（新建）：资产 / 包袱二分、三分支判定、终止判据语义、
  判定位 vs 结算位记账纪律、参数表（`STRATIX_SESSION_REUSE` / `REWORK_KILL_ROUNDS` /
  `RETAIN_TTL_MS` + `MAX_RETAINED_SESSIONS`）、E14 分工边界（池级 vs 链级对照表 +
  先链后池次序）、owner 原始例子对照表、观测（决策日志 / trail 链行 / 库列）、
  边界与已知偏差。
- `docs/MCP-SPEC.md`：唤醒票段 E14 句改写（缺省 on，v1.42）+ 新增链判定一行（不改工具语义）；
  §5.5 版本演进追加 v1.42 行（只加不删）；抬头状态行 v1.41 → v1.42。
- `docs/SAC-SESSION-REUSE.md`：抬头注记 + §4 开关段缺省翻转 + RETAINED TTL / 链接管一句 +
  §6 排障第 1 条更新（没设 ⇒ 缺省 on）。

### 1.5 测试（合同「测试」节全项）

- `src/core/link/__tests__/resolve-link.test.ts`（新建，21 用例）：三分支全量（continue /
  stalled 两段式 / angle-change / fresh 三来源）+ 无 sessionId 链 note + 判定顺序
  （stall 先于无凭证检查）+ 分数持平（窗口内持平不推翻提升 / 窗口外持平杀）+
  首轮无分数 / NaN ∞ 无信号 + killRounds=1 / =3 / 非法值归一 / 史长不足 +
  多链并存取最新 + TaskLinkRecord 直作输入 + LINK_STATES 词表与相位词表零交集 +
  advanceLinkRound 分数追加 / 无分数轮不追加 + 指纹稳定性 / 空串偏移基。
- `src/app/__tests__/wake-adapter.test.ts`（+272 行）：E16 describe 四条（continue 链接管
  + 降级日志明说 + 结算推进轮数 / reapproach 判定位关链一笔写 + 结算位开新链全弧 /
  TTL 期内 reuse + 超时销毁 cold（时钟注入）/ 开关 off 链层整体让位 + argv 逐字节快照）；
  E14 合同性更新：`parseSessionReuseSwitch` 没设 ⇒ `{enabled:true}`（缺省翻转），
  off 快照只留显式 `=0`，新增「缺省 on 池级照跑」对照组，「开关 off ⇒ 登记不维护」
  补钉显式 `=0`。测试不删、不 skip、无断言放宽 —— off 快照与列序断言是**扩列**不是放宽。
- `src/app/__tests__/persistence/task-link-column.test.ts`（新建，6 用例，仿 task-goal-column
  全套）：新库 v21 + link 列 / StratixDatabase 链补列（DROP COLUMN 模拟 v20 老库）/
  DAO 路径幂等补列 / 往返（全形态 + 可选键缺席形态）/ COALESCE 保护 / 坏形状六种不外泄。
- `src/core/ledger/__tests__/ledger-projection.test.ts`（+67 行）：链行派生序插在 stage 与
  outcome 之间 / 无凭证不带 session= 尾巴 / 坏形状不产行不抛 / rounds 缺数渲染 `?` /
  4 行轨迹渲染取最新 3 条（claim 让位，链行与结局在场）。
- schema 版本断言机械适配：16 个 persistence 套件共 38 处 `toBe(20)` → `toBe(21)`（逐处
  核验均为 `MAX(version)` / `versionOf()` 断言；带注释链的 6 件追加「；v21 = character_tasks
  增 link 列（SAC E16）」）；`task-pull-fields.test.ts:622` 的 DDL 尾部列序断言
  `slice(-5)` → `slice(-6)`（link 落在 goal 之后，与两条建表路径的实际列序一致）。

## 2. 设计定案（实现中的关键取舍，均已写进源码注释）

1. **记账两位点**：判定位（每次 wake 一次）只产出决策 + 至多一笔关链写；轮数 / 分数 /
   凭证推进全在结算位（exit 0 + 信封凭证，一进程至多一次）。幂等论证：reapproach 的关链
   写在起新单前可见 ⇒ 重派重判时旧链已关 ⇒ 判定落 fresh ⇒ 冷启动，与 reapproach 落地形态
   一致；崩溃轮不推进、重派不重记账（wake-adapter.ts 文件头禁止事项 7）。
2. **开链延到结算位**：链上不存在「无凭证 open 链」常态（开链那一单结算时 rounds=1 且凭证
   当场绑定）⇒ resolveLink 的 fresh+note 分支成为防御性路径 —— 单测仍按合同覆盖它。
3. **分数防重按轨迹行时刻指纹（`at`）**：value-equality 栅栏会让平线分数永久冻结、
   positional 栅栏在 settle-open 链上有 off-by-one，`at` 指纹两头都不沾。
4. **stall 判据的全局爬山语义**：「无提升」= 不高于此前所有轮最高分（非轮间局部提升），
   与 E15 accept 同口径；combined 形式（史 + 本轮合并判）与合同两分句等价。
5. **指纹输入 = 任务合同文本**（`task.spec?.text ?? task.prompt`），不是 wake prompt ——
   票 id / 密钥每单变，进指纹每单都是 angle-change。
6. **先链后池**：链判定 continue / reapproach 接管时 E14 池级决策不跑；fresh 才进池级；
   链三口没接 = 纯 E14 行为（惰性，渲染侧不受扰）。

## 3. 偏差与已知限制（如实）

1. **fresh 带 note**：合同 LinkDecision 的 fresh 变体没写 note 字段；「没有 sessionId 的链
   按 fresh 处理**并注明**」要求注明有落点 ⇒ note 作为 fresh 的可选字段（合同基础形状的
   兼容扩展，consume 方只读 action 不受扰），note 内容进决策日志。
2. **慢门禁 pipeline jam skew**：结算只追轨迹最新一行；两轮分数在两次结算之间同时落地时
   较旧一行被跳过（H 有 gap ⇒ stall 检测延迟一轮，fail-safe 方向）。
3. **重启失守一次重记**：`consumedScoreAt` 是进程内存，重启即失 —— 重启后首个结算至多把
   最后一行分数重记一次（聚合面 skew，不放大成误杀）。
4. **rounds 语义**：rounds = 已结算轮数（崩溃轮不计）；「开链那一单算第 1 轮」在开链时记
   rounds=1 —— 合同「每轮分数」进 scoreHistory，史与轮数不必等长（无分数轮不追加）。
5. **RETAINED 并发上限的落地形态**：合同「RETAINED 并发上限 = 池并发位」由结构性不变量
   保证（登记本身每池最多一条，登记在结算位生成、池键唯一）——不另设配置项；跨池兜底
   `MAX_RETAINED_SESSIONS = 128` 是代码常数非常量环境变量。
6. **exec 通道降级不变**：continue / reuse 决策在 exec 通道按冷启动形态起 + 日志明说
   （上游 `agent exec` 拒绝 `--session-id` / `--resume`，实测见 E14 报告）—— 合同交付二的
   原文要求，非本切片偏差。
7. **门禁④第一轮 1 处失败**：`task-pull-fields.test.ts` 的 DDL 尾部列序断言（`slice(-5)`
   五列清单）没在版本断言清扫的 grep 里 —— link 列落在 tail 后失配；按列序如实扩到
   `slice(-6)` 六列（非放宽：仍逐列钉死次序），第二轮全量绿。

## 4. 门禁（五条，全部经 cpu-lock 串行，Node 23.11.1）

### 附录 A · typecheck（门禁 ①）

```
bash cpu-lock.sh sh -c 'npm run typecheck && npm run typecheck:app && npm run typecheck:tests'
[cpu-lock] 结束 exit=0
[task-engine dist] 清单已写入 …/build-manifest.json fingerprint=57a5f036cd7a19f7… files=9
```

### 附录 B · eslint（门禁 ②）

```
npx eslint --cache <13 个改动源码文件>   # 只列源码，不列 __tests__ / scripts / tests（ignorePatterns 判死坑）
[cpu-lock] 结束 exit=0（无输出 = 干净）
```

13 个文件 = `packages/task-engine/src/types.ts` + `src/core/link/`（resolve-link、index）+
`src/core/ledger/ledger-projection.ts` + `src/core/types.ts` + `src/app/services/**`
（wake-adapter、dispatch-pump-service、goal-service、task-service、persistence 2）+
`src/stratix-database/StratixDatabase.ts` + `src/stratix-gateway/service/stratix-service.ts`。
第一轮 1 个 `import/order` 错（stratix-service 的 goal-service import 位置），归位后复跑绿。
JSON 证据（`--format json`）：`files=13 errorCount=0 warningCount=0`。

### 附录 C · 定向 jest + architecture（门禁 ③）

```
npx jest src/core/link src/core/ledger/__tests__/ledger-projection.test.ts \
        src/app/__tests__/wake-adapter.test.ts \
        src/app/__tests__/persistence/task-link-column.test.ts --runInBand
Test Suites: 4 passed … Tests: 81 passed …   exit=0

npx jest src/architecture --runInBand
Test Suites: 5 passed … Tests: 31 passed …   exit=0
```

### 附录 D · 全量 jest（门禁 ④）

```
npx jest --maxWorkers=4
Test Suites: 1 skipped, 606 passed, 606 of 607 total
Tests:       19 skipped, 10377 passed, 10396 total
Time:        44.745 s        exit=0
```

收尾过程（如实记）：第一轮 1 套件 1 用例失败（task-pull-fields 的 DDL 尾部列序断言，
见 §3.7），扩列修复后第二轮全量如上 exit=0。

### 附录 E · git diff --check（门禁 ⑤）

```
git diff --check --cached origin/master
（无输出 = 无空白错误、无冲突标记）     exit=0
```

## 5. 三句话结论

E16 全部合同项落地：resolveLink 纯判定器（三分支 + 全局爬山终止判据 + 显式声明换指纹）、
links 落账（`character_tasks.link`，schema v21 纯加列，链状态不是任务相位）+ 投影 trail 链行
（recent trail 取最新 3 条）、adapter 接线（先链后池、判定位 / 结算位两位点记账、
TTL 30 分钟 + 128 全局兜底、`STRATIX_SESSION_REUSE` 缺省翻转 on 且 off 全链路冷启动逐字节同旧版）。
门禁五条经 cpu-lock 串行全绿（typecheck / eslint 13 文件 0 错 / 定向 112 用例 / 全量 10377 用例 /
diff --check）；测试 35 用例新增 + 38 处版本断言 + 1 处列序断言机械适配，零删除零 skip 零放宽。
铁律逐条守住：E15 goal 状态机零接触（goal-service 只加只读函数）、既有 MCP 工具语义零改动
（SPEC 只加一行说明 + 版本行）、不新增任务相位取值（LINK_STATES 与 TaskStatus / GOAL_PHASES
零交集有测试钉住）。
