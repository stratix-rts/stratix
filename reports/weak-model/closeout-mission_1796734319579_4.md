# 收尾验收 · OpenClaw 通道透传角色级模型绑定：真机证据核对（mission_1796734319579_4）

- 编组任务：mission_1796734319579_4（「OpenClaw 通道不透传角色级模型绑定」收尾：真机证据核对）
- 取证人：砌墨（openclaw 通道）—— 本单只取证，只写这一份报告
- 时间：`2026-12-08T14:18:10Z`（`date -u`）；`node -v` = `v23.11.1`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 自身模型标识（本回合运行时上下文）：`Current model identity: newapi/glm-5.4`
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796739136459_12/worktree`，分支 `autopilot/closeout-b62a4a1d-passthrough`，HEAD `b62a4a1df1cd7fbedfde5e263d5cf428b61f0cab` = `origin/master`（`git log b62a4a1d..origin/master` 为空，无漂移），开工时 `git status --short` 为空

## 结论先说

先把状态画清楚：六条全部取到真实输出，**没有「未验证」**。其中第 1、2 条带偏差，第 5 条满足期望但没有区分力。

| # | 核实项 | 结论 |
|---|--------|------|
| 1 | 专用服务运行在含 PR #158 的版本上 | **PASS**（偏差：服务 commit 是 `c242df9f`，不是派单写的 `b62a4a1d`，见「偏差」1） |
| 2 | 真实派单已发生：task_1796738229513_7 的结构化结果 | **PASS**：`completed` / writeScope `passed` / g2 `passed`（观察：`changes.files` 有 2 个文件，见「偏差」2） |
| 3 | worker 报告第 2 节自报的模型标识 | **PASS**：`newapi/qwen4-35b-a3b`，不是网关默认的 `newapi/glm-5.4` |
| 4 | registry 里负暄那一条 | **PASS**：`agent_kind: openclaw`；registry 不暴露 model 字段 |
| 5 | 会话日志里没有「模型绑定未生效」step | **PASS**（计数 0；但反例日志同样为 0，见「偏差」3） |
| 6 | 反例报告自报 `newapi/glm-5.4` | **PASS**（对照成立） |

## 1. 服务版本含 PR #158

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796739183562,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"c242df9f73c6544af2ce120678596f2c4c99d6f9","startedAt":1796736797914,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
```

```
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 1472e839 HEAD && echo contains-pr158
contains-pr158
```

退出码 0。执行时主检出 `/home/hotjp/Work/stratix-autopilot` 的 HEAD = `c242df9f73c6544af2ce120678596f2c4c99d6f9`（`git branch --show-current` 输出为空，即 detached），和 health 报的 commit 是同一个提交。

补查（在任务 worktree 内，只读）：

```
$ git merge-base --is-ancestor 1472e839 c242df9f73c6544af2ce120678596f2c4c99d6f9 && echo "c242df9f contains 1472e839"
c242df9f contains 1472e839
$ git log -1 --format='%H%nparents: %P%nsubject: %s%nauthor-date: %ad%ncommit-date: %cd' --date=iso-strict c242df9f73c6544af2ce120678596f2c4c99d6f9
c242df9f73c6544af2ce120678596f2c4c99d6f9
parents: 1472e839fb0c63cd5a965faa331814fa350466af 6e92a29a05e4ade74e479354b30ea3be56fd8f86
subject: Merge pull request #159 from stratix-rts/autopilot/mission-capacity-precheck
author-date: 2026-12-08T21:31:54+08:00
commit-date: 2026-12-08T21:31:54+08:00
$ git log -1 --format='%H%n%s%n%ad' --date=iso-strict 1472e839
1472e839fb0c63cd5a965faa331814fa350466af
Merge pull request #158 from stratix-rts/autopilot/mission-openclaw-model-passthrough-r2
2026-12-08T21:30:51+08:00
```

时间线（毫秒时间戳按 +08:00 换算）：PR #158 合并提交 21:30:51 → 服务 `startedAt` `1796736797914` = 21:33:17 → 任务「执行开始」21:57:10 → 任务 `completed` 22:06:55。任务确实跑在含修复的服务上。health 里的 task-engine 指纹 `96c09f5c…` 与任务结果 `g2.verification` 里 worker 跑 typecheck 时打印的指纹一致。

## 2. 真实派单的结构化结果

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_result '{"task_id":"task_1796738229513_7"}'
```

退出码 0，stdout 203399 字节。下面是 `data` 的字段摘录（原样；只有 `g2.verification[]` 各项的 `cwd` / `stdout` / `stderr` 省略，`goalPrompt` 省略）：

```json
{
 "taskId": "task_1796738229513_7",
 "characterId": "character_1796736698917_1",
 "instanceId": "wsp_sandbox",
 "driver": "external:xunji",
 "status": "completed",
 "failureCode": null,
 "workspace": {
  "path": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796738229513_7/worktree",
  "branch": "autopilot/mission-gitignore-fixture-logs-r2",
  "baseCommit": "e8e279b704022d2b8f3e6fe44a3f358f32572921",
  "headCommit": "5d9b127e778b56a861333ce4eaf3e7c498678d2c",
  "wipCommit": null
 },
 "changes": {
  "files": [
   {
    "path": "reports/weak-model/mission_gitignore_fixture_logs_r2.md",
    "added": 46,
    "removed": 0
   },
   {
    "path": "reports/weak-model/release-c242df9f-verify-mission-capacity.md",
    "added": 145,
    "removed": 0
   }
  ],
  "untracked": []
 },
 "verification": {
  "command": "git diff --check",
  "exitCode": 0,
  "passed": null,
  "failed": null,
  "skipped": null,
  "logPath": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/delivery.json"
 },
 "writeScope": {
  "status": "passed",
  "allowedPaths": [
   "reports/weak-model/mission_gitignore_fixture_logs_r2.md"
  ],
  "forbiddenPaths": [
   "packages/task-engine",
   ".long-run-agent",
   "package.json",
   "package-lock.json",
   "CLAUDE.md",
   ".gitignore",
   "DEV.md",
   "src"
  ],
  "violations": [],
  "auditPath": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/delivery.json"
 },
 "postMortem": null,
 "artifacts": {
  "reportPath": null,
  "rescueDir": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7",
  "diffPath": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/workspace.diff",
  "sessionLogPath": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/session.log"
 },
 "dependsOn": [],
 "blockedBy": null,
 "segments": [],
 "evaluation": null,
 "goalTitle": ".gitignore 夹具例外 R2：补验收实跑记录与模型标识（实现已在基线）",
 "createdAt": 1796738229513,
 "startedAt": 1796738229514,
 "endedAt": 1796738815312,
 "g2": {
  "status": "passed",
  "failureCode": null,
  "baseCommit": "e8e279b704022d2b8f3e6fe44a3f358f32572921",
  "headCommit": "41566e28fa54f81e3853ad0a18db7b44f85f38c3",
  "changes": [
   "reports/weak-model/mission_gitignore_fixture_logs_r2.md"
  ],
  "verification": [
   {
    "command": "npm run typecheck && npm run typecheck:app && npm run typecheck:tests",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 30239
   },
   {
    "command": "npx jest src/architecture --runInBand",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 6618
   },
   {
    "command": "test \"$(git check-ignore -q --no-index src/app/services/cli-transport/adapters/__fixtures__/sample/x.log >/dev/null 2>&1; echo $?)\" = \"1\"",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 13
   },
   {
    "command": "test \"$(git check-ignore -q --no-index logs/x.log >/dev/null 2>&1; echo $?)\" = \"0\"",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 10
   },
   {
    "command": "npx jest",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 97893
   },
   {
    "command": "git diff --check",
    "exitCode": 0,
    "timedOut": false,
    "durationMs": 13
   }
  ],
  "auditPath": "/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/delivery.json",
  "verification_keys_of_first": [
   "command",
   "cwd",
   "exitCode",
   "timedOut",
   "durationMs",
   "stdout",
   "stderr"
  ]
 }
}
```

要点：`status` = `completed`、`failureCode` = `null`；`writeScope.status` = `passed`、`violations` = `[]`；`g2.status` = `passed`，g2 的 6 条验证命令 `exitCode` 全为 0。

## 3. worker 报告第 2 节「模型标识探针」原文

`reports/weak-model/mission_gitignore_fixture_logs_r2.md`（行号取自 `grep -n` 与 `cat -n`）：

```
33	## 2. 模型标识探针
34
35	- Current model identity（运行时上下文原文）：`Current model identity: newapi/qwen4-35b-a3b`
36	- pwd：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796738229513_7/worktree`
37	- node -v：`v23.11.1`
38	- npm -v：`10.9.2`
```

`Current model identity` 是 `newapi/qwen4-35b-a3b`，不是网关默认的 `newapi/glm-5.4`。

「已在 master」核对：

```
$ git cat-file -e origin/master:reports/weak-model/mission_gitignore_fixture_logs_r2.md && echo "r2 report: present in origin/master"
r2 report: present in origin/master
$ git rev-parse origin/master:reports/weak-model/mission_gitignore_fixture_logs_r2.md HEAD:reports/weak-model/mission_gitignore_fixture_logs_r2.md
f4f82aa7ed043a450c228f2fb007ed027016933c
f4f82aa7ed043a450c228f2fb007ed027016933c
```

该文件由 `5d9b127e` 引入、经 PR #161（合并提交 `b62a4a1d`）进 master。`5d9b127e` 与 worker 的原始提交 `41566e28`（父提交 `e8e279b7`，22:04:20）patch-id 相同（`dc5e4fe0d0584fb61fb235e8b59a6e72f4d8f447`），只是换了父提交。

## 4. registry 里负暄那一条

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_registry '{}'
```

退出码 0，stdout 8146 字节。顶层键 `ok` / `data`，`data` 下是 `agents` / `characters` / `units` / `totals`（`agents` 13、`characters` 18、`units` 18）。`data.characters[17]` 原文（`grep -n '负暄'` 在原始输出里命中第 236、365 行）：

```json
{
 "id": "character_1796736698917_1",
 "name": "负暄",
 "agent_kind": "openclaw",
 "level": 1,
 "online": true,
 "unit_id": "unit_character_1796736698917_1"
}
```

对应的 unit 条目 `data.units[17]`：`{"id":"unit_character_1796736698917_1","name":"负暄","character_id":"character_1796736698917_1","status":"idle","online":true}`。

model 当前值：**registry 不暴露 model 字段**。把整份返回值递归收集一遍，键只有 `agent_kind, agents, character_id, characters, data, id, installed, kind, level, name, ok, online, status, tier, totals, unit_id, units, version`，没有任何含 `model` 的键。

## 5. 会话日志里有没有「模型绑定未生效」step

```
$ wc -l /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/session.log
5 /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/session.log
$ grep -c '模型绑定未生效' /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796738229513_7/session.log || true
0
```

5 行事件（`sessionId` 均为 `session_task_run_1796738229515_10`）：`task_started` 21:57:09 → step「工作区已创建」21:57:10 → step「执行开始」（detail `agent=openclaw`）21:57:10 → `output_tail` 22:04:40 → `completed` 22:06:55。没有「模型绑定未生效」这条 step，符合期望。

## 6. 反例（只读历史）

`reports/weak-model/mission_gitignore_fixture_logs.md`（行号取自 `grep -n`；第 13、14 行是模型标识，第 18 行给出工作位置，证明它属于 `task_1796737205374_4`）：

```
13	- 模型标识：`newapi/glm-5.4` —— 取自运行时上下文的 Current model identity（网关路由标签），**未从上游 API 响应体回读**。
14	  ⚠ 与角色档案「绑定本地模型」的说法对不上：本次运行实际路由到的是 `newapi/glm-5.4`，请父会话知悉。
18	- 工作位置：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796737205374_4/worktree`，
```

对照：同一个角色、同一条 OpenClaw 通道，R1（`task_1796737205374_4`，21:40:05 开始、21:54:50 `failed`）自报 `newapi/glm-5.4`；R2（`task_1796738229513_7`，21:57:09 开始、22:06:55 `completed`）自报 `newapi/qwen4-35b-a3b`。

## 父会话观察（原文照抄）

2026-12-08 21:56 父会话读到该 worker 的 spawn 命令为 `openclaw agent --model newapi/qwen4-35b-a3b --session-id 97419a44-912b-4cf4-8d45-580f257d7f3c …`（`--model` 在 `--session-id` 之前、`--message` 之前）。

本单对这段话能旁证的和对不上的：

- 旁证：会话日志的「执行开始」step 是 `agent=openclaw`；任务结果的 `characterId` = `character_1796736698917_1`（负暄，registry 里 `agent_kind: openclaw`）。
- 对不上：父会话写 21:56，Stratix 记录的任务 `createdAt` 是 `1796738229513` = 21:57:09+08:00、「执行开始」是 21:57:10+08:00，差约 70 秒。本单解释不了，请父会话核对取时来源。
- 复核不了：`97419a44-912b-4cf4-8d45-580f257d7f3c` 在 `delivery.json`、`session.log` 里都是 0 命中（Stratix 侧会话 id 是另一套 `session_task_run_1796738229515_10`），spawn 命令本身只有父会话看得到。

## 偏差与观察

1. **服务 commit 不是派单写的 `b62a4a1d`。** health 报的 `c242df9f` 是 PR #159 的合并提交，它的第一父提交就是 PR #158 的 `1472e839`，所以「含该修复」成立。但 `c242df9f` 是 `b62a4a1d` 的祖先，服务比派单写的 master 少 5 个提交：

   ```
   $ git log --format='%h %cd %s' --date=format:'%H:%M:%S' c242df9f73c6544af2ce120678596f2c4c99d6f9..b62a4a1df1cd7fbedfde5e263d5cf428b61f0cab
   b62a4a1d 22:11:57 Merge pull request #161 from stratix-rts/autopilot/mission-gitignore-fixture-logs-r2
   5d9b127e 22:07:18 docs(reports): gitignore 夹具例外 R2 验收实跑记录与模型标识（mission_1796618059913_144）
   12226cb0 22:07:18 chore(repo): .gitignore 不再吞掉 __fixtures__/ 下的 .log 夹具（mission_1796618059913_144）
   0913e5b9 21:54:22 Merge pull request #160 from stratix-rts/autopilot/release-c242df9f-verify-mission-capacity
   5b90fdbd 21:39:27 docs(reports): 发版验收 · 建单容量守门在世界态满 100 条仍可经 MCP 建单真机实跑（mission_1796734848942_9）
   $ git diff --stat c242df9f73c6544af2ce120678596f2c4c99d6f9 b62a4a1df1cd7fbedfde5e263d5cf428b61f0cab
    .gitignore                                         |   2 +
    DEV.md                                             |   4 +
    .../weak-model/mission_gitignore_fixture_logs.md   | 108 +++++++++++++++
    .../mission_gitignore_fixture_logs_r2.md           |  46 +++++++
    .../release-c242df9f-verify-mission-capacity.md    | 145 +++++++++++++++++++++
    .../__tests__/repo-ignore-rules.test.ts            |  46 +++++++
    6 files changed, 351 insertions(+)
   ```

   这 6 个文件里没有 `src/app/services/cli-transport` 或 `packages/task-engine` 的改动，不影响透传修复本身。本单按合同没有重启服务；要不要把服务换到 `b62a4a1d` 由父会话定。
2. **`changes.files` 有 2 个文件，`writeScope.allowedPaths` 只有 1 个。** 多出的 `reports/weak-model/release-c242df9f-verify-mission-capacity.md`（+145）不是这个 worker 写的，它是 master 侧提交 `5b90fdbd`（mission_1796734848942_9，21:39:27）新增的。`git diff --stat e8e279b7 5d9b127e` 恰好就是这 2 个文件（46 + 145 = 191 行），说明 `changes.files` 的口径是 `baseCommit..headCommit` 两点差分；而 `headCommit` `5d9b127e` 是 worker 提交 `41566e28` 换父到 `12226cb0` 之后的版本，中间夹着 master 自己的前进，基线漂移就被算成了 worker 的改动。worker 自己的提交只有 1 个文件（`git show --stat 41566e28`：46 行），`g2.changes` 与 writeScope 判的也是这 1 个，门禁结论没受影响。`changes` 要不要只算 worker 自己的提交是产品口径问题，留父会话判断；本单禁止建任务，未立单。
3. **第 5 条满足期望，但没有区分力。** 反例 `task_1796737205374_4` 的 `session.log` 同样是 5 行事件（以 `failed` 21:54:50 收尾），里面 `grep -c '模型绑定未生效'` 也是 0，连 `grep -ciE 'model|绑定'` 也是 0——绑定真丢了的那一次也没有这条 step。所以第 5 条只能说明「日志里没有这条 step」，不能单独当透传生效的证据；有区分力的是第 3 条与第 6 条的自报标识对照。
4. **父会话观察的时间差约 70 秒。** 见「父会话观察」。
5. **`driver` 是 `external:xunji`。** 按 `src/hud/panels/copilot-toolbar-model.ts:30` 的注释，driver 是去掉 `external:` 前缀后的名字，即外部驱动名 `xunji`（OpenClaw 网关的 agent 名），不是角色名；角色归属看 `characterId`。
6. **`verification` 的 `passed` / `failed` / `skipped` 都是 `null`**，只有 `command: "git diff --check"` 与 `exitCode: 0`。

## 未验证项

- 负暄的 `model` 当前值：registry 不暴露 model 字段，没读到。「绑定生效」的依据是 worker 自报的运行时上下文标识（第 3 条）加父会话观察到的 spawn 命令，不是上游 API 响应体回读。
- 父会话观察的 spawn 命令：本侧产物复核不了（见「父会话观察」）。

## 声明

本单未改任何源码、测试、文档，只新增本报告一个文件；未 push、未开 PR、未 merge、未 rebase、未 amend；未创建角色、未派任务、未重启服务；MCP 只调了 `stratix_task_result` 与 `stratix_registry` 两个只读工具；其它目录只读。

敬礼。
