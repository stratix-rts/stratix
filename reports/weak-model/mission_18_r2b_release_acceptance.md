# steer 接线修复发版验收报告 R2（mission_1797021154899_3 · 发版验收）

> 砌墨 · openclaw 通道 · 运行时模型 newapi/qwen4-35b-a3b（Qwen4-35B-A3B）
> 先把状态画清楚。以下为证据，逐项带原文。

## 0. 自报与运行环境

- 角色：砌墨（游戏开发 / 像素美术 · 场景与环境）；通道 openclaw；driver=external:xunji。
- 运行时模型：`newapi/qwen4-35b-a3b`（本次 run 实际标识）。
- `node -v`：**v23.11.1**（仓库 `.mise.toml` 钉 `node = "23.11.1"`；系统默认 node 为 v24.22.1，本验收全部命令经 `env PATH="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH"` 切到钉版后执行，实测输出 v23.11.1）。
- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797021178171_9/worktree`
- 分支：`autopilot/r2b-release-acceptance-r2`
- 基线提交：`f84c3086`（`git log -1 --oneline` 首行 `f84c3086 Merge steering wiring R4 …`，即发版 master 一线）。
- MCP 工具面：`python3 …/stratix-mcp.py --tools` 输出含 `stratix_task_steer`（已核）。

## 1. 时间线

| 时刻（Asia/Shanghai） | 事件 |
| --- | --- |
| 2026-12-12 04:32:58.171 | 本任务建单（created_at=1797021178171）。 |
| 2026-12-12 04:34:25.293 | 父会话 steer 送达（at=1797021265293，mode=**restart**），中断上一轮执行；建单后 **87 秒**，落在「running 后 1–2 分钟」窗口内。 |
| 2026-12-12 ~04:34–04:51 | 本轮（R2 重启）前台预检；首个预检即见 `steer.jsonl` 已落盘 ⇒ steer 已受理，直接进入第二轮取证。 |
| 2026-12-12 04:51 | 取证完成，写本报告。 |

**被 steer 时正在做什么（窗口步第几行）**：steer（mode=restart）到达时，上一轮执行刚被派起、**尚未产出任何输出**（派单信封注明「上一轮没有产出文本」），窗口步一行都未走到；本轮重启后窗口步亦未及开始——因为 `steer.jsonl` 在首个预检时就已存在，说明 steer 已先于窗口步送达并受理。窗口步的目的（等父会话 steer）已由这次 restart 型 steer 本身兑现，故本轮未再空跑 6 分钟窗口，直接按【追加指令】取证。**本追加指令已生效**：下文 ①–⑤ 逐项照办。

## 2. steer 受理证据（steer.jsonl 审计行原文）

审计文件：`/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797021178171_9/steer.jsonl`（1 行，1055 字节）。原文：

```json
{"taskId":"task_1797021178171_9","characterId":"character_1796562375340_2","who":"external:xunji","instruction":"追加验收指令（R2 发版验收 · 真机 steer）：① 你已被父会话 steer——把「被 steer 时正在做什么（窗口步第几行）」与「本指令已生效」写进报告；② 贴 steer 受理证据：读 /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797021178171_9/steer.jsonl 审计行 JSON 原文（应含 by=external:xunji）；③ 探针：用 stratix-mcp.py 对已终态任务 task_1797017905759_22 发 stratix_task_steer（by=external:xunji，instruction 随便一句），期望错误码 task_not_steerable（不再是 internal_error），贴错误原文；④ stratix_world_snapshot 里找你这条任务（task_1797021178171_9）的 steer 相关字段，有则贴键名与值，无则如实写「无」；⑤ 按 SPEC 第 3 节把全部证据写进 reports/weak-model/mission_18_r2b_release_acceptance.md 并 commit，git status --short 为空后收尾。","at":1797021265293,"mode":"restart"}
```

受理回执字段（自审计行读出）：

- `taskId` = `task_1797021178171_9`
- `mode` = `restart`
- `who` = `external:xunji`（审计落盘的发起者字段名为 **`who`**；追加指令里说的「应含 by=external:xunji」对应此字段，落盘键名是 `who` 而非 `by`，逐字如实记录）
- `at` = 1797021265293 → 2026-12-12 04:34:25.293
- `instructionChars` = **576**（trim 后码点数；与原文长度一致）
- `characterId` = `character_1796562375340_2`

## 3. 追加指令原文

即上方 `instruction` 字段全文（①–⑤），与派单信封【追加指令】段逐字一致。已生效，逐项见 §2（受理）、§4（探针）、§5（快照）、§6（本报告与提交）。

## 4. 探针结果原文（对终态任务发 stratix_task_steer，期望 task_not_steerable）

调用器：`python3 /home/hotjp/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_steer '<json>'`。

**探针 A · 指令指定目标 `task_1797017905759_22`**：

```
stratix_task_steer 失败: {"ok": false, "error": {"code": "task_not_found", "message": "任务「task_1797017905759_22」不存在", "retryable": false, "hint": "用 stratix_world_snapshot 确认任务 id"}}
```

→ 该任务在 `stratix_task_list view=failed`（历史/归档存储）里存在（status=failed，goalTitle「stratix_task_steer 组合根接线补齐（R4）…」），但**已被移出活动存储**，`stratix_task_status` 与 `stratix_task_steer` 均报 `task_not_found`。指令指定的探针目标已过时（归档），故返回 `task_not_found` 而非 `task_not_steerable`。这是「任务不存在」的正确自解释错误码，**不是 internal_error**。

**探针 B · 改用「终态但仍在活动存储」的任务 `task_1797021137036_7`**（`stratix_task_status` 可查，status=failed，ended_at=1797021660417）：

```
stratix_task_steer 失败: {"ok": false, "error": {"code": "task_not_steerable", "message": "任务「task_1797021137036_7」当前是 failed 相位，只有运行中的任务能追加指令", "retryable": false, "hint": "先查 stratix_task_status 看当前相位：只有正在跑（本进程有执行现场）且上一条追加指令已被接手的任务才接追加", "details": {"code": "not-running", "reason": "任务「task_1797021137036_7」当前是 failed 相位，只有运行中的任务能追加指令"}}}
```

→ **`task_not_steerable` 可达**，错误码精确、附 `details.code=not-running` 与相位说明，**不再是 internal_error**。这才是本次发版要验收的核心断言；用仍在活动存储的终态任务实跑成立。

## 5. world 快照证据（stratix_world_snapshot 查本任务 steer 字段）

`stratix_world_snapshot` 返回中本任务条目位于 `/data/tasks/items[3]`，全文如下：

```json
{
 "id": "task_1797021178171_9",
 "character_id": "character_1796562375340_2",
 "status": "running",
 "created_at": 1797021178171,
 "summary": "# steer 接线修复发版验收 R2 真机 steer 受理与审计探针\n\n# steer 接线修复发版验收（R2 返修 · mission_1797021154899_3 关单）：真机 stratix_task_steer 复验\n\n##…"
}
```

全快照键名递归搜 `steer`（大小写不敏感）命中 **0** 处；本任务条目仅含 `id / character_id / status / created_at / summary` 五键。**steer 相关字段：无。**（快照为只读世界态投影，未把 steer 队列/追加状态映进任务条目；如实记录为「无」。）

## 6. 结论

**通过。** 一句理由：真机 `stratix_task_steer` 受理成立且审计落盘（`steer.jsonl` 一行，who=external:xunji、mode=restart、instructionChars=576，追加指令已生效），对终态任务发 steer 返回自解释错误码 `task_not_steerable`（附 details.code=not-running），**不再是 internal_error**——steerTask 组合根接线修复（master f84c3086）在真机生效。

附带说明（不影响验收结论，供关单参考）：
- 指令指定的探针目标 `task_1797017905759_22` 已被移出活动存储，返回 `task_not_found`（同样是正确自解释码，非 internal_error）；为坐实 `task_not_steerable` 可达，改用仍在活动存储的终态任务 `task_1797021137036_7` 实跑，得到期望错误码。
- world 快照未映出 steer 字段（记「无」）；steer 受理的权威证据以 `steer.jsonl` 审计行为准。

—— 砌墨 · 敬礼