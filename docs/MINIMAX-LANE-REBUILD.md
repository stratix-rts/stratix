# minimax 车道 node 双腿漂移自持：rebuild 指引与验证步骤（派单方入口）

- 任务：task_1797821517227_1（重建 mission_1797792312046_11）
- 适用症状：minimax（试墨 · mcode 通道）派单第 2 步被 **native-preflight blocked** 拦下，
  reason 里同时出现**两个** node 版本/ABI（如 spawn env PATH 腿 v26.14.0 / NODE_MODULE_VERSION 147
  vs 真实 exec 腿 v24.22.1 / 137），文案含「双方各是什么」「差在哪」「怎么对齐」三段。
- 术语口径：`docs/UBIQUITOUS-LANGUAGE.md`（车道 / worker / native-preflight / 双腿）。

## 0. 这份指引解决什么

mcode 的启动命令是 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`。
这条命令里活着**两颗 node**：

| 腿 | 解析口径 | 正常形态 |
|---|---|---|
| **spawn env PATH 腿** | 探针按 spawn env 的 PATH 解析「CLI 进程会看到的 node」 | mise 钉版 node@26.14.0（ABI 147） |
| **exec 腿**（观测腿） | 探针真跑一次同款 mise 观测腿，从它回报的**内层 PATH** 解析 | 同一颗 26.14.0/147（双腿一致） |

两腿漂移 ⇒ 同一份 better-sqlite3 原生产物只可能满足一个 ABI ⇒ 车道不可用。
**修复目标永远是「腿同源」，不是把 preflight 拦截调松。**

### 0.1 两腿的解析位在哪（file:line · @since task_1797879777872_8 · m65）

派单方要复核「两腿是不是同一来源解析的」，看这张表就够（**每一行都是生产代码的落点**）：

> **术语别名**：本节的「**worker spec env 腿**」= §0 表里的「**spawn env PATH 腿**」
> （同一条腿：环境对外声明的那颗 node）——§0 用的是探针口径的名字，本节用派单口径的名字。

| 腿 | 解析位（file:line） | 读的是什么 |
|---|---|---|
| **worker spec env 腿**（环境对外声明的那颗） | ① `src/app/services/cli-transport/adapters/minimax.ts:617-632`（`prepare`：把 PATH 首位钉到钉版腿的 node bin 目录 + 注入 `MISE_ACTIVATE_AGGRESSIVE=1`）<br>② `src/app/services/cli-transport/adapters/minimax.ts:236-250`（`resolveMinimaxNodeBinDir`：`<mise 数据目录>/installs/node/<版本>/bin`）<br>③ `src/app/services/cli-transport/native-preflight.ts:758`（`resolveExecutableInPath('node', input.env)`） | ① 从**命令行里钉的那个 node 版本**算出 bin 目录；③ 按 `#!/usr/bin/env node` 的扫描口径扫 spawn env 的 PATH |
| **exec 腿**（CLI 进程真正会用的那颗） | ① `src/app/services/cli-transport/native-preflight.ts:851-887`（`observeEffectivePath`：真跑一次同款 mise 观测腿，取它回报的**内层 PATH**）<br>② `src/app/services/cli-transport/native-preflight.ts:719`（`resolveExecutableInPath('node', { PATH: observation.effectivePath })`）<br>③ `src/app/services/cli-transport/native-preflight.ts:1333-1355`（`defaultNodeRunner`：`spawnSync` 必带这次 spawn 的最终 env） | ① 内层 PATH = mise 改写后的那份（**观测**来的，不是推的）；② 同一套扫描口径 |

**同源的两个保证**（缺任一条，两腿就可能分叉）：

1. **同一个解析函数**：两条腿都用 `resolveExecutableInPath`（`native-preflight.ts:446`）——
   同一套「`#!/usr/bin/env node` 逐目录扫 PATH」口径，不许一处一套算法；
2. **同一份配置读数**：env 侧算 bin 目录用的 `nodeVersion`（`minimax.ts:618`）与
   命令行里钉的 `node@<版本>`（`minimax.ts:159-168`）**是同一个变量** ⇒ 版本不可能各读各的；
   配套开关 `MISE_ACTIVATE_AGGRESSIVE=1`（`minimax.ts:631`）保证 mise 改写内层 PATH 时
   把自己的工具目录排到最前 ⇒ 内层 PATH 的第一个 node 就是钉版腿。

**判定与诊断的落点**（漂移时人话从哪来）：

- 漂移判据：`native-preflight.ts:197-202`（`hasNodeLegDrift`：版本不同 ⇒ 漂移；版本同但 ABI 不同 ⇒ 也算漂移）；
- 诊断文案：`native-preflight.ts:960-975`（`buildNodeMismatchReason`）——「双方各是什么 / 差在哪 / 怎么对齐」三段齐全；
- 放行 / 拦截的出口：`src/app/services/cli-transport/spawn-env.ts:295-322`（三态：ok / blocked / unknown）+ `src/app/services/cli-transport/runtime.ts:1183-1192`（blocked ⇒ 拉起前快速失败，不 spawn 子进程）。

**契约测试（钉这条不变量）**：`src/stratix-gateway/service/__tests__/minimax-lane-node-legs.test.ts`
（① 同源 ⇒ 同值 ⇒ 放行；② 漂移 ⇒ 诊断字段齐全 ⇒ 拦；③ 两腿同一解析函数 + 同一配置读数）。

## 1. 入口命令（漂移确诊后按序执行）

```bash
# ② 确认钉版 node 在位（adapter 钉死的版本是 26.14.0，不是最新版）
mise where node@26.14.0
#   输出 …/installs/node/26.14.0 ⇒ 在位；
#   落空 ⇒ mise install node@26.14.0

# ③ 按统一后的 ABI 重编 npx 缓存里的 better-sqlite3
#    （产物 ABI = 双腿统一后的那颗 node 的 ABI；_npx 缓存可能有多个目录 ⇒ 全部重编）
for d in ~/.npm/_npx/*/node_modules/better-sqlite3; do
  (cd "$d" && mise exec node@26.14.0 -- npm rebuild better-sqlite3) && echo "rebuilt: $d"
done

# ④ 复核：双腿与产物三方一致（第一条应打 v26.14.0；第二条应打 load-ok abi=147）
env PATH="$(mise where node@26.14.0)/bin:$PATH" node -v
mise exec node@26.14.0 -- node -e \
  "const D=require('$HOME/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3'); new D.Database(':memory:').exec('create table t(a)'); console.log('load-ok abi='+process.versions.modules)"
```

第 ④ 步 require 的缓存哈希目录（`8b417379897a03ba`）以 blocked reason / 探针报告里给的
包根为准；本机缓存目录不止一个时对每个都跑一遍。

## 2. 2026-12-21 复发形态的特殊说明（本单修的点）

12-21 的 blocked **不是**产物 ABI 又编错了（产物当时已是 147、可被 26.14.0 加载），而是
**探测的观测腿跑错了环境**：`defaultNodeRunner` 不传 env ⇒ mise 观测腿继承 gateway 进程 env
⇒ 观测出的「内层 PATH」不是 CLI 进程将看到的那份 ⇒ exec 腿解析到外来的 node-v24.22.1/137。
此形态自 **task_1797821517227_1** 起在代码层自持（探针每次跑腿强制带这次 spawn 的最终 env，
见 `src/app/services/cli-transport/native-preflight.ts` 的 `NativeNodeRunInput.env`）。

**遇到该形态（产物 ABI 正确仍 blocked）⇒ 升级 gateway 后重派即可，不需要 rebuild。**

## 2b. 分流表（先判断是哪一类，再动手）

| 现象 | 根因 | 动作 |
|---|---|---|
| blocked reason 里产物 ABI ≠ 实跑腿 ABI | 产物 ABI 编错 | §1 ③ 重编（全缓存目录） |
| 产物 ABI 正确仍 blocked，且双方 node 路径不同 | 观测腿 env 未同源（旧 gateway） | 升级 gateway 后重派；不必 rebuild |
| `mise where node@26.14.0` 落空 | 钉版 node 未安装 | `mise install node@26.14.0`（版本钉死，不可换） |
| 探针 unknown 放行 + warning | 探测基础设施出错 | 不拦是口径；看 gateway 日志 `[cli-transport]` 行定位 |

## 2c. per-character node 版本覆盖（可选、手动）

adapter 钉 26.14.0 是**车道级缺省**（`MINIMAX_NODE_VERSION`）。per-character 覆盖不读配置文件：
唯一入口是 adapter 装配处给工厂传 `createMinimaxAdapter({ nodeVersion: '…' })`。改版本必须连
产物 ABI 一起换（§1 ③ 用对应版本重编），否则双腿在「版本」上漂移、preflight 会拦——
那是预期行为，不是 bug。

## 3. 验证步骤（派单方）

1. §1 ④ 的复核命令对每个 npx 缓存目录都输出 `load-ok abi=147`（或与钉版腿一致的 ABI）；
2. 派一条试墨冒烟任务（minimax 车道），应不再出现 native-preflight blocked；
3. 若仍 blocked：读 blocked reason 里的「双方各是什么 / 差在哪 / 怎么对齐」三段，
   按分流表（§2b）归类处理；禁止放宽 preflight 判定来「修」它。

## 4. 2026-12-21 重建后实录

> 实录对象：**task_1797841244810_1**（冒烟单「试墨 minimax 车道真机链路 + MINIMAX-LANE-REBUILD 补实录」）。
> 执行体 = 试墨（`characters.kind=minimax`）⇒ 本节数据是 **minimax 车道上的真机数据**，不是复现、不是推断。
> **本单没做 rebuild**（按 §2b 分流表：12-21 这个形态属「观测腿 env 未同源」⇒ 升级 gateway 后重派即可，不必重编）。

### 4.1 派发记录（`stratix.db.sqlite` · `character_tasks` 行）

| 字段 | 值 |
|---|---|
| `id` | `task_1797841244810_1` |
| `character_id` | `character_1796571327440_3`（试墨，`characters.kind=minimax`） |
| `instance_id` | `wsp_sandbox` |
| `driver` | `external:xunji`（派单方 driver 身份，非执行通道） |
| `session_id` | `mvs_851490332bf64690a4741d97d5a5e76a`（= 本 worker 会话） |
| `created_at` / `started_at` | `1797841244810`（2026-12-21T16:20:44+08:00） / `1797841244819`（+9s） |
| `timeout_ms` / `idle_timeout_ms` | `1200000` / `600000` |

### 4.2 探测面：native-preflight 未拦截（对比修复前的 blocked）

- 修复前**同车道同角色**的实测（`task_1797792104028_4`，2026-12-21T02:41:44+08:00，failed），`output` 原文：
  「CLI 拉起失败：worker native 依赖探测不一致（拉起前拦截）：真实 exec 路径上的 node 与链路上另一条腿不是同一颗
  ⇒ 探测面与实跑面不同源 …… 差在哪：版本不同（v24.22.1 ⇄ v26.14.0）；ABI 不同（NODE_MODULE_VERSION 137 ⇄ 147）」
  ⇒ 旧形态 = **被拦在拉起前**，CLI 根本没起来。
- 本单：CLI 被真机拉起并跑（§4.3 的进程树就是该 CLI 自身）⇒ **未被 native-preflight 拦截**。
- 探测跑腿 env 同源修复（task_1797821517227_1）已在本仓基线内：
  `src/app/services/cli-transport/native-preflight.ts:151`（`NativeNodeRunInput.env` 必填）、
  `:1344`（`defaultNodeRunner` 的 `spawnSync` 带 `env: { ...input.env }`），
  随该单 WIP 提交 `ba98736f` 落进 origin/master（`git merge-base --is-ancestor ba98736f HEAD` ⇒ 真）。
- **未取回的证据**：本单走的是「双腿一致 ⇒ ok 放行」还是「探针 unknown ⇒ 放行 + warning」两条放行路径中的哪一条，
  worker 侧看不到 gateway 日志（本任务 `execution/logs/` 为空），**故不下断言**。
  能确认的只有「未被拦截」这一结果本身。

### 4.3 执行面：§0 双腿表在本单上的实测对照

实跑命令（`ps` 读到的 worker 自身 argv）：
`mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec <prompt> --output-format stream-json --permission smart`
进程链：`bwrap → sh → npm exec mcode exec … → minimax-code`。

| 腿 | 本单实测 | §0 表「正常形态」 | 对齐 |
|---|---|---|---|
| spawn env PATH 腿（PATH 上第一个 node） | `/home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node`（worker 进程 env 的 PATH 第 16/47 段；其前 15 段**均无** node） | mise 钉版 node@26.14.0（ABI 147） | 是 |
| exec 腿（真跑进程） | `node -v` = `v26.14.0`；`process.versions.modules` = `147` | 同一颗 26.14.0/147 | 是 |

- 旧形态里的外来腿（node-v24.22.1 / ABI 137）**本单已不在 PATH 上**：PATH 上的 node 候选只有
  钉版 `26.14.0`、mise shims（→ 26.14.0）、`/usr/bin/node` `v26.12.0`（ABI 同为 147）。
  ⇒ 本次 spawn env 上**不具备产生 ABI 漂移的条件**（间接证据，非探测面自证）。
- `MISE_ACTIVATE_AGGRESSIVE=1` 在本 worker 进程 env 里实测存在（由 adapter `prepare` 置位，
  `src/app/services/cli-transport/adapters/minimax.ts:595` 起）—— 这是 §0 里 exec 腿要同源的前提之一。

### 4.4 产物 ABI 复核（§1 ④ 的只读等价实测）

两个 npx 缓存目录的 better-sqlite3 **12.11.1** 原生 binding 在 26.14.0（`abi=147`）下 **load-ok**：
`~/.npm/_npx/8b417379897a03ba/…`、`~/.npm/_npx/96a4c4767ab25d09/…`。

**§1 ④ 命令的勘误（不影响判定）**：better-sqlite3 12.11.1 的 `module.exports` 就是 `Database` 构造器本身，
`require('better-sqlite3')` 的返回值上**没有** `.Database` 属性 ⇒ §1 ④ 抄的 `new D.Database(':memory:')`
会抛 `TypeError: D.Database is not a constructor`（此时原生 binding **已加载成功**，报错发生在取属性那一步）。
本单实测写法：`new (require('<包根>'))(':memory:').exec('create table t(a)')` ⇒ 通过。

### 4.5 「修复后首条冒烟」的时间序

| 时刻（+08:00） | 任务 | 车道 / driver | 结果 |
|---|---|---|---|
| 2026-12-21 02:41:44 | `task_1797792104028_4` | 试墨（minimax） | failed —— native-preflight **blocked**（v24.22.1 ⇄ v26.14.0 / ABI 137 ⇄ 147） |
| 2026-12-21 06:31:33 | `task_1797805893679_15` | driver=dsh（非 minimax adapter） | completed |
| 2026-12-21 10:51:57 | `task_1797821517227_1` | 修复单（跑腿 env 同源） | — |
| 2026-12-21 16:20:44 | **`task_1797841244810_1`（本单）** | 试墨（minimax） | **派得出 → 跑得完**（探测未拦截、CLI 真跑） |

试墨（`kind=minimax`）在修复单之后的**第一条**任务即本单 ⇒ **探测跑腿 env 同源修复（task_1797821517227_1）后的首条冒烟通过**。

### 4.6 交付形态

本单交付物 = 本节 + `reports/weak-model/task_1797841244810_1.md`。
**工作树留痕；未 commit / 未 push / 未开 PR / 未 merge / 未写主检出**
（写范围：`docs/MINIMAX-LANE-REBUILD.md`、`reports/weak-model/**`）。
