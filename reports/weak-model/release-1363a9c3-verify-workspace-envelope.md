# 发版验收 · 派单信封带「任务工作区」段（mission_1796739446230_10）· 真机实跑核对

- 执行者：砌墨（openclaw 通道）；自身模型标识（取自本回合运行时上下文）：`newapi/glm-5.4`
- 开工时间 `date -u +"%Y-%m-%dT%H:%M:%SZ"`：`2026-12-08T18:31:26Z`；成稿时间：`2026-12-08T18:36:30Z`
- 运行时（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`
- 写范围：只有本文件。没改源码 / 测试 / 其它文档，没 push、没开 PR。

## 0. 开工现场（任务 worktree 内，两条命令、两行原始输出）

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796754678899_10/worktree
autopilot/release-1363a9c3-verify-workspace-envelope
```

- `pwd` → 第 1 行；`git rev-parse --abbrev-ref HEAD` → 第 2 行
- 开工时 `git rev-parse HEAD` = `1363a9c327f4ebcf98b3230a9c189a7f014916f3`，`git status --short` 为空。

## 1. 服务版本 — PASS

`curl -s http://127.0.0.1:7724/health`（原样）：

```
{"status":"ok","timestamp":1796754959281,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"1363a9c327f4ebcf98b3230a9c189a7f014916f3","startedAt":1796753720780,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
```

- `commit` = `1363a9c327f4ebcf98b3230a9c189a7f014916f3`，以 `1363a9c3` 开头；`build.taskEngine.fresh` = `true`。
- `git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 06aeae44ec79b5afacc7f38690707cefb99d3945 HEAD && echo contains-fix` → 输出 `contains-fix`，退出码 0。
- 旁证（只读）：7724 的监听进程 pid 2487645，cwd = `/home/hotjp/Work/stratix-autopilot`，命令行是 `node … --import …/tsx/dist/loader.mjs src/stratix-gateway/index.ts`（直接跑这份检出里的 src），启动于 2026-12-09 02:15:19 CST；`startedAt` 1796753720780 = `2026-12-08T18:15:20Z`。晚于发版合并 `1363a9c3`（Merge PR #169，01:52:29 CST，内含修复提交 `06aeae44`）。

## 2. 修复在运行实例里 — PASS

`grep -n "buildTaskWorkspaceBlock" /home/hotjp/Work/stratix-autopilot/src/app/services/task-service.ts | head -6`（原样）：

```
52: *   块文本由 buildTaskWorkspaceBlock 渲染（纯函数）；runTask 在**租约准备好之后**才拼 prompt
985:export function buildTaskWorkspaceBlock(input: TaskWorkspaceBlockInput): string {
1026:   * 文本由 buildTaskWorkspaceBlock 渲染。位置：**项目契约块之后、引用会话之前**
2730:        workspaceBlock: buildTaskWorkspaceBlock({
2910:              workspaceBlock: buildTaskWorkspaceBlock({
```

- 定义在 985 行（`export function buildTaskWorkspaceBlock`）；调用在 2730 行（首发）和 2910 行（续发 / 重讲）。两处调用都从租约取 `cwd` / `branch`，取不到就传 `null`，由 985–1006 行的函数写成「无独立工作区」。
- 运行态旁证：§4 里我自己收到的信封段，和这段模板的输出逐字一样。

## 3. 父会话真机实测 — ①②③ 全 PASS，「无独立工作区」场景真机未验证

证据文件 `/home/hotjp/Work/stratix-autopilot-data/release-verification/workspace-envelope-1363a9c3-evidence.md`（68 行，3294 字节，sha256 `942149bea60f609a41a19804e0d6323e5e474a8cb54ca6e523bed9672e656cd2`）。下面是文件原文整段，没有改写；外层用四反引号，是为了包住原文里自己的三反引号代码块：

````markdown
# 父会话真机实测证据 · 派单信封带【任务工作区】段（mission_1796739446230_10）

- 实例：自动驾驶专用服务 master `1363a9c327f4ebcf98b3230a9c189a7f014916f3`（2026-12-09 02:14 重启，health.commit 一致，task-engine fresh）
- 探针任务：`task_1796753736884_1`，角色 负暄（OpenClaw 通道，exec 初始目录不是任务 worktree 的那条通道），由父会话经 `stratix-dispatch.py assign` 派出，SPEC：`dispatch-specs/probe-workspace-and-model.md`

## Stratix 结果信封登记的工作区（stratix_task_result.workspace）
```
task task_1796753736884_1 status completed failureCode None
workspace.path /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
branch autopilot/probe-workspace-and-model head 5092466156f9
verification exit 0 g2 passed writeScope passed
changes ['reports/weak-model/probe-workspace-and-model.md']
```

## worker 报告原文（仓内路径 reports/weak-model/probe-workspace-and-model.md，提交 `50924661`）
```markdown
# 探针报告：任务工作区与模型标识（task_1796753736884_1）

- 执行者：负暄（openclaw 通道）
- 时间：2026-12-08T18:17:21Z
- 任务号：task_1796753736884_1（取自派单信封，未另行核实真源）
- 开工现场核对：`git -C /home/hotjp/Work/stratix-autopilot worktree list | grep probe-workspace-and-model` 命中本 worktree；开工时 `git status --short` 为空；HEAD = origin/master = 1363a9c3，无基线漂移。

## 1. 派单信封【任务工作区】段原文（逐字）

```
【任务工作区】
任务号：task_1796753736884_1
工作区绝对路径：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
分支：autopilot/probe-workspace-and-model
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。
```

## 2. 开工读数（原始输出，各占一行）

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
autopilot/probe-workspace-and-model
1363a9c3
```

对应命令（在 worktree 内执行）：

- `pwd` → 第 1 行
- `git rev-parse --abbrev-ref HEAD` → 第 2 行
- `git rev-parse --short HEAD` → 第 3 行

## 3. 模型标识

取自本回合运行时上下文的 Current model identity 行：

```
newapi/qwen4-35b-a3b
```

## 说明

- 本单为只读探针：未改任何源码/测试/其它文档，唯一写入是本报告文件。
- 未运行 jest / typecheck（派单注明不需要）。
- 无偏差项。
```

## 对照
- 信封写的绝对路径 = worker 在任务 worktree 里执行 `pwd` 的输出：一致（`…/task-workspaces/task_1796753736884_1/worktree`）。
- 分支：信封 `autopilot/probe-workspace-and-model` = `git rev-parse --abbrev-ref HEAD` 输出 = Stratix 登记 `branch`：一致。
- worker 回报里带着它实际所在的目录（报告 §2 第 1 行）。
- 没绑定工作区的场景（信封写「无独立工作区」）：本轮没有这样的真机任务，**真机未验证**；只有单测钉住（`task-service.test.ts`）。
````

### 按验收口径逐条

| 口径 | 结论 | 依据（都在上面原文里） |
|---|---|---|
| ① worker 在任务 worktree 里 `pwd` = 该 worktree 绝对路径，且 = 信封写的路径 = Stratix 结果信封的 `workspace.path` | PASS | 三处都是 `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree`：结果信封块第 2 行、报告 §1 信封段第 3 行、报告 §2 第 1 行 |
| ② 分支名一致 | PASS | 信封 `autopilot/probe-workspace-and-model` = 报告 §2 第 2 行 = 结果信封 `branch` |
| ③ worker 回报带着实际所在目录 | PASS | 报告 §2「开工读数」第 1 行就是 `pwd` 的原始输出 |
| 没绑定工作区的任务（信封写「无独立工作区」） | 真机未验证 | 原文自述本轮没有这样的真机任务，只有单测钉住 |

旁证（只读核对，没动任何东西）：

- 提交 `5092466156f90eb5a81cdfde56d204471b414b21` 在仓库里，只加了 `reports/weak-model/probe-workspace-and-model.md`（+45 行），父提交是 `1363a9c3`。
- 原文引用的 worker 报告（证据文件第 17–61 行）和该提交里的报告文件 `diff` 为空，逐字节一致。
- 探针 worktree 现在还在：HEAD `5092466156f9`，分支 `autopilot/probe-workspace-and-model`，和结果信封登记的 `branch` / `head` 对得上。
- 局限：① 里那行 `pwd` 是 worker 自己报的，不是父会话独立抓的 shell 输出。撑住它的是结果信封、worktree 实际状态、提交内容三方一致，外加 §4 这个同通道的第二个独立样本。

## 4. 我自己的信封（同通道第二个样本）— PASS

收到的派单文本里【任务工作区】段，逐字：

```
【任务工作区】
任务号：task_1796754678899_10
工作区绝对路径：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796754678899_10/worktree
分支：autopilot/release-1363a9c3-verify-workspace-envelope
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。
```

`cd` 进去之后（两条命令、两行原始输出，没有改写）：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796754678899_10/worktree
autopilot/release-1363a9c3-verify-workspace-envelope
```

- `pwd` = 信封路径 = `git -C /home/hotjp/Work/stratix worktree list` 里本任务那一行的路径；分支 = 信封分支。
- 信封段抄自本会话入库的原始入站消息（`sessions_history`，message id `ae591028-28fc-440f-9676-ecca6a374dcf`），不是凭记忆重打；用脚本把 `task-service.ts` 986 / 995 / 998 / 1000 / 1003 行的字面量代入本任务的路径与分支，渲染结果与这段 6 行逐字相等。
- 7724 实例侧：`GET http://127.0.0.1:7724/api/tasks?limit=100` 的列表里有本任务（id `task_1796754678899_10`，status `running`，characterId `character_1796562375340_2`，branch `autopilot/release-1363a9c3-verify-workspace-envelope`，和信封分支一致），所以这份信封是重启到 `1363a9c3` 的那个实例渲染的。

## 5. 偏差

点名的三种 FAIL 条件（`health.commit` 不对、源码里没有 `buildTaskWorkspaceBlock`、证据里的 `pwd` 不等于任务 worktree）都没出现，**无 FAIL 项**。

备注，不影响结论：

1. 派单正文「本通道的铁律」段还写着用 `git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-1363a9c3-verify-drawer` 找工作区。那是上一单（会话抽屉）的分支名，照它 grep 会落到别人的 worktree（`task_1796753778563_3`）。本单我以【任务工作区】段为准，没进那个目录。这句是手写的任务正文，不来自 `buildTaskWorkspaceBlock`；信封既然带了路径，建议从模板里删掉。
2. 证据文件抬头写「2026-12-09 02:14 重启」，进程实际启动在 02:15:19 CST，差一分钟，只是措辞。
3. 「master `1363a9c3`」对的是 `origin/master`。本机仓库的本地分支 `master` 停在 12-03 的 `c2ae86bd`（没 pull），服务检出是 detached HEAD 在 `1363a9c3`。在本机跑 `git rev-parse master` 会读到旧值。

## 结论

**PASS**。服务版本、修复在运行实例里、父会话实测三条口径、我自己的信封与 `pwd`，全部对上，没有 FAIL。
**真机未验证**一项：没绑定工作区的任务（信封写「无独立工作区」）本轮没有真机样本。
