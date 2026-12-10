# FIX3 wave-a 收修报告(SAC FIX3 · 2026-12-10)

上一轮(FIX2)因时间硬截断留下的两条 major —— F-11 与 A2-5 —— 本轮补齐并收口。
基线 = `sac/wave-a` 最新头(含 FIX2,`7eaa92dd`),分支 `sac/fix3-wave-a`,两个提交:

| 提交 | 内容 |
|------|------|
| `98862fe5` | ① F-11 modelFamilies 复活:评审任务的可领判定加实现者模型族排除 |
| `d7de7467` | ② A2-5 字面闭环:策略池新增可选 `wakeIntervalMs`,泵逐池取值 |

## ① F-11 modelFamilies 复活(`98862fe5`)

**REVIEW2 的问题**:A2 策略池字段 `modelFamilies` 全仓零消费者(死字段),且注释误导
(「一个 worker 属于哪个池看它的模型落在哪一族」—— 与 A2-4 定下的「池归属由 worker 画像
`pool` 标注逐字决定」直接矛盾)。FIX2 报告预告:复活 = 给真消费者,落在 match.ts 的档位门。

**派单的重定义**:评审任务(kind = review)记了实现者时,评审 worker 所在池的模型族不得与
实现者同族,否则不可领(自己不评审自己)。

**实现**:

- `packages/task-engine/src/types.ts`(共享文件,追加式):`CharacterTask` 末尾加可选
  `reviewOf?: TaskReviewOf`;新接口 `TaskReviewOf { family?, pool? }` —— `family` 直记实现者
  的模型族,`pool` 记实现者所在池名(查策略该池的 `modelFamilies`);双写则并计。
  `task-machine.ts` 的 `createQueuedTask` 透传(逐字段挑拣模式,不摊开 input)。
- `src/core/dispatch/match.ts`:新导出 `implementerFamiliesOf(task, policy)`(直记族 ∪ 池词表;
  池不在策略或没记族的那一份不计入);`MatchBlock` 联合加 `'family_conflict'`,`MATCH_STAGES`
  第 2 道改名「档位与族」(`['no_worker', 'tier_insufficient', 'family_conflict']`);
  `capabilityBlock` 在档位检查后做族排除(候选池的 `modelFamilies` 与实现者族有交集 ⇒ 拒)。
- `src/core/dispatch/pump.ts`:`UnmatchedReason` 加 `'family'`(六取一 → 七取一),
  `UNMATCHED_REASON` 表加 `family_conflict → 'family'`。`family_conflict` 是持续性原因,
  不进 `TRANSIENT_MATCH_BLOCKS`(它不由「此刻」决定,过一会儿不会自己清)。
- 用例:match 5 条(同族拒 / 异族放行、只记池、双源并计、非评审或没记实现者不排除、
  首选池顺延到异族池)+ pump 1 条(同族单池 ⇒ blocked `family_conflict` + unmatched
  `reason: 'family'` 精确断言;双池 ⇒ plan 给异族池、unmatched 空)。
- 文档:`docs/SAC-PUMP.md` §3 第 2 道门(含「判不出族不排除」口径)、§7 reason 七取一、
  「会报的只剩」清单加 `family_conflict`。

**语义边界(没有依据就不硬猜)**:任何一边判不出族 —— 任务没记实现者、实现者的池不在策略、
候选 worker 的池不在策略(或池没写 `modelFamilies`)—— 都不排除。`record.model` 没有
model → family 映射,排除只能在池级做;逐 worker 的族判定留给未来有映射表的切片。

**取舍与偏差**:

1. **不动 MCP 面**:全仓没有评审任务的生产者(B05b SPEC 明写「评审与返修调度」不做,`review`
   只是词表里的 kind),故不给入队工具加 `reviewOf` 参数 —— 与 F-05 的 `endPullTaskRound`
   先行先例一致:core 契约先落,生产者归未来的评审调度切片。MCP-SPEC 本提交零改动。
2. **范围裁剪**:REVIEW2 原 F-11 的另一半(无 `pool` 画像落进策略不认识的池会绕过池门)不在
   本单 —— 派单把 F-11 重定义为「modelFamilies 复活 = 给真消费者」,按派单执行;那半仍是
   开放缺口(见「没做的事」)。
3. **F-10 随带落地一半**:`modelFamilies` 的误导注释在 ② 里改成真实语义(评审族排除的族词表);
   字段有了真消费者,「死字段」的另一半(可领判定确实读它)由本提交解决。
4. **认领侧仍是 F-50**:`claimPullTask` 不读策略、不做族排除 —— 泵签票的候选已被 match 挡过,
   但绕开泵的认领(直接调认领入口)没有这道门。REVIEW2 F-50 记的就是这个,不在本单。

## ② A2-5 字面闭环(`d7de7467`)

**REVIEW2 的问题**:B05 第 4 条「每个池的唤醒间隔来自策略」,但池唤醒间隔只有全局可调项
`tuning.poolWakeIntervalMs`,A2 池结构里没有对应字段 —— 字面缺口。FIX2 §4 预告了要动的清单。

**实现**(8 文件):

- `src/core/dispatch-policy/types.ts`:`DispatchPolicyPool` 加可选 `wakeIntervalMs?: number`
  (正的有限数,毫秒;不写 = 回落泵全局可调项)。顺带把 `modelFamilies` 的误导注释改成真实语义。
- `src/core/dispatch-policy/internal.ts`:`DISPATCH_POLICY_POOL_FIELDS` **末尾追加**
  `'wakeIntervalMs'` —— 顺序决定落盘键序与 diff 阅读顺序,只追加不重排(internal.ts 头部
  禁止事项 2 的既有纪律)。
- `src/core/dispatch-policy/validate.ts`:`validatePoolEntry` 按既有 optional 风格
  (`validateBudgetEntry` 同款)验:写了才验,`positiveNumber`(非 integer,与
  `claimGraceMs` / `unmatchedTimeoutMs` 同尺);显式 `undefined` 与没写一样,不落键。
  `shapeHint` 与 118 行注释同步为新形状。
- `src/core/dispatch/pump.ts`:新导出 `poolWakeIntervalMsOf(pool, policy, tuning)`
  (池写了用池的、没写回落全局);两处消费都改走它 —— `basePools` 的 `throttledUntil`
  (上一拍唤醒的节流回放)与拍内副作用 `livePools[pool]`(本拍成交后的节流)。
  `PumpTuning.poolWakeIntervalMs` 注释从「why 不从策略取」改为「全局回落值」。
- 用例:pump 1 条「两个池不同间隔各生效」—— 同一拍两个池各派一条,poolViews 逐池断言
  `throttledUntil`(mini 1 秒 / pro 50 秒,全局 9 秒两个池都不再用);+2 秒后单池登记表
  验行为(mini 放行、pro 被 `pool_throttled` 拦下且节流不动);回落对照(pro 删掉
  `wakeIntervalMs` ⇒ 用全局 9 秒,+2 秒醒不了)。validate 1 条(落键序
  `modelFamilies → concurrency → wakeIntervalMs`、显式 `undefined` 不落键、
  0 / 负数 / 字符串按路径拒)。另有两处既有断言随新文案更新(shapeHint 文案、
  未知字段「这一层只认」清单)—— 这是字段新增的合法断言更新,没有放宽任何断言。
- 文档:`docs/SAC-PUMP.md` §4 新增「唤醒节流」bullet、§10 表行改「全局回落值」、
  §11 翻案(原文「唤醒间隔是泵的可调项不往 A2 塞」→ 已进 A2,留痕);§12 测试索引同步。
  `docs/MCP-SPEC.md` §2.26 示例(glm 池带 `wakeIntervalMs: 45000`,§2.27 diff 示例同步)、
  §2.27 数字规则加 `pools.*.wakeIntervalMs` + 新增可选字段说明一条、§5.5 版本演进表
  新增 **v1.33** 行(顶插,只加不删)。

**取舍**:校验口径选「可选正数」而非 integer —— 与既有时间量字段(`claimGraceMs` /
`unmatchedTimeoutMs` / `budgets.*.perHour`)同一把尺;`0` = 不节流的语义只留在全局可调项
(服务按节拍填),池级写了 `0` 按正数规则拒。缺省值不塞进 `defaults.ts`(空池策略无池可填)。

## 动过的共享文件(COMMON.md 清单内)

| 文件 | 提交 | 增量 |
|------|------|------|
| `packages/task-engine/src/types.ts` | ① | 末尾追加 `TaskReviewOf` 接口与 `CharacterTask.reviewOf?`;改后跑了 `npm run build:task-engine`(exit 0) |
| `packages/task-engine/src/task-machine.ts` | ① | `createQueuedTask` input/返回加可选透传 |
| `docs/MCP-SPEC.md` | ② | §2.26 示例、§2.27 守门两条、§5.5 v1.33 行(顶插) |

共享文件全部追加式最小增量;既有条目零重排。不新增任务相位取值;不改既有 MCP 工具的参数语义
(`policy` 入参 schema 仍是 `additionalProperties: true` 自由对象,校验行为变化记在 v1.33 行)。

## 门禁(五条,最终 HEAD = `d7de7467`,全绿)

1. **typecheck×3**:`npm run typecheck` / `typecheck:app` / `typecheck:tests` 全 exit 0。
2. **eslint(改动源文件)**:`match.ts` / `pump.ts` / dispatch-policy 三件 / task-engine 两件,
   exit 0、零输出(只列改动源码文件,不含测试)。
3. **定向 jest**:`src/core/dispatch src/core/dispatch-policy --runInBand` 5 套 112 条全过
   (含新增 F-11 6 条 + A2-5 2 条);`src/architecture --runInBand` 31 条全过。
4. **全量 jest**:`--maxWorkers=4` 577 套通过(1 套既有 skip)、9934 条通过(19 条既有 skip),
   68 秒,0 失败。
5. **`git diff --check origin/master..HEAD`**:exit 0(无空白错误)。

全部经 cpu-lock 串行跑(`flock`),jest 用 `--maxWorkers=4`;commit ① 之后、② 的改码之后
各跑过一轮定向 jest + typecheck 才提交。

## 给集成者的提示

- **v1.33 行为变更**:此前提交带 `pools.*.wakeIntervalMs` 的策略会被 `dispatch_policy_invalid`
  拒(未知字段),现在合法并生效;没写该字段的池校验与派活行为逐字不变(既有策略文件零改动兼容)。
- `modelFamilies` 从此有真消费者(评审族排除);给池填这个词表时按「族 = 提供方」粒度填
  (如 `qwen` / `minimax` / `glm`),与 `reviewOf.family` 的取值口径一致。
- 评审任务的 `reviewOf` 目前没有生产者(MCP 入队不带这个字段);等评审调度切片接入时,
  pump 的 unmatched `reason: 'family'` 会直接出现在读口,读方要认这个新枚举值。

## 没做的(留痕,不是本单欠账)

1. **F-11 的另一半**:无 `pool` 画像的 worker 落进策略不认识的池时绕过池门 —— 派单重定义了
   F-11,那半不在本单;缺口仍在,后继切片或评审再立项。
2. **认领侧族排除(F-50)**:`claimPullTask` 不读策略;绕开泵直接认领没有 `family_conflict` 这道门。
3. **逐 worker 的模型族映射**:`record.model` → 族 的映射不存在,排除只能池级;有映射表后可下沉到
   worker 级(更细,能放行「同池异族」的候选)。
4. **评审任务生产者**:全仓无评审任务入队口(B05b 明写不做);`reviewOf` 的写入方是未来切片。
5. **真机门禁**:本轮只跑了仓库内门禁(COMMAND.md 的五条),没起真机验证逐池节流的实测表现;
   全局节流的既有行为未变,风险低。

## 会话留痕

- 报告与两个提交都在 `sac/fix3-wave-a` 分支;未 push、未开 PR、未动 master。
- 暂存区里的 `reports/sac/REVIEW2-wave-a.md` 是本单开始前就存在的暂存(非本单改动),
  两个提交都用显式 pathspec 避开了它;它仍在暂存区,留给派单方处置。