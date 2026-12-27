# 发版验收 · 角色级模型绑定落库（mission_1796737326195_6）· master 1363a9c3 真机实跑

- 通道 openclaw ｜ 角色 筑衡 ｜ 第 1 轮（返修 0 轮）｜ 一次通过率：待父会话复核
- 任务号 `task_1796753967706_6`：取自派单信封「任务工作区」段与 worktree 目录名。世界态快照顶层只有 `version / savedAt / missions / characters`，里面 `task_1796753967706_6` 计数 0，任务号没能从快照核实。
- 编组任务 `mission_1796737326195_6`：派单文本、S1 提交标题、世界态快照三处一致。
- 模型标识：`newapi/glm-5.4`（本回合运行时上下文 Current model identity）。
- 运行时：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置）。本单只读取证、写报告，没有跑 npm script / jest。
- 取证时间窗：`2026-12-08T18:19:40Z` – `2026-12-08T18:29:06Z`（本机 `date -u`；本地时间 12-09 02:19 起，Asia/Shanghai）。
- 写范围：只有本文件。没有创建角色、没有派任务、没有改任何角色的模型绑定；没有碰 7523 / 7524 / 53317。

## 0. 开工现场（worktree 内实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753967706_6/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-1363a9c3-verify-model-persist
$ git rev-parse HEAD
1363a9c327f4ebcf98b3230a9c189a7f014916f3
$ git status --short
（空）
```

基线漂移：`git rev-parse --short origin/master` → `1363a9c3`；`git log --oneline 1363a9c3..origin/master` → 空（本地引用，按规矩没有 fetch）。

## 1. 服务版本

```
$ date -u +"%Y-%m-%dT%H:%M:%SZ"
2026-12-08T18:20:00Z
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796754000144,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"1363a9c327f4ebcf98b3230a9c189a7f014916f3","startedAt":1796753720780,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 635bc279756ad3683c64af5a0b00503283e10d15 HEAD && echo contains-s1
contains-s1
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 601396a581ede46a4616df8cec84d703b3e543bc HEAD && echo contains-s2
contains-s2
```

（curl HTTP 200，响应 686 字节。）

- `health.commit` = `1363a9c327f4ebcf98b3230a9c189a7f014916f3`，以 `1363a9c3` 开头。**PASS**
- 主检出 `/home/hotjp/Work/stratix-autopilot` HEAD = `1363a9c327f4ebcf98b3230a9c189a7f014916f3`（detached），含 S1 `635bc279`、S2 `601396a5`。**PASS**

## 2. 修复在运行实例里

```
$ grep -n "updateModel: (characterId, model)" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/stratix-service.ts
420:        updateModel: (characterId, model) => {
$ grep -n "character.model ? { model: character.model }" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/world-snapshot.ts
141:      ...(character.model ? { model: character.model } : {}),
$ grep -n "TARGET_SCHEMA_VERSION = " /home/hotjp/Work/stratix-autopilot/src/stratix-database/StratixDatabase.ts
137:const TARGET_SCHEMA_VERSION = 18;
```

- 写穿包装层：`stratix-service.ts:420`。**PASS**
- 快照带 model：`world-snapshot.ts:141`。**PASS**
- schema 版本：`StratixDatabase.ts:137` → `18`。**PASS**

补充：这三个文件与主检出 HEAD 逐字节一致（`git -C /home/hotjp/Work/stratix-autopilot diff --quiet HEAD -- <三个文件>` 退出码 0）。主检出 `git status --short` 另有 4 条，我没有逐条看。监听 7724 的进程 cwd 就是这个检出，运行库里 `schema_version` 已有 `(18, 1796753671326)` 一行（均见第 6 节）。

## 3. 父会话实测（原文整段）

来源：`/home/hotjp/Work/stratix-autopilot-data/release-verification/model-persist-1363a9c3-evidence.md`（只读；mtime 2026-12-09 02:19:19 +0800；103 行、6011 字节；sha256 `b7f760c871876b0af6ebb44caf19bbffef78dc3747616e5d4be5d16b9bf82867`）。下面的代码块由 `cat` 逐字节拼入，拼完按 sha256 对过账。小节编号 ①–⑤ 是原文件的。

````
# 父会话真机实测证据 · 角色级模型绑定落库（mission_1796737326195_6）

- 实例：自动驾驶专用服务，master `1363a9c327f4ebcf98b3230a9c189a7f014916f3`（含 #168：S1 `635bc279` + S2 `601396a5`）。两次重启都用 `scripts/stratix-autopilot-restart.sh 1363a9c3…`，重启前确认在途任务 0、53317 无局域网客户端；重启前已用 sqlite backup API 备份库（`stratix-autopilot-data/backups/stratix-pre-v18-20261209-015054.sqlite`，integrity ok，schema_version 最高 17）。
- 取证脚本：`~/.openclaw/workspace/tmp/verify-model-persist.sh read|bind`（查库走 `file:…?mode=ro`，只读；写只经 MCP `stratix_character_edit`）。

## ① 重启前（旧实例 master 1196bb9c，schema v17）
```
## [pre-restart] 2026-12-08T17:45:23Z
schema_version [(0, 1796382362424), (17, 1796382362437)]
characters columns: [..., 'instance_id', 'role_id']   # 没有 model 列
model column: []
character_1796736698917_1 ERR no such column: model
snapshot[character_1796736698917_1]: <no model key>   # 负暄 00:58 重绑过，快照里没有
```

## ② 第一次重启后（新实例，schema 迁移到 v18；这是修复上线后的第一次开机）
```
## [after-restart-1] 2026-12-08T18:14:37Z
health.commit=1363a9c327f4ebcf98b3230a9c189a7f014916f3
schema_version [(0, 1796382362424), (17, 1796382362437), (18, 1796753671326)]
model column: [('model', 'TEXT')]
character_1796736698917_1 [('character_1796736698917_1', '负暄', None)]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```
（负暄在 00:58 被重绑过一次，但那次绑定活在**旧实例**的内存里 —— 这次开机是旧行为的最后一次：绑定没带过来。下面的绑定才是新实例上的。）

## ③ 经 MCP 绑定 / 改绑 / 解绑（负暄 ← newapi/qwen4-35b-a3b；问初 ← newapi/glm-5.4 再解绑）
```
## bind 2026-12-08T18:14:41Z
负暄 bind: {"character_id": "character_1796736698917_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796736698917_1", "name": "负暄", "persona": "你是负暄，Stratix 的基础活 worker（OpenCl
问初 bind: {"character_id": "character_1796696204478_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796696204478_1", "name": "问初", "persona": "角色定位：问初，需求守门人。使命：守住「原始需求」这道门——开
问初 unbind: {"character_id": "character_1796696204478_1", "changed": ["model"], "unchanged": [], "character": {"id": "character_1796696204478_1", "name": "问初", "persona": "角色定位：问初，需求守门人。使命：守住「原始需求」这道门—
```

绑定后**立刻**查库（同一秒内）
```
## [after-bind] 2026-12-08T18:14:41Z
character_1796736698917_1 [('character_1796736698917_1', '负暄', None)]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```

解绑后**立刻**查库（同一秒内）
```
## [after-unbind] 2026-12-08T18:14:41Z
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', 'newapi/glm-5.4')]
snapshot[character_1796736698917_1]: <no model key>
snapshot[character_1796696204478_1]: <no model key>
```

静置 3 秒后再查
```
## [after-settle]
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
snapshot[character_1796696204478_1]: <no model key>
```

读数解释：命令返回的同一秒内查库看到的还是旧值，约 1–3 秒后才是新值 —— 这是既有的「写穿落库有约 105ms 以上滞后」（板上 P2 `mission_1796725720792_5`，PR #150 验收遗留），不是本单引入；本单验收的是「绑定 / 解绑最终落库」与「重启后还在」。

## ④ 第二次重启后（同一提交 1363a9c3）
```
## [after-restart-2] 2026-12-08T18:15:26Z
health.commit=1363a9c327f4ebcf98b3230a9c189a7f014916f3
schema tables: ['schema_version']
schema_version [(0, 1796382362424), (17, 1796382362437), (18, 1796753671326)]
characters columns: ['id', 'name', 'kind', 'persona', 'level', 'exp', 'appearance', 'body_type', 'skin_id', 'external_session_id', 'context_enabled', 'created_at', 'updated_at', 'instance_id', 'role_id', 'model']
model column: [('model', 'TEXT')]
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
snapshot[character_1796696204478_1]: <no model key>
```

## ⑤ 重启后派给负暄的探针任务：模型绑定真的随 spawn 生效
```
task task_1796753736884_1 status completed
workspace.path None
branch autopilot/probe-workspace-and-model head None
```
worker 报告原文（`reports/weak-model/probe-workspace-and-model.md`，提交 `50924661`）里「模型标识」一节：
```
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

说明：`openclaw` CLI 会改写进程标题（`ps` 与 /proc/<pid>/cmdline 都只剩 `openclaw`），spawn 命令行里的 `--model` 在进程侧读不到；这里的证据是 worker 在**该次运行**的运行时上下文里读到的 Current model identity = `newapi/qwen4-35b-a3b`，而本机 OpenClaw 网关的默认模型是 `newapi/glm-5.4` —— 不带模型覆盖不可能得到这个值。
````

## 4. 编组任务验收口径与逐条判定

口径取自世界态快照 `missions[id=mission_1796737326195_6].brief`（只读导出），原文：

```text
要求：① characters 增 model 列（迁移到新 schema 版本，老行 NULL），建档 / 改绑 / 解绑都落库，「命令返回即落库」口径（PR #150）一并覆盖；② 载入时恢复；③ 重启后绑定仍在（真机证据）。
验收（只摘真机一句）：真机：专用实例绑一个模型 → 重启服务 → 派一条任务，spawn 命令带 --model 且 worker 自报模型一致。
```

按派单四条判。拆到子项是因为父会话证据在各子项上成色不同。文件里缺的写「真机未验证」，没有替它补。

| # | 条款 | 证据位置 | 判定 | 依据 |
|---|---|---|---|---|
| ①a | 绑模型后库行有值（最终） | ③ `[after-settle]`、④ | **PASS** | 负暄库行 `newapi/qwen4-35b-a3b`；重启后同值；本通道 2026-12-08T18:29:06Z 复核同值 |
| ①b | 绑模型后库行**立即**有值（命令返回后同秒） | ③ `[after-bind]` `[after-unbind]` | **FAIL** | 18:14:41Z 同秒读数两条都是 `None`；解绑后同秒问初仍是 `newapi/glm-5.4`；约 3 秒后才一致 |
| ②a | 解绑写库，落 NULL | ③ `[after-settle]`、④ | **PASS** | 问初 `None`（此前读到 `newapi/glm-5.4`）；重启后仍 `None` |
| ②b | 改绑写库（已有绑定换成另一个模型） | 无 | **真机未验证** | 文件里新实例上只有「未绑定 → 绑定」「绑定 → 解绑」两种操作；小节标题写了「改绑」，没有对应操作记录 |
| ③a | 重启后库行还在 | ④ `[after-restart-2]` | **PASS** | 18:15:26Z 负暄库行 `newapi/qwen4-35b-a3b` |
| ③b | 重启后快照还在 | ④ `[after-restart-2]` | **PASS** | `snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b` |
| ③c | 探针任务 spawn 命令行带 `--model <绑定值>` | ⑤ | **真机未验证** | 文件明说进程标题被改写、命令行读不到，全文没有命令行原文；替代证据是 worker 自报 |
| ③d | worker 自报模型一致（验收原文的后半句） | ⑤ | **PASS** | 提交 `50924661` 报告第 33–38 行：Current model identity = `newapi/qwen4-35b-a3b`。这是自报 |
| ④ | 没绑定的角色重启后仍是未绑定 | ④ `[after-restart-2]` | **PASS** | 问初库行 `None`、快照 `<no model key>`；本通道 2026-12-08T18:29:06Z 复核相同 |

**总判：FAIL（严格口径，未全绿）。** 1 条 FAIL（①b），2 条真机未验证（②b、③c），其余 PASS。

派单点名的三类 FAIL 条件（health.commit 不对、三处源码找不到、重启后绑定不在）都没有出现。「绑定落库 + 重启后还在」在库行、快照两层成立，本单没有发现 1363a9c3 引入的回归。是否带着已知的写穿滞后放行，由父会话裁决。

### 4.1 ①b 为什么判 FAIL

- 编组任务要求①原文把「命令返回即落库」口径写进了本单范围。真机上命令返回后的同秒读数是旧值。
- 这不是读法造成的假象：取证脚本查库走 `file:…?mode=ro` 只读连接（已读脚本源码确认），不是 P2 任务里怀疑的「复制主库文件读不到 WAL」。这一句是我的判读，根因归 P2。
- 板上已有 P2 `mission_1796725720792_5`（phase `pending`），标题 `角色写穿「命令返回即落库」真机不成立：105ms 滞后是 WAL 可见性还是真异步（PR #150 验收遗留）`，需求原文记录同一滞后在 PR #152 发版验收时就已存在。父会话「不是本单引入」与板面记录一致；本通道没有旧版本对照读数，无法独立验证。
- 滞后量级：`[after-bind]` 与 `[after-unbind]` 两次读数都在 18:14:41Z，后一次已能看到两条绑定，绑定在 1 秒内可见。解绑在 `[after-settle]` 可见；这一段原文件没带时间戳，「静置 3 秒」是父会话的叙述。

### 4.2 不计 FAIL、但要让父会话看见的两点

- 第一次重启（② `[after-restart-1]`）后负暄是 `None`：升级前活在旧实例内存里的绑定没带过来。`reports/weak-model/mission_character_model_persist_s2.md:11` 与 `:14` 事先写明「升级后第一次重启不救回旧绑定，第二次重启才是对本单的验证」，父会话也是按「重启 → 绑 → 再重启」取的证，所以 ③ 只对第二次重启判。
- 编组任务要求①还列了「建档」带 model 落库。派单四条没列，证据文件里也没有（本单禁建角色）→ **真机未验证**。

## 5. 偏差

1. **①「立即」不成立**：见 4.1。本单唯一的 FAIL。
2. **③c 没有命令行原文**：证据 ⑤ 用 worker 自报模型替代了 spawn 命令行。验收原文是「spawn 命令带 --model 且 worker 自报模型一致」两句并列，前半句目前没有直接证据。
3. **证据 ③ 小节标题写了「改绑」但没有改绑操作**：负暄、问初在新实例上都是从 `None` 起步。
4. **派单通用段的 worktree 查法与本单不符**：`git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-1363a9c3-verify-drawer` 会命中别的任务（`task_1796753778563_3`）。我按「任务工作区」段给的绝对路径进目录，用 `git -C /home/hotjp/Work/stratix worktree list | grep 1363a9c3` 核对分支名是 `autopilot/release-1363a9c3-verify-model-persist`。
5. **流程瑕疵（我的）**：读 `stratix-worker-dispatch` 技能的调用与第一条命令同批并行发出，技能第 1 条要求读完再敲命令。那条命令已显式 `cd` 到任务 worktree，没有在默认目录跑 `git status`，结果不受影响。如实记下。
6. **临时文件撞名（派单模板的问题，顺便报给父会话）**：派单让本通道任务把长输出写到 `/tmp/reldrw_<序号>.log`，并行的另一条任务在本地 02:23:32 覆盖了我的 `/tmp/reldrw_3.log`，18:22:35Z 那次只读复核的原始输出因此丢了。第 6 节贴的是重跑的一次；我的临时文件已改名 `/tmp/reldrw_t1796753967706_6_*`。建议模板里的临时文件名带任务号。

## 6. 本通道只读复核（不替代父会话证据，不改变第 4 节判定）

取证脚本是 `~/.openclaw/workspace/tmp/verify-model-persist.sh`（sha256 `97aedbc62649da3995a4d5bde820f00da6865cc85b2866fd117c250006bef113`）。我先读了源码，确认 `read` 模式只有 curl GET /health、`mode=ro` 查库、读快照 JSON，然后只跑了 `read` 模式；`bind` 模式会经 MCP 写，没跑。

```
$ bash ~/.openclaw/workspace/tmp/verify-model-persist.sh read recheck-by-task_1796753967706_6
## [recheck-by-task_1796753967706_6] 2026-12-08T18:29:06Z
health.commit=1363a9c327f4ebcf98b3230a9c189a7f014916f3
schema tables: ['schema_version']
schema_version [(0, 1796382362424), (17, 1796382362437), (18, 1796753671326)]
characters columns: ['id', 'name', 'kind', 'persona', 'level', 'exp', 'appearance', 'body_type', 'skin_id', 'external_session_id', 'context_enabled', 'created_at', 'updated_at', 'instance_id', 'role_id', 'model']
model column: [('model', 'TEXT')]
character_1796736698917_1 [('character_1796736698917_1', '负暄', 'newapi/qwen4-35b-a3b')]
character_1796696204478_1 [('character_1796696204478_1', '问初', None)]
snapshot[character_1796736698917_1]: newapi/qwen4-35b-a3b
snapshot[character_1796696204478_1]: <no model key>
```

- 2026-12-08T18:29:06Z（第二次重启后约 14 分钟、探针任务跑完之后）：负暄库行与快照仍是 `newapi/qwen4-35b-a3b`，问初仍是 `None` / `<no model key>`。
- 监听 7724 的进程：pid 2487645，cwd `/home/hotjp/Work/stratix-autopilot`，`ps lstart` 为本地 02:15:19，`health.startedAt` = 1796753720780 → `2026-12-08T18:15:20Z`，两者吻合；cgroup 在 `stratix-autopilot.service`。
- 探针报告提交 `50924661`：`git cat-file -t` = `commit`，标题「docs(probe): 记录任务工作区与模型标识探针读数 (task_1796753736884_1)」，时间 2026-12-09 02:18:06 +0800，只在分支 `autopilot/probe-workspace-and-model` 上，不是 `1363a9c3` / `origin/master` 的祖先。`git show 50924661:reports/weak-model/probe-workspace-and-model.md` 的第 33–38 行确有 `newapi/qwen4-35b-a3b`。
- 找 spawn 命令行原文，两处都没有：`journalctl --user -u stratix-autopilot.service`（本地 02:15:00–02:18:30，163 行）里 `--model` 0 行、`qwen4-35b-a3b` 0 行；探针任务的 `task-workspaces/task_1796753736884_1/execution/` 下只有空的 `logs/`、`data/`。journal 末行是 `[task-service] 任务工作区 autopilot/probe-workspace-and-model：commit 50924661…`，能佐证探针任务在这个实例上跑过，不含命令行。
- 本通道自己的进程链在 OpenClaw 网关进程树下，没有 `openclaw agent` 进程可读，不构成「未绑定角色不带 --model」的对照。

## 7. 本单未验证清单

- ②b 改绑（A → B）写库、建档带 model 落库：真机未做。
- ③c spawn 命令行 `--model`：没有直接证据。
- 「命令返回即落库」滞后的根因：归 P2 `mission_1796725720792_5`，本单没查。
- 全量 jest / 三向 typecheck：没重跑。
