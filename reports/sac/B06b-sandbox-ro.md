# B06b · 沙箱收紧（只读挂载 + 最小可写集）· 收尾报告

> SAC 批次 1 · 切片 B06b ｜ 分支 `sac/b6b-sandbox-ro`（基线 wave-a 最新头 `1d79380f`）
> worktree `/home/hotjp/Work/stratix-sac-b6b` ｜ 收尾时间：2026-12-10 14:20–15:35（Asia/Shanghai）
> 本机：bubblewrap 0.13.1（**真沙箱用例跑了，没有 skip**）｜ Node v23.11.1

## 0. 结论

1. **构造器新增了「只读挂载 + 可写白名单」模式**：`--bind / /` 换成 `--ro-bind / /` + 对白名单目录逐个 `--bind <dir> <dir>`；**不传选项时 argv 与本单之前逐字不变**（`PID_NAMESPACE_BWRAP_ARGS` 一个字节没动）。
2. **真唤醒与门禁都走这个模式，缺省开**（`STRATIX_SANDBOX_RO`：`1` 开 / `0` 回退 / 没设开 / 非法按关并告警）；门禁那一路同时把 env 收敛到白名单 **PATH / HOME / LANG / TMPDIR + SAC_\***（REVIEW3 R3-04）。
3. **五条门禁全绿**：typecheck ×3 = 0；eslint（3 个源码文件）= 0；定向 jest 216 套 / 2819 条全过、architecture 5 套 / 31 条全过；全量 jest 584 套 / 10039 条 0 失败（19 条 skipped 是基线就有的）；`diff --check` = 0。

## 1. 谁做了什么

| 提交 | 内容 |
| --- | --- |
| `acefddd0` | ① 构造器：`pid-namespace-command.ts` 新增沙箱选项、缺省白名单、git 目录解析、幂等判定、开关解析；配套用例（argv 形状 / 白名单推导 / 真 bwrap 冒烟） |
| `b04624d8` | ② 真唤醒：起进程时启用只读根 + 最小可写集；唤醒用例补沙箱组 |
| `30576924` | ③ 门禁：每条命令经同一构造器 + env 白名单；门禁用例补门禁组；两处既有用例把开关显式钉在关 |
| `57bd3b07` | ③ 收口：门禁的 `TMPDIR` 钉在 `<dataDir>/tmp`（白名单里必有它），跑之前把它建出来 |
| （本提交） | ④ `docs/SAC-SANDBOX.md` + 本报告 |

## 2. 改了什么（文件清单）

`git diff --stat 1d79380f..HEAD`（不含本报告与文档）：7 个文件，+908 / −57。

| 文件 | 增 / 删 | 内容 |
| --- | --- | --- |
| `src/app/services/cli-transport/pid-namespace-command.ts` | +227 / −16 | 沙箱选项 `PidNamespaceSandboxOptions`（`roRoot` / `writableDirs` / `worktreePath` / `dataDir`）、`defaultSandboxWritableDirs`、`resolveWorktreeGitDirs`、`isPidNamespaceInvocation`（幂等）、`parseSandboxRoSwitch` + `SANDBOX_RO_ENV_VAR`；构造器第四个参数（不传 ⇒ argv 逐字不变） |
| `src/app/services/wake-adapter.ts` | +38 / −10 | 起进程时启用沙箱（缺省开）；`WakeAdapterOptions.env` 注入口；日志与开关裁决 |
| `src/app/services/delivery-gate-service.ts` | +181 / −37 | 缺省执行口抽成 `createGateCommandRunner({ dataDir, sandbox?, env?, logger? })`：命令经同一构造器进沙箱 + env 白名单 `GATE_ENV_WHITELIST`（TMPDIR 钉 `<dataDir>/tmp`）；`DeliveryGatePipelineInput.env` 注入口 |
| `src/app/__tests__/sandbox-ro.test.ts` | +414 | 新文件，14 条（argv 形状 6 / 白名单推导 4 / 真 bwrap 冒烟 1 / 门禁执行器 3） |
| `src/app/__tests__/wake-adapter.test.ts` | +88 / −4 | 既有夹具把开关钉在 `STRATIX_SANDBOX_RO=0`（旧形态断言逐字保留）+ 新增沙箱组 4 条 |
| `src/app/__tests__/dispatch-pump-service.test.ts` | +7 | 唤醒那组把开关钉在关（泵的接线用例盯的是旧形态 argv） |
| `src/stratix-gateway/service/__tests__/wake-e2e.test.ts` | +10 | 同上（协议链闭环用例盯的是旧形态 argv） |
| `docs/SAC-SANDBOX.md` | 新文件 | 白名单逐项、漏项症状（worker 提交失败）与排查入口、已知边界 |
| `reports/sac/B06b-sandbox-ro.md` | 新文件 | 本报告 |

新加的文档：`docs/SAC-SANDBOX.md`。

## 3. 与 SPEC / 合同的偏差（含对合同里写错的 file:line 的纠正）

| # | 合同 / SPEC 写的 | 实际 / 取舍 | 依据 |
| --- | --- | --- | --- |
| 1 | 写范围里的 `src/stratix-gateway/service/cli-transport/pid-namespace-command.ts` | **这个路径不存在**（全仓 0 个文件）。真实位置是 `src/app/services/cli-transport/pid-namespace-command.ts`（与 `node-process.ts` 同目录） | `find src -name "pid-namespace-command*"` 只有 `src/app/services/cli-transport/` 与两个测试文件 |
| 2 | 「白名单缺省 = 任务 worktree、`<dataDir>/tmp`、`/tmp`、任务 worktree 的 `.git` 目录（若与 worktree 不同路径）」 | **多给了一条「公共 git 目录」**：链接 worktree 形态下 `<worktree>/.git` 是文件（`gitdir: <主仓>/.git/worktrees/<名字>`），只放开那一条**提交不了** —— objects / refs 在公共目录 `<主仓>/.git` 里。实测：不给 ⇒ `git add` rc=128「无法创建 index.lock：只读文件系统」；给了 ⇒ rc=0 且提交成功 | 见 §6 的两段实测输出；SPEC（M1-S5 §2）本来就写「主检出的 `.git`（worktree 的提交要写主仓 `.git/worktrees/<name>` 与 objects / refs）」 |
| 3 | 白名单「缺省」没有说不存在的目录怎么办 | **不存在的目录不进白名单**（bwrap 碰到不存在的 bind 源会**整体起不来**，整条沙箱报废 ⇒ 宁可少给一个洞） | bwrap 的行为；白名单里的目录要么是调用方刚 `mkdir -p` 出来的，要么本来就在 |
| 4 | 没提 `/proc`、`/dev` | **白名单里的 `/proc`、`/dev` 及其子路径被剔掉**（那两处归 bwrap 自己管：`--proc /proc` / `--dev /dev` 在白名单之后生效，盖掉会伤守卫） | argv 顺序 |
| 5 | 「构造器新增选项 `{ roRoot: boolean, writableDirs: string[] }`」 | `writableDirs` 做成了**可选**（给了就用给的；不给就按 `worktreePath` + `dataDir` 推缺省白名单）。`roRoot` 仍是必填的布尔 | 缺省白名单需要任务上下文（worktree / dataDir），纯靠 `writableDirs` 表达不出来 |
| 6 | 「真唤醒 adapter 起进程时开启 `roRoot`」 | **适配器自己拼好 bwrap argv 再交给注入的进程工厂**（工厂是组合根 `dispatch-pump-service` 造的，`dispatch-pump-service.ts` 在禁改范围 ⇒ 没法在那里配沙箱选项）。为此构造器加了**幂等判定**（`isPidNamespaceInvocation`）：已经是本构造器形状的 argv 再裹一次 ⇒ 原样透传，**不裹第二层 bwrap** | 两层 bwrap = 两套 mount / PID ns，内层守卫拿到的宿主 ns inode 会失真 |
| 7 | 没提进程工厂 | **`node-process.ts` 一个字节没动**（不在写范围）。旧形态（`--bind / /`）逐字不变 ⇒ Electron 的 chat:run 那条路（`electron/main.ts:856`）行为不变 | 写范围限制 |
| 8 | 「门禁执行器的每条命令同样走构造器」 | 缺省执行口从模块级常量 `spawnGateCommand` 抽成 `createGateCommandRunner({ dataDir, … })` —— 原来那个拿不到 `dataDir`（白名单要用 `<dataDir>/tmp`）。注入的 `runGateCommand` 仍然优先，既有门禁用例一条没改 | 既有门禁用例全部注入假执行口 |
| 9 | 「env 白名单：PATH / HOME / LANG / TMPDIR」 | env 白名单**与沙箱开关绑在一起**：开关关 ⇒ env 仍是全量（旧形态逐字不变）。理由：「回退」应当是整体回退到旧形态；R3-04 描述的旧状态只在排障时短暂出现 | §3 的取舍说明 |
| 9b | 白名单里 TMPDIR 取宿主值 | 沙箱形态下 **TMPDIR 钉 `<dataDir>/tmp`**（不跟宿主走）：宿主那个值不一定在可写白名单里 ⇒ 命令写临时文件会撞只读根；钉住的那个必定在白名单缺省里。跑门禁前先把它 `mkdir -p` 出来（白名单只给**已存在**的目录） | `57bd3b07` |
| 10 | 没规定非法取值 | `STRATIX_SANDBOX_RO` 取值非法 ⇒ **告警一行 + 按关处理**（告警文案不回显取值），与仓里既有开关（`STRATIX_OPENCLAW_EXEC` / `STRATIX_DSH_RUNNER`）口径一致 | `src/stratix-gateway/service/task-execution.ts:281-291` |
| 11 | 没提既有测试 | **三处既有用例把开关显式钉在关**（`wake-adapter.test.ts` / `dispatch-pump-service.test.ts` / `wake-e2e.test.ts`）：它们盯的是**旧形态 argv**（泵的接线、协议链闭环），与沙箱形状无关。断言一条没删、没 skip、没放宽；沙箱形态另有专门用例 | COMMON.md「行为变了就改断言，并保留往返语义」 |
| 12 | 没提泵的 env 注入口 | **泵的 `env` 没往下传给唤醒适配器**（`dispatch-pump-service.ts` 禁改）⇒ 适配器默认读 `process.env`，另给了一个 `WakeAdapterOptions.env` 注入口给单测钉开关 | 同上 |

## 4. 五条门禁的输出尾部

全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh <命令>` 串行，Node `v23.11.1`，
跑在 `57bd3b07`（最后一个代码提交）上。跑之前 `git status --short` 只有本报告与文档两个未跟踪文件。

**门禁 1** `npm run typecheck` / `npm run typecheck:app` / `npm run typecheck:tests`（三条分别跑，尾部相同）：

```text
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b6b/packages/task-engine/dist/build-manifest.json fingerprint=40d9154e133502ed750cf7df39dcb3b34178ef44b79a0da7c7232049b0b0c4bf files=9
[cpu-lock] 结束 exit=0：… npm run typecheck
```

（三条分别跑，尾部相同，均 exit=0。）

**门禁 2** `npx eslint src/app/services/cli-transport/pid-namespace-command.ts src/app/services/wake-adapter.ts src/app/services/delivery-gate-service.ts`：

```text
（无任何输出）
[cpu-lock] 结束 exit=0：npx eslint src/app/services/cli-transport/pid-namespace-command.ts src/app/services/wake-adapter.ts src/app/services/delivery-gate-service.ts
```

（没有列测试文件 —— `__tests__/` 在 eslint 的 ignorePatterns 里，列了会被判死。）

**门禁 3a** 定向：`npx jest src/stratix-gateway/service src/app/__tests__ src/architecture --runInBand`：

```text
Test Suites: 216 passed, 216 total
Tests:       2819 passed, 2819 total
Snapshots:   0 total
Time:        67.236 s
Ran all test suites matching /src\/stratix-gateway\/service|src\/app\/__tests__|src\/architecture/i.
[cpu-lock] 结束 exit=0：… npx jest src/stratix-gateway/service src/app/__tests__ src/architecture --runInBand
```

**门禁 3b** `npx jest src/architecture --runInBand`：

```text
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.941 s
Ran all test suites matching /src\/architecture/i.
[cpu-lock] 结束 exit=0：… npx jest src/architecture --runInBand
```

**门禁 4** 全量 `npx jest --maxWorkers=4`：

```text
Test Suites: 1 skipped, 584 passed, 584 of 585 total
Tests:       19 skipped, 10039 passed, 10058 total
Snapshots:   0 total
Time:        42.365 s
Ran all test suites.
[cpu-lock] 结束 exit=0：… npx jest --maxWorkers=4
```

（19 条 skipped 是基线就有的（`tests/stratix-agent/SkillExecutors.test.ts` 4、
`tests/asset-pipeline/lpc-assets-pipeline.test.ts` 7、
`tests/agent-platform/workflow/WorkflowStore.test.ts` 1、
`tests/stratix-orchestration/AgentMessageRouter.test.ts` 1 等），本分支改动的文件里 0 条 skipped。）

**门禁 5** `git -C /home/hotjp/Work/stratix-sac-b6b diff --check origin/master..HEAD`：

```text
check_exit=0
```

（无输出。本报告提交之后又对**最终提交**跑了一次，同样 exit=0。）

## 5. 验收逐条对照

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 开关关：现有测试全绿 | ✅ | 定向 2819 条 + 全量 10039 条 0 失败；三处既有唤醒用例显式钉 `STRATIX_SANDBOX_RO=0` 后断言逐字不变 |
| 开关关：argv 不变 | ✅ | 「不传沙箱选项 ⇒ argv 与本单之前逐字不变」+「开关关 ⇒ 不裹 bwrap」两条用例；构造器不传选项时 `PID_NAMESPACE_BWRAP_ARGS` 一个字节没动 |
| 开关开：argv 断言（ro-bind 顺序、白名单逐项） | ✅ | `sandbox-ro.test.ts` 第 1 组 6 条：ro-bind 的位置、白名单逐项成对 `--bind <dir> <dir>`、`/proc` `/dev` 被剔、幂等、开关解析 |
| 开关开：白名单内容 | ✅ | 缺省白名单 = worktree + `<dataDir>/tmp` + `/tmp` + worktree 的 git 目录 + 公共 git 目录（用例逐项断言） |
| 本机有 bwrap 时真沙箱用例全过 | ✅ | 本机 bubblewrap 0.13.1 ⇒ **真沙箱用例跑了**（没有 skip）：沙箱内写 `/etc/passwd` 失败（rc=1）、写 `/usr/...` 失败、写 worktree 内文件成功（rc=0，文件确实落盘） |
| 定向 jest | ✅ | 216 套 / 2819 条全过；architecture 5 套 / 31 条全过 |
| 行为改动 ⇒ 全量 | ✅ | 584 套 / 10039 条 0 失败 |
| `docs/SAC-SANDBOX.md` 写明白名单漏项的症状与排查入口 | ✅ | §3「白名单漏项的症状与排查入口」：症状 = worker 提交失败（`无法创建 .../index.lock`：只读文件系统）；排查入口五步（看开关 → 看 stderr 尾巴 → 对照白名单 → 加洞并写明理由 → 复验） |

## 6. 真机实测（手工，非单测）：git 提交在沙箱里成不成立

主仓在 `$HOME` 下、worktree 是 `git worktree add` 出来的链接形态（`.git` 是文件）：

```text
=== A) 白名单 = worktree + /tmp（不给主仓 .git） ===
致命错误：无法创建 '/home/hotjp/gt-probe/main/.git/worktrees/wt/index.lock'：只读文件系统
add_rc=128
致命错误：无法创建 '/home/hotjp/gt-probe/main/.git/worktrees/wt/index.lock'：只读文件系统
commit_rc=128

=== B) 白名单 = worktree + 主仓 .git + /tmp ===
add_rc=0
commit_rc=0
d353a25 feature commit
?? c.txt
```

⇒ 白名单里那两条 git 目录不是冗余：少一条就提交不了（这正是合同要求在文档里写明的「白名单漏项的症状」）。

## 7. 共享文件

**一个都没动。** `git diff --name-only 1d79380f..HEAD` 里没有 `packages/task-engine/src/types.ts`、
`src/stratix-gateway/mcp/**`、`docs/MCP-SPEC.md`、`src/core/**`；
也没有碰禁改的 `src/app/services/task-service.ts`、`src/app/services/dispatch-pump-service.ts`、
`src/app/services/cli-transport/node-process.ts`、`docs/rubric/**`。
没有 push、没有 PR、没有 merge、没有 amend、没有切分支。

## 8. 给集成者的提示

1. **怎么开 / 怎么退**：进程环境里 `STRATIX_SANDBOX_RO=1`（缺省就是开，什么都不设也是开）；
   `=0` 回退旧形态（整根可写 / 门禁 env 全量）。取值非法 ⇒ 告警 + 按关。
2. **缺省开意味着部署即生效**：真唤醒与门禁**默认**进沙箱。第一次上生产前建议先跑一遍门禁表
   （`npm run typecheck` / `npx eslint` / `npx jest`）在真 worktree 里 —— 那些命令会读
   `node_modules`（只读没问题）、可能想写 `~/.npm` 缓存（HOME 只读 ⇒ npm 告警但继续）。
3. **白名单只有四处**：任务 worktree、`<dataDir>/tmp`、`/tmp`、worktree 的 git 目录（含公共 git 目录）。
   别的都要显式加 —— 见 `docs/SAC-SANDBOX.md` §3 的症状与排查入口。
4. **门禁的 env 被收窄了**：只给 PATH / HOME / LANG / TMPDIR + `SAC_*`。如果某条门禁命令依赖别的
   环境变量（比如自研工具的 token），它会看不到 —— 那是 R3-04 要治的病，要么把它挪进白名单，
   要么改门禁命令别依赖它。
5. **`<dataDir>/task-artifacts/<taskId>` 不在白名单**：证据是服务进程写的（不在沙箱里），
   门禁命令自己不需要写那里。要写就得显式加。
6. **Electron 的 chat:run 路径没变**（`node-process.ts` 一个字节没动 ⇒ 整根仍可写）。
   本切片只收紧**真唤醒**与**门禁**两条路。
7. **沙箱里没有网络隔离**（合同点名不做）；MCP 的令牌与守门由 A3 / B05b 负责。

## 9. 没做的事

1. **网络命名空间**（合同点名不做）。
2. **MCP 层的令牌与守门**（A3 / B05b 已覆盖）。
3. **没做真机门禁脚本**（B06a 那套 `scripts/sac-openclaw-exec-gate.sh` 的真机四项没重跑）：
   本切片的改动会改变真机 worker 的 argv 形状（多了一层 bwrap 收紧），B06a 的门禁脚本
   若还用「argv 与 `buildOpenclawExecArgs` 逐项一致」判第 ① 项，会误判 —— **集成时要改脚本**。
   本切片只做了本机真 bwrap 的冒烟（写 /etc 失败 / 写 worktree 成功 / git 提交成立）。
4. **门禁命令在沙箱里跑真门禁表**（`npm run typecheck` / `npx eslint` / `npx jest`）没有实测：
   本机没有真任务 worktree 场景（缺 `node_modules` 的那套）。REVIEW3 R3-05 说的「缺省表在本仓
   实测就会误伤」是另一条问题，本切片没碰。
5. **`/proc`、`/dev` 的白名单**被剔掉了（见 §3 第 4 条）—— 需要它们的场景没做。
6. **白名单的「按需逐项加」机制**只做了「缺省四项 + 调用方可传 `writableDirs`」，
   没做配置化（从 `pipeline-config.json` 之类的地方读白名单）。
7. **`~/.npm` 缓存、`node_modules/.cache`、各工具的状态目录**都没进白名单（HOME 只读）。
