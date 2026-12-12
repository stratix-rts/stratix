# 任务沙箱只读收口 R2：共享白名单 + 六通道缺省 roRoot

> 单号：task_1797095522556_21（编组任务 mission_1797095516375_9 · R2 返修）
> 角色：拾薪（弱模型工程验证）
> 日期：2026-12-13

## 0. 开工位置（原文照贴）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797095522556_21/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797095522556_21
$ git rev-parse --short HEAD
12412b6e
```

## 1. 一句话结论

机制已落：**一处共享白名单构造函数**（`src/app/services/cli-transport/sandbox-whitelist.ts`）+
**六通道缺省走 roRoot**（`runtime.ts` 统一裁决 → `node-process.ts` 落成 bwrap 参数）+
**spawn env 注入 `STRATIX_SANDBOX_HINT`**（拒写可自解释）。
白名单逐项、六通道核对表、用例清单见下；**白名单各项的依据 = 代码与既有契约（file:line），不做真机实测**。

## 2. 白名单逐项（含代码依据）

白名单 = 「可写洞清单」，落成 bwrap 的 `--bind <源> <目标>`（顺序即 argv 顺序）。
构造函数：`sandbox-whitelist.ts:150` `buildSandboxWhitelist()`。

| # | 白名单项 | 为什么在白名单里 | 代码依据（file:line） |
|---|---|---|---|
| ① | **任务工作区整目录** | worker 自己的产出必须能落盘；只放工作区，不放主检出 | `sandbox-whitelist.ts:153-155`（工作区入候选）；工作区认领口径 `sandbox-whitelist.ts:88-100` |
| ② | **工作区里的 node_modules（跟随符号链接到实体路径）** | 工作区整体绑定时，符号链接目标仍落在只读根里 ⇒ `npm i` 直接 EROFS | `sandbox-whitelist.ts:102-112`（`realpathSync` 跟随）、`:156-158` 入候选 |
| ③ | **工作区的真实 git 目录（gitdir + 公共 git 目录）** | `git rev-parse --git-dir` 在链接 worktree 形态下落在主检出 `.git/worktrees/<名字>`；而 objects/refs 在**公共** `.git` 里 —— 只放开 worktrees/<名字> 仍然提交不了（这正是 task-222 踩过的坑）。**按精确路径**放开，不放开主检出本身 | 解析沿用既有实现 `pid-namespace-command.ts:200-220` `resolveWorktreeGitDirs()`；入候选 `sandbox-whitelist.ts:159-160` |
| ④ | **任务执行数据/日志目录** | 执行环境指给 CLI 的落盘位置（`STRATIX_DATA_DIR` / `STRATIX_LOG_DIR`） | `sandbox-whitelist.ts:162-165`；目录来自 `TaskExecutionEnvironment`（`task-execution-environment.ts:10-13`） |
| ⑤ | **`/tmp`** | 工具链的通用临时区 | `sandbox-whitelist.ts:166-167` |
| ⑥ | **包/工具缓存（HOME 下按精确路径逐个开洞）** | 各 CLI 在自己 HOME 下写配置/会话/缓存；HOME 其余部分保持只读 | `sandbox-whitelist.ts:122-136`（清单）+ `:168-169` 入候选 |

### ⑥ 的逐条依据（只读代码找证据，**不实测**）

| 缓存路径 | 用途 | 依据（file:line） |
|---|---|---|
| `~/.npm` | npx 拉包缓存（dsh、minimax 都走 npx） | `cli-transport/adapters/dsh.ts:98`（`DSH_RUNNER_BINARY = 'npx'`）、`:389`（`['-y', packageName, …]`）；`adapters/minimax.ts:84`（`MINIMAX_RUNNER_BINARY = 'npx'`）、`:94-99`（`minimaxMcodeArgv()` → `['-y','-p',pkg,'mcode',…]`） |
| `~/.local/share/mise` | mise 装的 node 运行时（minimax 的启动器） | `adapters/minimax.ts:3`（`mise exec node@26.14.0 -- npx …`）、`:86`（`MINIMAX_LAUNCHER_BINARY = 'mise'`）、`:109-117`（`minimaxLaunchArgv()` 的 mise→npx 链）；`app/services/agent-detector.ts:284`（`/.local/share/mise/` 口径） |
| claude 配置根（`~/.claude` 或 `CLAUDE_CONFIG_DIR`） | claude-code 的配置与 `projects/` 会话目录 | `cli-transport/claude-transcript.ts:60`（`DEFAULT_CONFIG_DIR_NAME = '.claude'`）、`:97-105`（`resolveClaudeConfigDir()`，显式 > env > `~/.claude`） |
| `~/.codex` | codex 的配置与会话 | `docs/research/tencent-agent-memory-eval.md:122`（`~/.codex/config.toml`）—— 仓内只读文档作旁证 |
| `~/.kimi-code` | kimi 会话日志落点 | `cli-transport/kimi-session-log.ts:91-94`（`path.join(os.homedir(), '.kimi-code', 'sessions')`） |
| `~/.openclaw` | openclaw 配置与工作区 | `cli-transport/claude-transcript.ts:112`（注释里的 `~/.openclaw/workspace`）；`src/stratix-openclaw-adapter/test-connection.ts:12`（`~/.openclaw/openclaw.json`） |
| `~/.dsh` | DSH_HOME（dsh 的 profile/patch 落点） | `cli-transport/adapters/dsh.ts:16`（DSH_HOME 注释）；`cli-transport/manifest.ts:361`（DSH_HOME 首次跑通记录）；`docs/research/tencent-agent-memory-eval.md:137`（`~/.dsh/profiles/web/cordis.patch.yml`） |

### 明确**不在**白名单（只读）的东西

- 其它任务工作区、主检出（工作树文件）、owner dev 检出（活跃实例的项目根）、HOME 非白名单部分；
  - 工作区认领是 **fail closed**：`sandbox-whitelist.ts:88-100` —— cwd 认不到落在
    `<dataDir>/task-workspaces/<taskId>/` 里的任务工作区时**一律不给**工作区写权限
    （派发链 cwd 缺省是 owner dev 检出 ⇒ 它天然落在只读侧）。
- 路径**不存在**的一律剔除（bwrap 碰到不存在的 bind 源会整体起不来）：`sandbox-whitelist.ts:135-142`（`existsForBind()`）、`:170`（过滤）。
- `/proc`、`/dev` 由 bwrap 自己管（剔掉，否则伤守卫）：`pid-namespace-command.ts:179-188`（`sanitizeWritableDirs()`，本单把它导出以便共用）。

## 3. 六通道核对表（六通道共用同一处构造函数）

裁决点：`runtime.ts:202-224` `resolveSandboxPolicy()`；落地点：`node-process.ts:104-122`。

收紧条件（**三条同时成立**）：① 这是任务执行（带 `executionEnvironment`）② 通道在六通道口径内
③ 沙箱开关 `STRATIX_SANDBOX_RO` 没被关掉（缺省开 —— 与 `wake-adapter.ts:392` / `delivery-gate-service.ts:221` 同一口径）。

| 通道 | kind | 走同一构造函数 | 缺省 roRoot | 落点代码 |
|---|---|---|---|---|
| claude-code | `claude-code` | ✅ | ✅（任务 spawn） | `runtime.ts:302-311` → `node-process.ts:109-121` |
| openclaw | `openclaw` | ✅ | ✅（任务 spawn） | 同上 |
| kimi | `kimi` | ✅ | ✅（任务 spawn） | 同上 |
| minimax | `minimax` | ✅ | ✅（任务 spawn） | 同上 |
| codex | `codex` | ✅ | ✅（任务 spawn） | 同上 |
| dsh | `dsh` | ✅ | ✅（任务 spawn） | 同上（dsh 原有只读做法收编进同一口径，无第二份实现） |

- 六通道口径清单：`sandbox-whitelist.ts:46`（`SANDBOX_RO_CHANNELS`）、判定 `:51-53`。
- **没有每通道各写一份**：白名单只在 `sandbox-whitelist.ts:150` 一处构造，runtime 只按 `adapter.kind` 分流。
- 结构性钉子（用例）：六个通道的任务 spawn 拿到的 `writableDirs` **逐字相同**（见 §4 用例 12）。
- 不在六通道口径内：`opencode` / `custom`（自管状态目录 / 用户自注册通道，收紧属另一单）——
  `runtime.ts:208-209` 只对六通道开洞。

**生产装配的前提（诚实交代）**：只读根随 bwrap 通道走 ⇒ 工厂必须开 `pidNamespace`。
生产两处都开了：`src/stratix-gateway/service/task-execution.ts:175`、`src/electron/main.ts:863`
（`createNodeProcessFactory({ pidNamespace: true })`）。
未开 PID namespace 的工厂（`cli-transport/index.ts:209/228` 的缺省工厂）**不落只读根** —— 与既有 bwrap 机制同一前提。
另：桌面端本地任务走 IPC chat 桥（`app/services/chat-transport-bridge.ts` 不透传 `executionEnvironment`）
⇒ 该路径本单不收紧；收紧只落在带执行环境的任务 spawn（网关 worker 路径即如此）。

## 4. 用例清单（本单新增 / 扩展，全部只写临时目录）

新增文件 `src/app/__tests__/sandbox-whitelist.test.ts`（15 例）+ 扩展 `src/app/__tests__/sandbox-ro.test.ts`（+2 例）。

| # | 用例 | 断言要点 | 位置 |
|---|---|---|---|
| 1 | 白名单构造 | 工作区 + node_modules 实体 + gitdir + 公共 git + 执行目录 + `/tmp` + 缓存全在清单里 | `sandbox-whitelist.test.ts` ① |
| 2 | HOME 非白名单 | `HOME` 本身、`~/.ssh`、`~/.config` 不在清单；`~/.npm` 等缓存在清单 | 同上 |
| 3 | 别的任务工作区 / 主检出 | 两者都**不在**清单（只读） | 同上 |
| 4 | 不存在的路径 | 不进清单（bwrap 会整体起不来） | 同上 |
| 5 | 拒写提示 | 提示含白名单范围 + `EROFS` 口径 | 同上 |
| 6 | 工作区认领 | cwd 在任务根内 ⇒ 认得到；cwd 是 owner dev 检出 ⇒ **认不到**（不给写权限） | 同上 ② |
| 7 | 无执行环境 | 认不到工作区 | 同上 |
| 8 | 六通道口径 | 就是 claude-code / codex / dsh / kimi / minimax / openclaw；opencode / custom 不在内 | 同上 ③ |
| 9 | **六通道同一构造函数** | 六个通道的任务 spawn 拿到的 `writableDirs` **逐字相同**，且等于同一构造函数直接算出的那份 | 同上 |
| 10 | 普通聊天不收紧 | 没有 `executionEnvironment` ⇒ 不收紧 | 同上 |
| 11 | 开关关 | `STRATIX_SANDBOX_RO=0` ⇒ 不收紧（与门禁/唤醒同一口径） | 同上 |
| 12 | **写自己工作区成功** | 真 bwrap：写工作区内文件成功 | 同上 ④ |
| 13 | **写别的任务工作区 / 主检出被拒** | 真 bwrap：两处写入均失败（EROFS），文件不产生 | 同上 |
| 14 | **`git commit` 成功** | 真 bwrap：临时主仓 + 链接 worktree，提交成功且日志里能看到该提交 | 同上 |
| 15 | **HOME 只读、缓存可写** | 真 bwrap：HOME 下未点名位置写不进去；白名单缓存写得进去（探针写完即删） | 同上 |
| 16 | 真工厂落参 | 给了沙箱策略 ⇒ argv 是 `--ro-bind / /` + 逐个 `--bind`，env 里有 `STRATIX_SANDBOX_HINT` | `sandbox-ro.test.ts` 新增 describe ④ |
| 17 | 无沙箱策略 | argv 与本单之前逐字一致（`--bind / /`，整根可写），env 里没有提示 | 同上 |

> 真 bwrap 三例（12–15）按环境探测 skip（无 bwrap 时跳过并注明原因）—— 与既有 `sandbox-ro.test.ts` 的
> 冒烟组同一处置。

## 5. 验收结果

| 项 | 命令 | 结果 |
|---|---|---|
| 类型 | `npx tsc --noEmit -p tsconfig.json` | **0 错误** |
| 全量用例 | `npx jest --silent --maxWorkers=4` | **673 套通过 / 0 失败**（11175 通过，19 跳过，88.8s） |
| 定向用例 | `npx jest src/app/__tests__/sandbox-whitelist.test.ts src/app/__tests__/sandbox-ro.test.ts` | **31 例全绿**（15 + 16） |
| lint | `npx eslint --cache <5 个改动源文件>` | **0 错 0 警**（`__tests__/` 按仓库既有 ignorePatterns 排除） |

改动清单（合同允许范围内）：

```
A  src/app/services/cli-transport/sandbox-whitelist.ts   新增（共享白名单构造函数 + 六通道口径 + 提示文案）
M  src/app/services/cli-transport/runtime.ts            裁决点：任务执行 + 六通道 + 开关 ⇒ 沙箱策略
M  src/app/services/cli-transport/node-process.ts       落地：roRoot + 白名单 --bind + 注入 STRATIX_SANDBOX_HINT
M  src/app/services/cli-transport/transport.ts          ProcessFactory 契约加 sandbox? 字段
M  src/app/services/cli-transport/pid-namespace-command.ts  导出 sanitizeWritableDirs（共用去重/剔保留前缀）
A  src/app/__tests__/sandbox-whitelist.test.ts           新增 15 例
M  src/app/__tests__/sandbox-ro.test.ts                 扩展 +2 例
A  reports/weak-model/sandbox-ro-whitelist-20261213.md  本报告
```

未触碰：`src/stratix-gateway`、`src/hud`、`src/world`、`src/app/services/persistence`、
`src/app/services/task-service.ts`、`packages`、`docs`、主检出与其它任务工作区。
不 push / 不开 PR / 不 merge；门禁不放宽；任务状态机语义未动；G1/G2 审计未放宽。

## 6. 上一轮的教训（timeout）

上一轮（task_1797091826291_7）failureCode = timeout：3600000ms 配额耗尽、**零改动** ——
整轮预算都花在 strace 与逐通道真机实测上，实现一行没写。
本轮按 R2 的要求**砍掉实证探测阶段**：依据 = 既有参数契约与既有代码证据（file:line），
白名单构造与六通道接线**先落**，用例与报告后补 —— 不再让研究阶段吃掉整轮。

## 7. 留给父会话的真机验收项（SPEC 已写明，本单不做）

1. 合并换新版后，在真机上验证「**往主检出写被拒**」：worker 通道在任务工作区里跑一次，
   尝试写主检出 / 别的任务工作区 ⇒ 期望 EROFS / EACCES（本单用例只做到临时目录层面）。
2. 确认六个通道的真机 CLI 在只读根下能正常起来（各 HOME 缓存路径是否齐全 ——
   例如某台机器上没有 `~/.codex`，那一条就不在白名单里，对应用例要能自解释）。
3. 若某通道的 CLI 需要写 HOME 下**别的**路径（当前清单未点名），按同一构造函数补一条即可
   （补在 `sandbox-whitelist.ts:122` 的缓存清单里，不要另起一份实现）。
