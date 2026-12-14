# dsh 车道加固方案（MM 轨 · 试墨）

> 单号：task_1797193742429_3 · 分支 `stratix/task_1797193742429_3`
> 性质：**纯报告，零代码改动**（只读分析）
> 基线：`origin/master` = `967a946c`（本 worktree HEAD 与之同点）
> 日期：2026-12-14
> 术语口径：**见 §0.3**（派单点名的 `docs/UBIQUITOUS-LANGUAGE.md` 在本仓库不存在，已按仓内既有先例处置）

---

## 0. 开工自证与口径声明

### 0.1 开工时的实际工作目录与分支

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797193742429_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797193742429_3
$ git rev-parse --short HEAD
967a946c
$ git status --short
（空 —— 开工时工作区干净）
```

### 0.2 本单的边界（已守）

| 约束 | 状态 |
|---|---|
| 只读分析，不改任何产品代码与测试 | ✅ 本单只新增本报告一个文件（`reports/designs/dsh-lane-hardening-MM轨.md`） |
| 基线 origin/master 独立 worktree | ✅ worktree HEAD = `967a946c` = `origin/master` |
| 不 push / 不开 PR / 不 merge | ✅ 未执行任何写远端或合并动作 |
| 独立解题（不读另一轨道分支/工作区/结果） | ✅ 全部证据取自 `origin/master` 与本 worktree；未取用另一轨道的任何产物 |
| 证据全部引用真实事故 id | ✅ 见 §2 事故台账与 §3 归因表 |

### 0.3 术语口径（诚实交代：点名文件不存在）

派单要求「术语按 `docs/UBIQUITOUS-LANGUAGE.md`」。**该文件在本仓库（origin/master）不存在**，仓内已有两处先例如实记录了同一事实：

- `docs/deprecations/agent-panel-group-mode.md:83`：*「注：派单引用的 `docs/UBIQUITOUS-LANGUAGE.md` **在本仓库不存在**；本文档术语口径取自 `src/core/types.ts` / `src/core/unit/group.ts` / `src/core/unit/selection.ts` 的文件头注释。」*
- `reports/weak-model/character-naming-20261213.md:170`：同一事实的再次记录。

本单沿用该先例：**不把未读文档当证据**，术语取自仓内实际在用的那一份。仓内实际在用的口径来自
`docs/design/2026-12-12-quota-mission-semantics.md:9`（编组任务 / 任务合同 / 结果信封 / 门禁）与
`docs/UNMERGED-DELIVERY.md:3`（血统 / 读口 / 写范围 / 编组任务）。本单全文用词：

| 用词 | 本单口径 |
|---|---|
| 编组任务 | mission（一条编组任务挂多条任务） |
| 任务合同 | 派单时的持久化交付合同（`allowedPaths` / `verificationCommands` / `forbiddenPaths`） |
| 结果信封 | 任务终态的结构化回执（`workspace.headCommit` / `changes` / `g2` / `postMortem`） |
| 收尾快照 | settle 阶段自动生成的 WIP 提交（`task-workspace-lifecycle-node.ts`） |
| 死因信封 | 非 0 退出时拼出的那条**有界**失败原因（`spawn-failure-evidence.ts`） |
| 通道 | worker 的 agent_kind（claude-code / codex / dsh / kimi / minimax / openclaw） |

---

## 1. 一句话结论

dsh 车道连续四轮失败**全部是环境问题、全部不是模型能力问题**，但**只有一轮被机制修掉**；四轮分属
**三个不同的失效族**（沙箱可写面不足 / 预算被非生产性工作吃掉 / 派单预算按缺省恒定 600s），
把它们当同一件事处理是过去两轮归因走偏的直接原因（59 号事故先猜 `~/.npm`、再猜 `~/.local/state/mise`，
真因是 `~/.minimax`，**真机探针把前两个假说都证伪了**）。本方案给出三条机制改进，
每条都落到**模块级 file:line**，并且都**能在不动产品代码的前提下先验**（§6）。

---

## 2. 事故证据索引（真实 id 台账）

| 事故号 | 任务 id | 编组任务 id | 车道 / 角色 | 一句话 |
|---|---|---|---|---|
| **第 1 轮** | `task_1796643317933_14` | — | dsh | task_222 R4：`git commit` 撞 `index.lock` EROFS，worker 造临时 GIT_DIR + alternates 旁路 |
| **第 2 轮** | `task_1797091826291_7` | `mission_1797095516375_9`（R2 返修单） | 沙箱只读收口 R1 | failureCode=timeout，3600000ms 耗尽、工作区零改动 |
| **第 3 轮** | `task_1797175679268_3` | `mission_1797183165015_49` 链 | dsh / 试锋 | unmerged_delivery R1：实现完成（WIP `ff410f32`，27 文件）后死在收尾自检 |
| **第 4 轮** | `task_1797181743231_30` | `mission_1797180032106_22` | dsh / 试锋 | unmerged_delivery R2：首次全量门禁仍红 2 套 6 例 ⇒ 任务判 failed |
| **66 号** | `task_1797187170991_66` | — | 方案双轨 R1 | 总超时 600s 被终止；WIP `8223e97c`（14 文件 / +2351 行）文档面一字未写 |
| **旁证 · 59 号** | `task_1797185497045_59` | `mission_1797185467959_70` | minimax / 砚青(CC) | spawn 2.3 秒即死：`~/.minimax` 不在白名单 ⇒ `migration.lock` 撞 EROFS |
| **旁证 · 62 号** | `task_1797185741902_62` | `mission_1797185734665_74` | dsh / 试锋 | WIP 剥离 R4（改 `git add -A -f` 为显式清单入册）—— 本单交付体的参照样例 |
| **旁证 · 死因信封** | `task_1797188376878_3` | — | minimax / **试墨** | 启动失败死因信封：完整首行 + stderr 尾部有界摘录（≤2000 码点） |
| **旁证 · 57 号** | `task_1797185396870_57` | — | openclaw / 验潮 | 4.5 分钟零输出事件零改动（换池空转的一例） |

**证据出处（仓内可复核）**：
`reports/weak-model/mission-dsh-sandbox-commit-20261213.md:23`（第 1 轮）、
`reports/weak-model/sandbox-ro-whitelist-20261213.md` §6（第 2 轮）、
`reports/weak-model/2026-12-14-round1.md:16-19`（第 3 轮）、
`reports/weak-model/task_task_1797181743231_30.md` §环境假红取证（第 4 轮）、
`reports/weak-model/task_task_1797185497045_59.md`（59 号，含假说证伪）、
`reports/weak-model/task_task_1797188376878_3.md`（死因信封）、
`reports/weak-model/2026-12-14-round3.md`（池故障根因定案）、
`reports/weak-model/task_1797185741902_62.md`（62 号）、
`git log 3327b89a` 提交正文（66 号 600s 截断的原始表述）。

---

## 3. ① 四轮故障逐轮归因表

### 3.1 归因表

| 轮 | 任务 id | 症状（实测形态） | 根因 | 已修 | **未修** |
|---|---|---|---|---|---|
| **1** | `task_1796643317933_14` | `git commit` 在 `.git/worktrees/worktree280/index.lock` 被 EROFS 拒；worker 改用临时 GIT_DIR + alternates 造提交，留 bundle/HANDOFF 旁路 | dsh worker 沙箱内**共享 git 目录只读**（worktrees/<名字> 与公共 `.git` 都不在可写面） | ✅ 机制已修：`sandbox-whitelist.ts:181` `buildSandboxWhitelist()` 收编 gitdir + 公共 gitdir；落地 `pid-namespace-command.ts:293,296`（`--ro-bind / /` + 逐个 `--bind`） | ⚠️ **合同面未修**：dsh 通道至今 `canCommit=false` / `deliveryMode=snapshot-only`（`src/app/services/cli-transport/manifest.ts:396-407`，note 原文：*「专用 dsh 真机复验完成前也只承诺仅快照交付」*）⇒ **dsh 车道结构性不能 commit**，交付一律走收尾快照 |
| **2** | `task_1797091826291_7` | failureCode=timeout，3600000ms 配额耗尽，**工作区零改动** | **预算被非生产性工作吃掉**：整轮花在 strace 与逐通道真机实测（研究阶段），实现一行没写 | ✅ 已修：R2（`task_1797095522556_21`）砍掉实证探测阶段，改为「依据 = 既有参数契约与既有代码证据（file:line），构造与接线先落、用例与报告后补」（`reports/weak-model/sandbox-ro-whitelist-20261213.md` §6） | — （这一轮是**流程纪律**，无机制欠账） |
| **3** | `task_1797175679268_3` | 实现基本完成（WIP `ff410f32`，27 文件）后**死在收尾自检**，超时被杀 | **收尾自检撞两个 bwrap 写探针套件**：`character-edit`、`sandbox-whitelist` 在只读 HOME 上必假红；worker 反复重试取证把预算烧光 | 🟡 **部分修**：R2（`task_1797181743231_30`）的合同加了「环境假红不重试、不取证」条款 —— **人工条款**（写进 brief） | ❌ **机制未修**：假红清单仍是**每单由人肉发现、逐单写进 brief**；仓内**没有**「本机已知环境假红」的机器可读清单 ⇒ 每换一条通道/换一次 worktree 形态就要重发现一遍 |
| **4** | `task_1797181743231_30` | 首次全量门禁仍红 2 套 6 例；任务判 failed（老合同假红）；交付本体后来随 master 收割（`cdd06733` → `48aa6b78`） | **两个叠加**：(a) 环境假红 —— `tests/asset-pipeline/vite-watch-ignores.test.ts` 4 例，vite 探针 `rmdir node_modules/.vite/deps` 撞 EROFS（工作区 `node_modules` 是软链指向主检出，主检出被 btrfs **ro** 挂载）；(b) **跑法缺陷** —— jest CLI 的 `--testPathIgnorePatterns` **整体替换** `jest.config.js` 的忽略数组，把自带的 `/node_modules/`、`/dist/`、`/tests/texture-management/` 三条覆盖掉 ⇒ Playwright 套件被误收集 | 🟡 **部分修**：(b) 已修（补齐配置三条忽略的跑法 ⇒ 722 套 / 11762 例 0 失败）；(a) 按纪律剔除未取证据 | ❌ (a) **机制未修**：写探针型套件在只读沙箱里**必然**假红（沙箱只读收口之后这是结构性的）；❌ **门禁合同面未修**：剔除法靠 brief 里的人肉清单，`scripts/stratix-dispatch.py` 的 `--verification-command` **没有**「本通道必假红、跳过不取证」的一等表达 |

### 3.2 四轮归并：三族失效（这是本单的核心判断）

| 族 | 轮次 | 特征 | 加预算有没有用 | 对症药 |
|---|---|---|---|---|
| **A 沙箱可写面不足** | 1（+ 旁证 59 号） | 进程**一起来就死**，秒级 exit，根因是某个 HOME 状态目录 / npm / mise 目录在只读根下 | ❌ 没用（根本没跑起来） | 改进点 A |
| **B 预算被非生产性工作吃掉** | 2、3、4 | 进程**跑起来了**，但预算烧在 strace / 真机实测 / 假红重试上 | ❌ **没用**（第 2、3 轮拿到的已经是 3600000） | 改进点 A 的「假红清单机器可读」+ 改进点 B 的 (b) 配套 |
| **C 派单预算按缺省恒定 600s** | 66 号 | 实现面 + 测试面都完成，**文档面一字未写**就被砍在 600s | ✅ **有用** | 改进点 B 的公式 |

**为什么必须分开**：第 2、3 轮已经拿到了 3600000（1 小时）仍然死（`task_1797091826291_7` 零改动耗尽 3600000；
`task_1797175679268_3` 跑满 60 分钟被杀）。**对 B 族加大预算是纯浪费**（占槽不产出），
只有 C 族才该用公式放宽。这就是过去把「600s 截断」当成万能药的风险。

### 3.3 一条必须写进方案的事实修正：父会话当时的归因是**假说**，已被真机探针证伪

`reports/weak-model/2026-12-14-round3.md:13` 写的是：*「`runtime.ts:298` 只读根沙箱挡死 `~/.npm` 与 `~/.local/state/mise` → npx MCODE0」*；
59 号单派单时 SPEC 的方案 a 也写的是「给 `~/.npm` 与 `~/.local/state/mise` 开洞」。

**真机探针把这两条都证伪了**（`reports/weak-model/task_task_1797185497045_59.md` §2.3，逐条实测）：

| 候选 | 实测结论 |
|---|---|
| `~/.npm` 不可写 | ❌ **不成立** —— 它早就在白名单里（`sandbox-whitelist.ts:152` `toolCacheDirs()`）；as-is 探针一路跑到 mcode 内部才死，说明 npx 已成功 |
| `~/.local/state/mise` 不可写 ⇒ 选不出可执行文件（MCODE0 形态） | ❌ **不成立且非致命** —— 只产一行 `mise WARN`，mise 照常跑完 node@26.14.0 → npx → mcode；把 `~/.minimax` 放开后**同一行 WARN 仍在**而整链 exit 0 + 模型回话 |
| `~/.minimax` 不在白名单 ⇒ mcode 首次写 EROFS | ✅ **成立** —— 放开后 exit 0 |

⇒ **教训（直接进 §5 改进点 A）**：通道环境故障的归因必须由**真机探针**定案，不能由父会话推断。
59 号报告 §2.4 记下了机理：bwrap 的 `--bind` **只能把本来就可写/单独挂载的路径变可写**，
对只读子卷里的普通目录 bind 出来仍是 ro ⇒ 代码侧补白名单**不够**，宿主侧还得预置成 rw 挂载。
本单已在本机复核这一条（§5.1）。

---

## 4. 66 号超时事故（单列）

| 项 | 事实 |
|---|---|
| 任务 id | `task_1797187170991_66`（方案双轨 R1） |
| 死因 | 总超时 600s 被终止 |
| 原始表述 | `git log 3327b89a` 正文：*「上一轮 task_1797187170991_66 在总超时 600s 被终止（给小了时长，非代码/环境问题）。WIP 8223e97c 已 cherry-pick 为 75c65029：实现面（core 双轨模块 + manager 接线 + MCP 两件工具 + 落盘件）与测试面（core 9 例 + MCP 10 例，两份各自独立成篇）实测完整；**文档面一字未写**。」* |
| 体量证据 | WIP `75c65029` / `8223e97c` = **14 文件 / +2351 −53 行**：`src/core/mission/dualtrack.ts`(412) + `manager.ts`(264) + `mcp/tools/mission.ts`(585) + `mcp/dualtrack-store.ts`(211) + 两份测试(350+383) + `docs/MCP-SPEC.md`(88) 等 |
| 归因 | **C 族**：派单给的 `timeout_ms` 吃缺省 600000，而交付体量（三面：实现 + 测试 + 文档）需要更长 |
| 已修 | 🟡 **部分**：R2 = `task_1797188373044_1`（`3327b89a`）cherry-pick WIP 补齐文档缺口 + 修三处会让全量门禁红的破口（三处件数钉子 58→60、`dualtrack_rejected` 段序）⇒ 三验全绿（typecheck 0 / eslint 0 / 11858 例 0 失败） |
| **未修** | ❌ **机制未修**：派单仍缺省 `DEFAULT_TASK_TIMEOUT_MS = 600_000`（`src/core/types.ts:161`），**没有按交付体量给预算的公式**；`scripts/stratix-dispatch.py:669` 已有 `--timeout-ms` 透传口，但**缺省不发送** ⇒ 吃 600000 |

**旁证（同一族的另一条形态）**：`reports/weak-model/2026-12-14-round2.md:14` 记 `task_1797178257999_14`
跑满 60 分钟墙超时被杀（WIP `b1a3f4ca` 后死亡，缺测试/盘点/报告）⇒ 同样是 C 族，但该次给的是 3600000
⇒ **说明缺省 600000 与给 3600000 都不能治 C 族以外的族**，公式必须与「体量」绑定，而不是与「时长」绑定。

---

## 5. ② 机制改进点（3 条，每条带模块级落点与风险）

### 5.1 改进点 A —— 环境预备：通道状态目录 / npm / mise 状态目录在沙箱内的处置

#### 现状（代码侧，已复核到行）

| 落点 | 事实 |
|---|---|
| `src/app/services/cli-transport/sandbox-whitelist.ts:47` | `SANDBOX_RO_CHANNELS` = claude-code / codex / **dsh** / kimi / minimax / openclaw —— dsh 在只读收口口径内 |
| `src/app/services/cli-transport/sandbox-whitelist.ts:127` | `SANDBOX_CHANNEL_STATE_DIRS`：六通道各自的 HOME 状态根（`.claude`/`.codex`/`.dsh`/`.kimi-code`/`.minimax`/`.openclaw`）—— 声明式一张表（59 号新增） |
| `src/app/services/cli-transport/sandbox-whitelist.ts:152` | `toolCacheDirs()`：`~/.npm` + `~/.local/share/mise` + claude 配置根 + 六通道状态根 |
| `src/app/services/cli-transport/sandbox-whitelist.ts:166` | `existsForBind()`：**路径不存在 ⇒ 不给洞**（fail closed；bwrap 碰到不存在的 bind 源会整体起不来） |
| `src/app/services/cli-transport/sandbox-whitelist.ts:181` | `buildSandboxWhitelist()` —— 白名单唯一实现，六通道共用 |
| `src/app/services/cli-transport/runtime.ts:203` | `resolveSandboxPolicy()` —— 工作区认不到（fail closed）⇒ 不给写权限 |
| `src/app/services/cli-transport/runtime.ts:301` | 沙箱开关 `STRATIX_SANDBOX_RO`（缺省开） |
| `src/app/services/cli-transport/pid-namespace-command.ts:293,296` | 落地：`--ro-bind / /` + 白名单逐个 `--bind <dir> <dir>` |

#### 现状（宿主侧，**本机实测**）

`mount` 输出：整个 `/home` 是 btrfs **只读**子卷（`/dev/mapper/root[/@home] ro`）；被单独挂成 rw 子卷的
**恰好是**白名单那几条 —— 工作区、`node_modules` 实体路径、worktree gitdir、公共 `.git`、execution data/logs、
`~/.npm`、`~/.local/share/mise`、`~/.claude`、`~/.codex`、`~/.dsh`、`~/.kimi-code`、`~/.minimax`、`~/.openclaw`。

⇒ **宿主 rw 挂载集合 == 代码白名单集合，逐条同源**（正是 59 号报告 §2.4 的结论，本机可复核）。
仍 RO：**`~/.local/state/mise`**（每次 spawn 产一行 `mise WARN tracking config: failed to ln -sf … Read-only file system`）。

#### 三个处置点

1. **npm / mise 在沙箱内的处置**
   - `~/.npm`（npx 缓存）与 `~/.local/share/mise`（mise 装的 node 运行时）**已在 rw 集合内**。
     dsh 走 npx（`src/app/services/cli-transport/adapters/dsh.ts:98` `DSH_RUNNER_BINARY = 'npx'`；
     `:387` 的 `local` 运行器分支只是去掉 `-y <包名>`）⇒ **dsh 车道 spawn 期的 npm 侧写需求已满足**。
   - **`~/.local/state/mise` 仍 RO**：后果**不是致命**（59 号报告 §2.3：放开后同一行 WARN 仍在而整链 exit 0），
     但它**占住死因信封的首行** ⇒ 与改进点 C 的「首行 = 上下文」口径直接冲突。
     **处置二选一**：① 把它也收编进 rw 集合（与 `~/.npm` 同质，多一个可写面）；② 保留 RO，但让首行选行逻辑跳过 `mise WARN` 行（见改进点 C）。**建议 ②**（少一个可写面），① 作为兜底。
2. **通道状态目录：代码白名单与宿主 rw 挂载必须是同一份源**
   - 今天**是两份清单**：一份是 TypeScript 常量（`sandbox-whitelist.ts:127`），一份是宿主 btrfs 挂载（仓外）。
   - **漂移已经兑现过一次**：59 号事故就是「代码补了 `~/.minimax`、宿主侧要另行预置」的那次漂移（59 号报告 §六.1 明确交接：*「我在 worker 沙箱里看不到宿主 mount namespace，也碰不到预置器… 这一条只能由父会话/宿主侧复验」*）。
   - **落点**：
     - `src/app/services/cli-transport/sandbox-whitelist.ts:127` 附近 —— 把 `SANDBOX_CHANNEL_STATE_DIRS` 升格为**唯一的通道状态目录来源**（已经是了，差的是「让宿主预置器读同一份」）；
     - **新增**宿主侧预置脚本落点：`scripts/` 下（仓内现无预置脚本；`scripts/runtime-paths.mjs` 只算运行时目录、不做挂载）⇒ 建议 `scripts/sandbox-prepare.sh`（只读清单 + 建目录 + 挂 rw，幂等）；
     - **新增**一份只读对账命令（§6 的 V1）：输出「代码白名单 vs 宿主 rw 挂载」的差集。
3. **新宿主的目录预创建**
   - `existsForBind`（`:166`）fail closed ⇒ 通道状态目录在**新宿主上不存在时不给洞** ⇒ mcode 的第一次写
     （`~/.minimax/v2/migration/migration.lock`）变成「在只读 HOME 下建目录」⇒ 仍然 EROFS
     （59 号报告 §六.2：*「全新宿主… 预置侧要么先建目录再开洞，要么 mcode 先在沙箱外跑一次登录」*）。
   - **落点**：预置步骤必须 **先 mkdir 再挂 rw**，且 mkdir 清单**从代码清单派生**（不许另抄一份）。

#### 风险

| 风险 | 缓解 |
|---|---|
| 放宽可写面 = 放宽沙箱安全语义 | 逐条对账，**不许**「整 HOME 开洞」；现有守卫测试 `src/app/__tests__/minimax-sandbox-writable.test.ts`（59 号新增 6 例）已钉住反例：HOME 本身、`.ssh` 不在可写面内 |
| `~/.minimax` 内含**认证**（`~/.minimax/auth/prod/cn/`）⇒ 开洞即开洞 | **不许**用「把数据根搬进工作区」绕（59 号报告 §四 方案 b 实测会丢登录态 → exit 3，比 EROFS 更糟） |
| 宿主预置清单与代码白名单不共用一份源 ⇒ **第二次**漂移 | 预置脚本从代码清单生成；§6 的 V1 对账命令必须进标准门禁 |
| mise 将来改版写别的路径 ⇒ 仍会漏 | 守卫测试按「通道首次写路径」钉（59 号守卫 ④：`~/.minimax/v2/migration/migration.lock` 落在可写面内） |

---

### 5.2 改进点 B —— 派单超时预算按交付体量给公式

#### 现状（已复核到行）

| 落点 | 事实 |
|---|---|
| `src/core/types.ts:161` | `DEFAULT_TASK_TIMEOUT_MS = 600_000` —— **每轮 CLI 执行**的缺省墙钟 |
| `src/app/services/task-service.ts:2736` | `defaultTimeoutMs = deps.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS` |
| `src/app/services/task-service.ts:2742-2753` | `executionOptionsFor(task)` —— `:2749` `timeoutMs: task.timeoutMs ?? defaultTimeoutMs` |
| `src/app/services/cli-transport/runtime.ts:432` | `setTimeout(() => terminate('timeout'), effective.timeoutMs)` —— **墙钟到点 ⇒ terminate** |
| `src/stratix-gateway/mcp/tools/task.ts:1656` | 派单合同入口：`timeoutMs: requestedTimeout` |
| `docs/MCP-SPEC.md:396` | `timeout_ms`：`minimum 1000`、`maximum 3600000`、`default 600000` |
| `scripts/stratix-dispatch.py:669` | `--timeout-ms`（*「可选：透传任务每轮 CLI 超时 timeout_ms」*）—— **缺省不发** ⇒ 吃 600000 |

**必须区分的三个钟**（过去被混称为「超时」）：

| 钟 | 含义 | 缺省 | 消费点 |
|---|---|---|---|
| `timeout_ms` | **每轮 CLI 执行墙钟** | 600000 | `runtime.ts:432` |
| `idle_timeout_ms` | **连续无输出**判死阈值 | 不启用（传 0 ⇒ 180000） | `docs/MCP-SPEC.md:397` |
| `unmatchedTimeoutMs` | **排队**无人可领的等待阈值 | 600000 | `src/core/dispatch-policy/defaults.ts:63` ⇒ `src/core/dispatch/pump.ts:1127` |

⇒ 66 号死的是**第一个**；第二个是第 3 轮（`task_1797175679268_3` 跑满 60 分钟）的形态；第三个与本单无关。

#### 公式（只治 C 族）

```
timeout_ms = clamp( B_min + B_cmd × V + B_file × F , B_min , B_max )

  B_min  =   600_000    （现有缺省，不动下限）
  B_max  = 3_600_000    （MCP 合同上限，docs/MCP-SPEC.md:396）
  V      = verificationCommands 条数   （任务合同里的门禁条数）
  F      = allowedPaths 条数           （写范围条目数 = 受影响文件数的上界代理）
  B_cmd  =   240_000    （每条门禁的预算；实测全量 jest 单跑 131.7–199.9s ⇒ 取 240s 保守覆盖）
  B_file =    20_000    （每个受影响文件）
```

**验算（代入真实事故体量）**：

| 事故 | V | F | 公式值 | 实际给值 | 判定 |
|---|---|---|---|---|---|
| `task_1797187170991_66`（方案双轨 R1，14 文件 / +2351 行） | 3 | 14 | 600k + 720k + 280k = **1_600_000**（≈26.7 min） | 600_000 | ✅ 公式覆盖（给了 2.7 倍） |
| `task_1797185741902_62`（WIP 剥离 R4，2 源文件 + 1 报告） | 3 | 3 | 600k + 720k + 60k = **1_380_000**（≈23 min） | 600_000 | ✅ 公式覆盖（偏紧但够） |
| `task_1797175679268_3`（unmerged R1，27 文件） | 3 | 27 | 600k + 720k + 540k = **1_860_000**（≈31 min） | 3_600_000 | ⚠️ **公式值 < 实际给值** ⇒ 本单是 **B 族**（预算被假红重试吃掉），**公式不适用** |

⇒ 公式的**判别力**在于：它能把 66 号从「被砍」推到「够用」，同时**不会**把第 3 轮那种「加钱也白加」的
单子塞进更长的占槽时间 —— 那一类要靠 B 族配套治。

#### 落点

| # | 落点 | 动作 |
|---|---|---|
| 1 | **新增** `src/core/dispatch/timeout-budget.ts`（建议路径） | core 侧**纯函数**（无 IO，符合 `src/core/types.ts` 文件头「core 契约文件零 IO」的纪律）—— V/F 都在任务合同里，纯算 |
| 2 | `src/stratix-gateway/mcp/tools/task.ts:1656` | `timeoutMs: requestedTimeout` ⇒ 改成「调用方没给 ⇒ 按公式算」；回执（`:203` 的 `timeout_ms`）回显**公式算出的值与代入的 V/F** |
| 3 | `scripts/stratix-dispatch.py:669` | `--timeout-ms` 保持「透传」语义；**权威留在 MCP 侧**（脚本缺省不发 ⇒ 由服务端算），避免两处各算一份漂移 |
| 4 | `docs/MCP-SPEC.md:396` | description 补「缺省按交付体量计算（公式与代入值在回执里回显）」；§5.5 演进行补一行 |
| 5 | **B 族配套**（假红清单机器可读） | 新增一份假红登记（落点建议 `docs/` 下）+ 一条校验命令；`scripts/stratix-dispatch.py` 的 `--verification-command` 需一等表达「该套件在本通道必假红 ⇒ 跳过、不取证」 |

#### 风险

| 风险 | 缓解 |
|---|---|
| 派单方**故意少列** `allowedPaths` 换小预算、或**多列**换大预算 | 硬上限 3.6M；回执回显代入的 V/F（可对账） |
| **门禁条数不是体量的好代理**：一条全量 jest（131–200s）比一条 typecheck 重一个量级 | 公式必须**按门禁种类加权**（至少区分「全量 jest」与「typecheck/eslint」两档），否则系统性低估 |
| 预算变大 ⇒ **失败反馈周期变长**（66 号那类「差一口气」多占 ~26 min 才被砍） | 必须与「在制名额」联立（`src/core/dispatch-policy` 的 `missionWip` 段，缺省上限 2） |
| 公式把**结构性问题**（B 族）误判成「预算不够」而一律放宽 | 公式只改**派单入口的缺省值**，不改 `idle_timeout_ms`、不改失败归类；B 族仍由假红清单治 |

---

### 5.3 改进点 C —— 失败快照与死因信封的消费路径

#### 现状（已复核到行）

| 环节 | 落点 | 事实 |
|---|---|---|
| 死因信封构造 | `src/app/services/cli-transport/spawn-failure-evidence.ts:111` | `buildSpawnFailureReason()`；常量：`:47` 证据窗 2000 / `:59` 补窗阈值 200 / `:71` 正文上限 1680 / `:75` 首行 400 / `:84` 留证前缀（**从 core 导入**，不另写字面量） |
| 接线 | `src/app/services/cli-transport/runtime.ts:813` | 非 0 退出分支的 message 改走信封；`:763-764` 另留一份 **stderr 全文**（`stderrText`）；`:797` → `parseExitCode`（`:1205`）仍拿旧尾巴，**口径逐字不变** |
| 会话层分档 | `src/core/session/machine.ts:335-336` | reason 含留证行 ⇒ `MAX_SESSION_FAILED_REASON_LEN`（`src/core/session/types.ts:87` = **2000**）；否则 ⇒ `MAX_SESSION_TASK_SUMMARY_LEN`（`src/core/session/types.ts:62` = **200**） |
| 二次裁剪① | `src/app/services/wake-adapter.ts:236` | `stderrTail()`：**每行只留前 200 字符**、只留末 8 行 ⇒ 长行吃满预算，把**后续行**（真因常在第二行）的诊断价值挤掉 |
| 二次裁剪② | `src/app/services/wake-adapter.ts:229` | `clipDetail()`：保留**末尾** 200（与上一条口径相反 —— 同一个文件里两种裁剪方向） |
| 二次裁剪③ | `src/app/services/dispatch-pump-service.ts:828-833` | `task.wake_failed` 事件（`:828`）的 detail > 200 ⇒ `…` + 末尾 200（`:833`） |
| 脱敏 | `src/app/services/cli-transport/transport.ts:124,222` | `EVIDENCE_SECRET_TEXT_PATTERN`（`sk-*` / `Bearer *`）+ `:74` 的 key 后缀名单 ⇒ `[redacted]` |
| 失败快照 | `src/app/services/task-workspace-lifecycle-node.ts:1101-1237` | 收尾快照：`indexLockRetries` 有界重试（`1101/1186/1189`）、stage 改显式清单入册（`:1127` 注释点名 `ls-files --others --exclude-standard`）、结算与登记都带 `wipSnapshot`（`:1220/1237`）—— 62 号的修复 |
| 审计件落点 | `src/app/services/delivery-gate-service.ts:427` | 先例：`<dataDir>/task-artifacts/<taskId>/gates/r<n>-<n>.log`；同族：`src/app/services/persistence/task-steer-audit-node.ts:16`（`steer.jsonl`） |

#### 问题：**证据做对了，但没有「消费者」**

死因信封已被真机复验有效（`reports/weak-model/task_task_1797188376878_3.md` §五：同一失败，旧口径 reason
437 码点 ⇒ 经 core 归一后**被截成 200 码点、且根因整段消失**；新口径 484 码点 ⇒ **逐字完整落库**）。
但**谁读它没有定**：父会话战报读的是人话摘要（`reports/weak-model/2026-12-14-round1/2/3.md`），
worker 报告读的是自己写的，门禁审计读的是 `delivery.json`。

⇒ **59 号事故的完整成因链就是这样形成的**：信封做对了，但没人消费 ⇒ 真因仍靠猜 ⇒ 猜错两轮
（先猜 `~/.npm`、再猜 `~/.local/state/mise`，真因是 `~/.minimax`）。
**只修「截断」不修「消费」，下一个通道还会这样。**

#### 三条消费路径

| # | 路径 | 落点 | 说明 |
|---|---|---|---|
| **1** | **诊断消费（给父会话 / 值班人）** | 新增**只读**读口（与 `stratix_unmerged_deliveries` 同形态：`src/stratix-gateway/mcp/tools/governance.ts` 那一族）+ 契约条目进 `docs/MCP-SPEC.md`（§2.x 新工具 + §4.2 登记新域/新动词 + 附录 A 错误码 + §5.5 演进行） | 按 `exit_code` / 通道 / 时间窗过滤；**必须分页上限 + 扫描窗口封顶**（同族口径：`UNMERGED_DELIVERIES_MAX_LIMIT` 200） |
| **2** | **归档消费（完整 stderr）** | `src/app/services/cli-transport/runtime.ts:763-764`（stderr 全文已在手上）→ 落盘 `<dataDir>/task-artifacts/<taskId>/stderr.log`；taskId 从 `executionEnvironment.dataDir` 反推（与 `src/app/services/cli-transport/sandbox-whitelist.ts:92-98` 反推任务根同一手法） | 59 号报告 §九 第 1 条已给同一建议。**必须先脱敏**（复用 `transport.ts:222` 的 `EVIDENCE_SECRET_TEXT_PATTERN` + `:74` 的 key 后缀名单）+ 体积上限 + 保留期 |
| **3** | **预算消费（把死因接回派单决策）** | `src/app/services/cli-transport/runtime.ts:1205` `parseExitCode` / 各 adapter 的 `parseExitCode` | 让「通道环境故障」（exit=4 + 首行 EROFS/mise WARN）有一个**独立的失败码**，而不是笼统的 `nonzero_exit` ⇒ dispatch 泵据此**不重派同通道**（换池），避免 57 号那类「4.5 分钟零输出 → 换池 → 再来」的空转 |

#### 风险

| 风险 | 缓解 |
|---|---|
| 归档完整 stderr = **凭据泄露面** | 复用 `transport.ts:222` 脱敏 + 体积上限 + 保留期 + 权限与 `gates/` 同口径；归档件按任务私有目录 |
| 新增失败码会碰既有分类 | `src/stratix-gateway/service/cc-channel.ts:170-180` 的 `classifyCcChannelFailure` 靠「去掉提示行后还剩不剩东西」判断 ⇒ 新码须确保**不**被它误判成任务级失败（59 号报告 §四的同类教训：补窗加的头部会改变归类） |
| 新增只读 MCP 工具 = 工具面 + 契约面变更 | 同步 `docs/MCP-SPEC.md`（含 §2.0 矩阵件数）与 `docs/COMMAND-PARITY.md`；**会碰件数钉子**（66 号 R2 就修过三处 58→60 的钉子） |
| 只读读口随时间无界增长（性能硬约束） | 分页上限 + 扫描窗口封顶 + 归档保留期；不新增定时器/监听器 |

---

## 6. ③ 零代码改动的验证口径

本节是**「不改任何产品代码也能先验」**的清单。每条都给命令/读口与判据。

| # | 验证项 | 口径（只读） | 判据 |
|---|---|---|---|
| **V1** | **白名单 ↔ 宿主 rw 挂载对账** | 一条命令同时列：① 代码白名单（可跑现成守卫 `src/app/__tests__/sandbox-whitelist.test.ts` 取 `buildSandboxWhitelist()` 的输出）② `mount` 的 rw 子卷集合；取差集 | 差集 = 0（`~/.local/state/mise` 为**有意**留 RO，见改进点 A 第 1 条） |
| **V2** | **六通道状态目录存在性 + 可写性** | 对 `SANDBOX_CHANNEL_STATE_DIRS`（`sandbox-whitelist.ts:127`）六项逐个 `stat` 判存在 + RW | 六项**全部**存在且 RW（本机实测：全 RW） |
| **V3** | **dsh 通道 spawn 只读探针** | 用**生产同一条** spawn 链（`createTransportFor('dsh')` + `createNodeProcessFactory({pidNamespace:true})`）跑一条 `--version` 级只读命令 | exit 0，且**首行不是 mise WARN**（首行干净 = 环境预备到位；WARN 还在 = `~/.local/state/mise` 仍 RO） |
| **V4** | **死因信封端到端** | 用不存在的模型名逼出真实非 0 退出（同 59 号 / 死因信封单已用过的手法），断言三件事 | (a) reason 含**完整首行**；(b) 含 `上游原文：` 留证行 ⇒ 走 2000 档；(c) 经 core 的 `normalizeSessionEventDraft` 后**逐字不变**（不被 200 档拦腰截断） |
| **V5** | **超时预算公式验算** | 纯算术：把 §5.2 验算表的三行用公式算一遍，与实际给值对照 | 66 号行：公式值 **>** 实际给值（公式能覆盖）；62 号行：同上；unmerged R1 行：公式值 **<** 实际给值（该单属 B 族，公式不适用） |
| **V6** | **假红是通道侧而非代码侧** | 把三条已知假红（`character-edit` / `sandbox-whitelist` / `vite-watch-ignores`）+ `texture-management` 的误收集，在**集成树**（非工作区）跑一次全量 jest | 集成树里**全绿** ⇒ 假红来自通道环境（只读挂载上的写探针），不是代码缺陷。父会话侧已有证据：`reports/weak-model/2026-12-14-round1.md:17`（「这两个测试在 /tmp/master-ops 全量 jest 里全绿」）、`reports/weak-model/2026-12-14-round3.md:5`（44 号合并树 11799 例 0 失败） |
| **V7** | **无改动自证** | `git status --short` **只列本报告**（`?? reports/designs/`）、`git diff --stat HEAD -- src packages scripts docs tests` 恒空、`git diff --check` exit 0 | 三条同时成立 ⇒ 本单零代码改动 |

### 6.1 本单已实跑的两项（V1 / V2）

```text
== V2: 六通道 HOME 状态目录（SANDBOX_CHANNEL_STATE_DIRS，sandbox-whitelist.ts:127）==
  RW   /home/hotjp/.claude
  RW   /home/hotjp/.codex
  RW   /home/hotjp/.dsh
  RW   /home/hotjp/.kimi-code
  RW   /home/hotjp/.minimax
  RW   /home/hotjp/.openclaw
⇒ 六项全部存在且可写。判据：六项全部 RW ✅

== V1: 宿主 rw 子卷 vs 代码白名单逐条对账 ==
  宿主 rw 子卷（14 条）:
    /home/hotjp/.claude                                  ← ⑤ 通道状态根
    /home/hotjp/.codex                                  ← ⑤ 通道状态根
    /home/hotjp/.dsh                                    ← ⑤ 通道状态根
    /home/hotjp/.kimi-code                              ← ⑤ 通道状态根
    /home/hotjp/.local/share/mise                       ← ⑤ 包/工具缓存
    /home/hotjp/.minimax                                ← ⑤ 通道状态根
    /home/hotjp/.npm                                    ← ⑤ 包/工具缓存（npx 缓存）
    /home/hotjp/.openclaw                               ← ⑤ 通道状态根
    .../task-workspaces/<taskId>/worktree               ← ① 工作区整目录
    .../task-workspaces/<taskId>/execution/data          ← ③ 执行数据目录
    .../task-workspaces/<taskId>/execution/logs          ← ③ 执行日志目录
    /home/hotjp/Work/stratix-autopilot/node_modules       ← ① node_modules 实体路径
    /home/hotjp/Work/stratix/.git                        ← ② 公共 .git
    /home/hotjp/Work/stratix/.git/worktrees/worktree69   ← ② worktree gitdir
⇒ 14 ↔ 14，**逐条一一对应，差集 = 0** ✅
   （唯一「白名单点名但宿主仍 RO」的是 ~/.local/state/mise —— 有意留 RO，见改进点 A 第 1 条）
```

**这组对账同时是 59 号事故「代码侧与宿主侧两份清单」的现状快照**：本机此刻是**对齐**的
（59 号修复已把 `~/.minimax` 同时补进代码白名单与宿主 rw 挂载），
但**对齐靠人工两次动作各做一遍**，不是靠机制 —— 改进点 A 第 2 条要消除的就是这个「靠人工」。

**V1–V5 的执行前提与边界（诚实交代）**：

- V1/V2 只在本机成立。换机结论可能不同（`~/.local/state/mise` 是否存在取决于 `XDG_STATE_HOME`；`scripts/runtime-paths.mjs:18-21` 给出该目录（stateHome）的缺省推导）。
- **V3/V4 需要真机**：需联网 + 通道凭据 + npx 拉包（59 号报告 §八 §三 已记录同样限制：*「真机探针要联网 + mcode 凭据 + npx 拉包 ⇒ 未固化成测试」*）。本单为只读分析，**未跑**这两项；建议按 §5 的落点实现后由执行单跑。
- V5 是纯算术，**本单已算完**（见 §5.2 验算表），无需执行任何命令即可复核。
- V6/V7 本单**可立即执行**（见 §7）。

---

## 7. 本单自查与未覆盖

### 7.1 写范围自查

| 项 | 状态 |
|---|---|
| 改动文件 | **1 个**：`reports/designs/dsh-lane-hardening-MM轨.md`（本报告） |
| 产品代码 / 测试 | **零改动** ✅ |
| `packages/` `scripts/` `docs/` `src/` `tests/` | 零触碰 ✅ |
| push / PR / merge / cherry-pick / rebase | 未执行 ✅ |
| 主检出 / 其它 task worktree | 未写 ✅ |
| 运行实例 / MCP 调用 | 未碰 ✅ |

### 7.2 零改动自证（本单实跑）

```text
$ git status --short
?? reports/designs/

$ git diff --stat HEAD -- src packages scripts docs tests
（空 —— 零代码改动）

$ git diff --check
（空，exit 0）
```

（改动只落在 `reports/designs/` 这一个新目录里，仓内其余文件一字未动。）

### 7.3 未覆盖 / 留给下一棒

1. **未跑真机探针 V3 / V4**（需联网 + 凭据 + npx 拉包）；V5 为纯算术已复核，V1/V2/V6/V7 本单可跑。
2. **未审计 R3 轮的真实报告**：WIP 剥离链的 R3（`mission_1797185386114_66`）在仓内**只查到 round3 战报的一句**
   （*「R3（mission_1797185386114_66）failed 后已取消、名额归还；R4（mission_1797185734665_74）换 dsh 试锋
   （task_1797185741902_62）在跑」*）—— 本单**未**找到它的独立报告文件 ⇒ 66 号之前那条「600s 截断」的归属
   保持**未证**：本单只断言 66 号本身（`task_1797187170991_66`）的 600s 截断事实，不替 R3 下结论。
3. **未验证 §5 三条改进的任何一条**（本单是方案，不是实现）；每条的风险项需在实现单里逐条对账。
4. **公式的系数（B_cmd=240000 / B_file=20000）是按实测反推的初值**，样本量只有 3 个真实事故 ⇒ 实现单应先以**影子模式**跑若干单（只记录公式值、不改生效值），积累 ≥10 个样本再固化。
5. **`docs/UBIQUITOUS-LANGUAGE.md` 不存在**这件事本身未立单 —— 若 owner 认为术语表应进本仓，那是**另一张单**（本单只如实记录缺口并沿用既有先例）。

---

## 8. 一页纸小结（给决策者）

1. **四轮环境故障分属三族，加预算只对第三族有效**；第 2、3 轮已经拿到 3600000 仍然死 ⇒ 「给更多时间」对它们是纯浪费。
2. **父会话当时的归因是假说**：「`~/.npm` 与 `~/.local/state/mise` 挡死」已被真机探针证伪，真因是 `~/.minimax`。通道环境故障必须由探针定案。
3. **代码白名单与宿主 rw 挂载必须是同一份源**：今天两份清单已漂移过一次（59 号），机制上还会再漂。
4. **超时预算该按体量给，不该按时长给**：`600k + 240k×门禁条数 + 20k×写范围条数`，硬钳 [600k, 3.6M]。
5. **死因信封做对了但没人消费** ⇒ 59 号那样「猜错两轮」还会再来。要补的是**读口 + 归档 + 失败码**，不是再修一次截断。
