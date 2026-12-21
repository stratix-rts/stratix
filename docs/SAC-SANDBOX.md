# SAC · 沙箱收紧（只读根 + 最小可写集）

> SAC B06b ｜ 分支 `sac/b6b-sandbox-ro` ｜ 报告：`reports/sac/B06b-sandbox-ro.md`
> 形状来源：`src/app/services/cli-transport/pid-namespace-command.ts`（唯一构造器）

## 0. 一句话

worker 与门禁命令跑在 **bwrap 沙箱**里：根文件系统**只读**，只有白名单里的几个目录能写。

```
bwrap --unshare-pid --unshare-uts --unshare-ipc
      --ro-bind / /                 ← 旧形态是 --bind / /（整根可写）
      --bind <白名单目录> <白名单目录>   ← 逐个「戳洞」
      --proc /proc --dev /dev --die-with-parent
      -- /bin/sh -c <守卫脚本> stratix-pid-guard <宿主 ns inode> <原命令> <原 argv…>
```

开关：`STRATIX_SANDBOX_RO=1` 缺省开；`=0` 回退旧形态（整根可写）；取值非法 ⇒ 告警一行 + 按关处理。

## 1. 谁在用

| 调用方 | 形态 | 白名单 |
|---|---|---|
| 真唤醒适配器（`src/app/services/wake-adapter.ts`） | `openclaw agent exec` 整个进沙箱 | 任务 worktree + `<dataDir>/tmp` + `/tmp` + worktree 的 git 目录 |
| 交付门禁执行器（`src/app/services/delivery-gate-service.ts`） | 每条门禁命令进沙箱（`bash -lc` 在沙箱里） | 工作区（门禁的 cwd）+ `<dataDir>/tmp` + `/tmp` + 工作区的 git 目录 |

门禁那一路同时把 env 收敛到白名单：**PATH / HOME / LANG / TMPDIR** + 命令自带的 `SAC_*`
（`SAC_BASE_COMMIT` / `SAC_TASK_ID` / `SAC_CHANGED_FILES_FILE`）。以前门禁在沙箱外跑，还带着
网关进程的**全量**环境变量（凭据、令牌、内部地址全在里头）—— 那是 REVIEW3 的 R3-04。

> TMPDIR 在沙箱形态下**钉在 `<dataDir>/tmp`**（不跟宿主走）：宿主那个值不一定在可写白名单里，
> 撞上只读根时命令写临时文件会失败；钉住的那个必定在白名单缺省里。跑门禁前会先把它建出来。

## 2. 白名单逐项与各自的用处

| 目录 | 为什么需要它 |
|---|---|
| 任务 worktree（`<dataDir>/task-workspaces/<taskId>/worktree`） | worker 写代码、门禁跑验证命令，都在这儿 |
| `<dataDir>/tmp` | `TMPDIR` 的落点；上游 exec 每轮在它下面 `mkdtemp` |
| `/tmp` | 常规临时文件（jest 缓存、部分工具的 scratch） |
| worktree 的 git 目录 | `git add` / `git commit` 要写 index / objects / refs |

**git 目录是两条路径**：链接 worktree（`git worktree add` 出来的）里 `<worktree>/.git` 是个
**文件**，内容是 `gitdir: <主仓>/.git/worktrees/<名字>`。只放开 `worktrees/<名字>` **提交不了**
—— objects 与 refs 在**公共** git 目录（`<主仓>/.git`）里。所以白名单里给的是**两条**：
worktree 自己的 git 目录 + 公共 git 目录。普通仓（`.git` 是目录）只给一条，且它本来就在
worktree 内。

不存在的目录**不进**白名单：bwrap 碰到不存在的 bind 源会**整体起不来**（整条沙箱报废），
宁可少给一个洞。`/proc`、`/dev` 永远不给（那两处归 bwrap 自己管，盖掉会伤守卫）。

## 2.1 附加可写仓路径（任务合同点名 · @since task_1797877158370_79）

白名单第 ⑥ 项：**任务合同点名的、任务 worktree 之外的那些仓**（world 仓 / LPC 素材仓）。

| 环节 | 落点 |
|---|---|
| 派单入参 | `stratix_task_assign` 的 `workspace.extra_rw_paths`（广播拼写 `extraRwPaths`） |
| 任务合同 | `TaskWorkspaceSpec.extraRwPaths`（随 `task_meta` 落库，跨重启读回） |
| worker spec | `src/app/services/task-service.ts` 的 `executionOptionsFor` → `SpawnOptions.extraWritableDirs` |
| 沙箱构造 | `src/app/services/cli-transport/runtime.ts` 的 `resolveSandboxPolicy` → `buildSandboxWhitelist` → bwrap `--bind <仓> <仓>` |

**为什么需要它**：只读根下 `git switch -c` 要写 `.git/refs` —— 那个仓不在白名单里就是 EROFS
（只读文件系统），worker 干完活一条交付都落不下（真机事故 `task_1797865668123_59`：m97
「工作区即 world 仓」任务连提两问阻塞，父会话只能手工把 world 仓克隆进
`execution/data/world-clone` 才解堵）。

**口径**：

- 缺省（不给这个键）⇒ **不物化**（键不出现）⇒ 沙箱 bind 清单与本字段引入前**逐字相同**（零回归）；
- 给了 ⇒ 清单**末尾**多一条可写洞（其余条目一字不动）；
- 路径校验（派单面与沙箱面**同一把尺**，实现见 `sandbox-whitelist.ts` 的
  `checkExtraWritablePath`）：必须**绝对路径**、禁 `..` 段、禁 `.git` 段、禁 `/`、
  禁落在 `/proc`·`/dev` 之下；非法 ⇒ 派单面 `invalid_arguments` **零副作用拒收**
  （不建单、不建工作区、不占角色、不起 CLI），沙箱面纵深防御再挡一次（不给洞）；
- 不存在的路径**不给洞**（bwrap 碰到不存在的 bind 源会整体起不来）。

> 只影响**可写面**，不改写范围审计：G2 仍按 `delivery.allowedPaths` 判**任务 worktree 内**的
> 越界 —— 附加可写仓里的改动不在 worktree 的 diff 里，G2 看不见它（那条仓的交付由那条仓自己的
> 流程验收，见 §3.4）。

## 3. 白名单漏项的症状与排查入口

### 3.1 症状：worker 提交失败

白名单漏项最典型的表现是 **worker 干完活提交不了**：

- `git add` / `git commit` 报「致命错误：无法创建 '<主仓>/.git/worktrees/<名字>/index.lock'：
  只读文件系统」（英文版：`fatal: cannot create ...: Read-only file system`），
  或 `cannot lock ref` / `cannot write commit-graph`；
- worker 侧看到的是 `EROFS: read-only file system, open '...'`；
- 交付侧看到的是：worker 报「完成」但 `pipeline.commit` 是空的、门禁跑 `git diff` 找不到改动、
  或门禁直接挂在「只读文件系统」上。

**为什么是「提交失败」而不是「跑不起来」**：只读根不影响读。worker 能读源码、能跑测试、
能改 worktree 里的文件 —— 一直到要写 **worktree 之外**的那一处元数据（git 目录、
`~/.npm` 缓存、某个工具的状态目录）才炸。所以漏项往往在最后一刻才暴露。

实测（本机 git 2.x，主仓在 `$HOME` 下、worktree 是 `git worktree add` 出来的链接形态）：

| 白名单 | `git add` | `git commit` |
|---|---|---|
| worktree + `/tmp`（**不给**主仓 `.git`） | 致命错误：无法创建 `.../worktrees/wt/index.lock`：只读文件系统（rc=128） | 同上（rc=128） |
| worktree + 主仓 `.git` + `/tmp` | rc=0 | rc=0，`git log` 能看到新提交 |

⇒ 白名单里那两条 git 目录（worktree 自己的 + 公共的）**不是冗余**：少一条就提交不了。

### 3.2 排查入口（按顺序）

1. **先看开关**：`STRATIX_SANDBOX_RO` 是不是被设成了 `0`（或写成了非法值 → 已按关处理并告警）。
   排障时可以先 `STRATIX_SANDBOX_RO=0` 复现一次，确认症状是不是沙箱引起的。
2. **看 worker 的 stderr 尾巴**：真正的报错在那儿（`Read-only file system` / `EROFS`）。
   报错的路径就是**漏掉的那一项**。
3. **对照白名单**：`src/app/services/cli-transport/pid-namespace-command.ts` 的
   `defaultSandboxWritableDirs()` —— 缺省只给 worktree、`<dataDir>/tmp`、`/tmp`、git 目录。
   报错的路径不在这四处里 ⇒ 就是漏项。
4. **加洞**：把那个目录加进白名单（调用方传 `writableDirs`，或改 `defaultSandboxWritableDirs`
   的缺省清单），**并在提交信息 / 报告里写明为什么需要它**（白名单是安全边界，不是许愿池）。
   注意目录必须**已存在**（不存在 ⇒ bwrap 起不来）。
5. **复验**：`npx jest src/app/__tests__/sandbox-ro.test.ts --runInBand`
   （其中一组是真 bwrap 冒烟：沙箱内写 `/etc/passwd` 必须失败、写 worktree 内文件必须成功；
   本机没有 bwrap 时该组按环境探测 skip 并注明）。

### 3.3 门禁漏项的样子

门禁在沙箱里跑，漏项的表现是**门禁命令本身**失败，而不是 worker 失败：

- 门禁日志里出现 `Read-only file system` / `EROFS`（多半是 `~/.npm` 缓存、`node_modules/.cache`、
  门禁自己要写的产物目录）；
- 或者门禁命令**根本找不到**（PATH 被收敛后，`npm` / `npx` 不在 PATH 上）。

### 3.4 已知边界（有意没做）

- **网络命名空间没做**（合同点名不做）：沙箱里的进程照样能出网。
- **MCP 层的令牌与守门没做**（A3 / B05b 已覆盖）。
- **门禁的白名单不含 `<dataDir>/task-artifacts/<taskId>`**：门禁若要把产物写进证据目录，
  会失败 —— 证据是**服务进程**写的（不在沙箱里），门禁命令自己不需要写那里。
- **HOME 是只读的**：`npm` 写 `~/.npm/_logs` 会失败（npm 容忍，只告警）。要装包 / 要缓存，
  把 `HOME` 指到白名单里的可写目录，或把 `TMPDIR` 指到 `<dataDir>/tmp`。
- **附加可写仓的改动不进 G2 审计**：G2 按**任务 worktree** 的 diff 判写范围越界（§2.1）；
  附加可写仓（world 仓 / LPC 素材仓）里的改动不在那个 diff 里 ⇒ G2 看不见它。
  那种仓的交付由那条仓自己的流程验收（world 仓有自己的提交与合并流程）。
