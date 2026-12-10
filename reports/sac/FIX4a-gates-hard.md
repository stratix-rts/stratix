# SAC FIX4a · C07 交付门禁四条 major 返修报告（REVIEW3-wave-a）

- 分支：`sac/fix4a-gates-hard`（基线 = wave-a 头 `1d79380f`，未切分支、未 push、未 merge）
- 日期：2026-12-10
- 输入：`reports/sac/REVIEW3-wave-a.md` 的 R3-04 / R3-05 / R3-06 / R3-07
- 允许文件清单：`src/core/pipeline/**`、`src/app/services/delivery-gate-service.ts`、
  `src/app/__tests__/delivery-gate-*.test.ts`、pid-namespace 构造器的**调用**（实现未动）

## 提交清单（按序，每条 major 一个提交）

| major | 提交 | 主题 |
|---|---|---|
| R3-05 | `a1c1a249` | 缺省门禁表不再对正常交付必挂（eslint-changed 过滤 + md-links 相对解析/跳过已删） |
| R3-06 | `8a94c1a3` | 门禁超时杀整棵进程树（detached + killTree 进程组 kill） |
| R3-07 | `e9bab704` | 返修不再销毁上一轮交付（worktree move 归档 + 分支保留 + 从上一轮 HEAD 接着干） |
| R3-04 | `732a8e9a` | 门禁命令进 bwrap PID-namespace 沙箱 + 环境白名单 |
| 收尾 | `f12a57c2` | delivery-gate-service 的 import 按 eslint import/order 排序 |

---

## ① R3-05：缺省门禁表对正常交付必挂 —— 已修，提交 `a1c1a249`

**去向**

- `src/core/pipeline/gate-table.ts` 的 `CODE_LIGHT_GATES` 中 `eslint-changed` 命令改为四段管道：
  1. `tr "\n" "\0" < "$SAC_CHANGED_FILES_FILE"` —— 清单转 NUL 分隔；
  2. `grep -zE '\.(ts|tsx|js|mjs|cjs)$'` —— 扩展名白名单（REVIEW3 E1d：.md/.json 不再喂给 eslint）；
  3. `{ while IFS= read -r -d '' f; do [ -f "$f" ] && printf '%s\0' "$f"; done; }` —— 存在性过滤
     （E1a：已删/改名的 .ts 不再喂给 eslint）;
  4. `xargs -0 -r npx eslint` —— `-r`：无可 lint 文件时 eslint 一次都不跑、按通过计。
- `DEFAULT_MD_LINK_CHECK_COMMAND`：加 `path=require("path")` 与
  `if(!fs.existsSync(f))continue;`，链接目标改按**所在文件目录**解析
  （`path.resolve(path.dirname(f), target)`）——E2a 子目录相对链接不再按 cwd 误判，
  E2b 清单里的已删 .md 不再抛 ENOENT。
- `typecheck` / `typecheck:app` / `typecheck:tests` / `jest-arch` 按合同原样未动。

**证据（`src/app/__tests__/delivery-gate-default-table.test.ts`，真跑缺省命令串）**

```
✓ E1d：清单 = package.json + README.md + 一个 .ts ⇒ 只把 .ts 交给 eslint，门禁过
  （npmx 日志 = ['eslint', 'src/a.ts']，exit 0）
✓ 清单全是 .md / .json ⇒ eslint 一次都不跑，直接通过（日志 = []，exit 0）
✓ E1a：清单里的 .ts 已被删除 ⇒ 不交给 eslint，直接通过（日志 = []，exit 0）
✓ 不放宽：存在的 .ts 真失败（假 npx 退出 1）⇒ 门禁仍失败（exit 非 0）
✓ E2a：子目录文档里相对所在文件合法的链接 ⇒ 通过
✓ E2b：清单里有已删除的 .md ⇒ 跳过该文件，不再抛 ENOENT
✓ http(s) / mailto / 页内锚点不算断链
✓ 不放宽：真断链仍报断链、退出 1
✓ 管线级 E1d：code-light 改动含 README.md / package.json / src/a.ts ⇒ gates_passed
```

**语义注记**：存在的 .ts lint 失败时 xargs 退出 123（有调用失败），整条管道非 0
⇒ 门禁仍判失败，「不放宽」用例钉住这一行为。

---

## ② R3-06：门禁超时不杀进程树 —— 已修，提交 `8a94c1a3`

**去向**

- `src/app/services/delivery-gate-service.ts` 的缺省命令 runner：`spawn` 加
  `detached: process.platform !== 'win32'`（子进程自成进程组）；超时从
  `child.kill('SIGKILL')` 换成复用 `cli-transport/node-process.ts` 的
  `killTree(child, 'SIGKILL')`（`process.kill(-pid)` 杀整组，含 jest worker 等孙进程）。
- `'close'` 在进程树死后才来、才收结果（等待回调不变）。

**证据（`src/app/__tests__/delivery-gate-service.test.ts` 新用例）**

```
✓ 超时杀整棵进程树：jest worker 孙进程也被收走
  命令 `sleep 300 & echo "GRANDPID:$!"; wait`，timeoutMs=300：
  - waitedMs < 10s（不再等满 300s）
  - GRANDPID 进程已死（孙进程随进程组被 SIGKILL）
```

---

## ③ R3-07：返修销毁上一轮交付 —— 已修，提交 `e9bab704`

**去向**

- `src/app/services/delivery-gate-service.ts`：删除 `recycleTaskWorkspace`
  （`worktree remove --force` / `prune` / `branch -D` 链路全部消失）；
  新增 `archiveReworkWorkspace`：返修裁决时 `git worktree move <目录> <目录>-r<轮次>`
  ——上一轮 worktree **内容原样**挪到归档路径（git 登记跟着走），**分支原样保留不改名**；
  返修任务写回 `workspace` 合同：`baseRef = 上一轮 HEAD`（`entry.headCommit ?? entry.baseCommit`）、
  `branch = <branch>-r<下一轮>` ⇒ 下一轮认领的 `prepare` 在**同一工作区路径**重建工作区、
  从上一轮提交接着干（findings 已在 spec 附注，附注同时记「上一轮交付已保留：分支 X
  （HEAD 前 12 位、归档目录）、下一轮从该提交接着改」）。worktree 清理只发生在任务终态。

**证据（`src/app/__tests__/delivery-gate-service.test.ts`）**

```
✓ 返修用例（mock git）：无 worktree remove / prune / branch -D 调用；有 worktree move；
  登记条目仍 state='retained' 且 directory=<归档>-r1；分支不变；
  task.workspace = { baseRef: 'base1234abcdef', branch: 'stratix/task_gate1-r2' }；
  附注含「上一轮交付已保留」；归档目录 round-one.txt 仍在。
✓ 返修后原提交仍在、分支仍在（真 git）：真 init + worktree add + commit 走缺省
  execGateGit —— rev-parse stratix/<taskId> == 上一轮 HEAD；归档目录内容原样；
  worktree list --porcelain 含归档路径；prepare 的 worktree add -b <branch>-r2
  <原路径> <上一轮HEAD> 成功且新工作区自带上一轮交付；任务 workspace 改写、登记 truthful。
```

**偏差说明（C' 方案，与派单「同一 worktree 同一分支继续」的字面差异）**

派单期望返修 = 同一 worktree 同一分支继续。但认领侧 `prepare`
（`task-workspace-lifecycle-node.ts:207-261`，**不在本单允许文件清单**）每次硬跑
`worktree add -b <branch> <同一目录> <base>`——分支已存在或目录已占用都 fatal
（/tmp 探针实测），不复用旧条目。因此落地为：
**路径让位（worktree move 归档，内容不销毁）+ 分支原样保留 + workspace 合同改写**
（新轮次分支名、基点 = 上一轮 HEAD）。效果等价：上一轮提交与分支都在、
新 worker 从上一轮落点接着干；差异仅在「新轮次用 `<branch>-r<N>` 新分支承载」。
若后续要在 prepare 层支持「目录存在即复用」，需要改
task-workspace-lifecycle-node.ts（超出本单清单，留给父会话裁决）。

---

## ④ R3-04：门禁命令不带沙箱、携带网关完整环境 —— 已修，提交 `732a8e9a`

**去向**

- `src/app/services/delivery-gate-service.ts` 新增缺省执行口
  `createGateCommandRunner({ tmpDir })`：每条门禁命令先经
  `buildPidNamespaceInvocation('bash', ['-lc', command], readHostPidNamespace())`
  包成 bwrap（`--unshare-pid --unshare-uts --unshare-ipc --proc /proc --dev /dev
  --die-with-parent` + 内层守卫 `stratix-pid-guard <hostNs>`）再 spawn；
  守卫失败退出码 41/42/43、ns inode 相同拒绝 exec（构造器实现未动，只调用）。
- spawn env = `gateSandboxEnv(tmpDir)`：白名单 `GATE_ENV_WHITELIST =
  ['PATH','HOME','LANG','TMPDIR']`（TMPDIR 钉 `<dataDir>/tmp`）+ 调用方注入的
  `SAC_*`（任务 id / 基点 / 清单文件路径）；网关其余环境变量一律不带。
- 沙箱建立失败（bwrap 不在 / ns 不可读）⇒ fail closed：该门禁 exit null 按失败记
  （原因进日志），**不回退宿主直跑**。
- 证据 `gates.json` 增加 `sandbox: { wrapper: 'bwrap-pid-namespace', tmpDir,
  envWhitelist }`；超时仍走 R3-06 的 detached + killTree。

**证据（两个测试文件）**

`src/app/__tests__/delivery-gate-sandbox.test.ts`（新，mock spawn 抓真实入参，静态断言）：

```
✓ 完整管线 5 条门禁命令全部 bwrap 包裹形状（PID_NAMESPACE_BWRAP_ARGS 原样前缀 +
  守卫 + bash -lc 原命令一个字节不改）；env 恰好 = 白名单 + SAC_BASE_COMMIT/
  SAC_TASK_ID/SAC_CHANGED_FILES_FILE（+条件 LANG）；哨兵 __FIX4A_GATE_SENTINEL__
  不泄漏；TMPDIR = <dataDir>/tmp；cwd = 任务 worktree；detached = true；
  gates.json 记 sandbox 三元组
✓ fail closed：readlinkSync('/proc/self/ns/pid') 抛错 ⇒ 5 条门禁全 exit null +
  logTail 含「沙箱建立失败」⇒ 判 rework
```

`src/app/__tests__/delivery-gate-default-table.test.ts`（真 bwrap 行为面）：

```
✓ 命令在独立 PID/UTS/IPC namespace 里跑（/proc/self/ns/{pid,uts,ipc} inode 均与
  宿主不同）、TMPDIR 钉数据目录、网关哨兵不在场；真跑 46ms 通过
```

**偏差说明**

- 派单括号里写「ro-bind」，但现有构造器（`pid-namespace-command.ts`）只有
  `--bind / /`（可写根绑定）；构造器不许改，按「同款参数 = 构造器原样」落地，
  隔离面为 pid/uts/ipc namespace + 守卫校验。文件系统只读化需要动构造器或换参数
  （超出本单清单），留给父会话。
- env 白名单行为面：`bash -lc` 登录 shell 会经 /etc/profile 注入机器全局变量
  （本机实测：`OMARCHY_PATH` / `DEBUGINFOD_URLS` / `VSSCRIPT_PATH`），bash 自身注
  `PWD` / `SHLVL` / `_`。这些来自机器全局配置、**不是网关环境**（spawn 边界的
  env 已精确等于白名单 + SAC_*，静态用例钉死）；行为面用例据此只允许这组固定键，
  网关哨兵泄漏仍是硬断言。若要求门禁进程 env 逐字节 == 白名单，需要把执行口从
  `bash -lc` 降到 `bash -c` 或 `exec -a`（会丢 PATH 里的登录工具链，未做）。
- REVIEW3 R3-04 建议的第三条（`package.json` 进 `DEFAULT_PROTECTED_PATHS`）**未做**：
  超出派单 ④ 的明确范围，且改保护路径会变 C07 风险升档语义；留给父会话裁决。

---

## 五条门禁结果（COMMON.md 口径，均经 cpu-lock 串行跑，Node 23.11.1）

| # | 门禁 | 结果 |
|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | ✅ 三条 exit=0 |
| 2 | `npx eslint src/core/pipeline/gate-table.ts src/app/services/delivery-gate-service.ts` | ✅ exit=0（无输出；`__tests__/` 按 ignorePatterns 不列） |
| 3 | 定向 jest：`delivery-gate-{default-table,sandbox,service}.test.ts`（27 例）+ `npx jest src/architecture --runInBand`（31 例） | ✅ 全绿 |
| 4 | 全量 `npx jest --maxWorkers=4` | ✅ `Test Suites: 1 skipped, 585 passed` / `Tests: 19 skipped, 10035 passed` / `Time: 69s`（skip 均为仓库既有，非本单引入） |
| 5 | `git diff --check origin/master..HEAD` | ✅ exit=0（无空白错误） |

## 给集成者的提示

1. **R3-07 的 workspace 合同语义变了**：返修任务的 `workspace.branch` 形如
   `<branch>-r<N>`、`baseRef` = 上一轮 HEAD；`prepare` 无需改动即可在同一路径重建。
   归档目录 `<原目录>-r<轮次>` 长期留在盘上（retained），任务终态清理逻辑若按
   registry directory 逐条清即可覆盖到归档条目（登记里 directory 已是归档路径）。
2. **`bwrap` 成为门禁运行时依赖**：缺 bwrap 或 ns 读取失败 ⇒ 门禁整体 fail closed
   （判返修），不会静默降级宿主直跑。部署环境需确认 bwrap 在 PATH。
3. **eslint-changed 的退出码**：lint 失败时管道退出 123（xargs 语义），非 0 即失败，
   裁决不受具体码值影响。
4. 未动但 REVIEW3 相关：`package.json` 保护路径（见 ④ 偏差）、
   `docs/SAC-GATES.md` / SPEC 文档同步（不在本单允许文件清单）。
