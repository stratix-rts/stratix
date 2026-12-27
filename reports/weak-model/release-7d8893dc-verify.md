# 发版验收 · master 7d8893dc：角色运行期写穿 + 审批绑定 commit

- 任务：`task_1796724926237_4`（mission_1796722471421_4 · P1 · R2 返修收尾）
- worker：砌墨（openclaw）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796724926237_4/worktree`
- 分支：`autopilot/release-7d8893dc-verify-r3`（基线 HEAD `7d8893dc`，写范围仅两份报告，未动源码 / 测试 / 文档）
- 环境：`node -v` = `v24.22.1`；`npm -v` = `11.19.1`；`sqlite3 --version` = `3.54.0 2026-10-09`；验收时刻 `date -u` = `2026-12-08T10:27:05Z`（真机操作集中在 `2026-12-08T10:25:43Z`–`10:26:30Z`）

## 结论一览

| # | 验收项 | 结论 |
|---|---|---|
| 1 | 服务版本 = 7d8893dc | **PASS** |
| 2 | 工具面完整 | **PASS** |
| 3-① | `stratix_character_create` 新建探针成功 | **PASS** |
| 3-② | **命令返回时库已落**（`characters` 行存在） | **FAIL**（严格口径）；最终一致 PASS |
| 3-③ | `stratix_character_edit` 改名写穿 | **FAIL**（严格口径：返回即刻为旧名）；1 秒后 PASS |
| 3-④ | `stratix_character_delete` 删除写穿 | **FAIL**（严格口径：返回即刻仍 1 行）；1 秒后 PASS |
| 4 | 审批绑定 commit | **真机未验证，仅由测试覆盖**（本实例无在跑的自循环任务） |

探针角色：3 个全部删除，库内残留 0 行、名册残留 0 条（见「清理」一节）。

---

## 1. 服务版本 — PASS

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796725511525,"mode":"standalone",
 "services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},
 "commit":"7d8893dca9ec6dc450dfe82e269111ab05d9050f",
 "startedAt":1796724843869,
 "build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,
   "sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966",
   "distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966",
   "packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine",
   "detail":"dist 指纹与源码指纹一致：96c09f5c..."}}}

$ git -C /home/hotjp/Work/stratix-autopilot log --oneline -1
7d8893dc Merge pull request #151 from stratix-rts/autopilot/mission-229-approval-commit-r2
```

`health.commit` = `7d8893dca9ec6dc450dfe82e269111ab05d9050f`，与主检出 `7d8893dc` 同号；task-engine dist 指纹与源码指纹一致（`fresh: true`）。

## 2. 工具面 — PASS

```
$ python3 /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py status
# MCP: http://127.0.0.1:7724/mcp
可用工具: stratix_world_snapshot, stratix_driver_status, stratix_driver_claim, stratix_task_assign,
stratix_task_status, stratix_task_result, stratix_task_list, stratix_task_wait, stratix_task_cancel,
stratix_mission_create, stratix_mission_decompose, stratix_mission_status, stratix_mission_checkpoint,
stratix_mission_confirm, stratix_mission_cancel, stratix_mission_complete, stratix_chat_send,
stratix_mission_ready, stratix_copilot_status, stratix_registry, stratix_session_list, stratix_session_get,
stratix_session_interrupt, stratix_session_resume, stratix_session_fork, stratix_character_create,
stratix_character_delete, stratix_character_edit, stratix_context_get, stratix_context_append,
stratix_context_compact
[
  { "instance_id": "wsp_sandbox", "driver": "external:xunji", "updated_at": 1796504337400, "external": true }
]
```

正常返回；`stratix_mission_complete` / `stratix_mission_cancel` / `stratix_character_create` 等均在列。`tools/list` 实测 `TOOL_COUNT 31`，与状态里列出的 31 件一致。

## 3. 角色运行期写穿（真机）— 严格口径 FAIL，最终一致 PASS

工具入参按 `tools/list` 的 `inputSchema` 取（`name` ≤ 24 码点；`create` 必填 `name`；`edit` / `delete` 必填 `character_id`）。
库只读副本：`cp /home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite /tmp/...`（原库不打开；该目录下实测只有 `stratix.db.sqlite`，无 `-wal` / `-shm` 伴生文件）。

### ① create — PASS

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_character_create \
    '{"name":"release-7d8893dc","archetype":"openclaw","persona":"发版验收探针角色，验证完即删。"}'
{ "ok": true, "data": { "character_id": "character_1796725543327_1",
  "unit_id": "unit_character_1796725543327_1",
  "character": { "id": "character_1796725543327_1", "name": "release-7d8893dc",
    "level": 1, "experience": 0, "agent_kind": "openclaw", "skin_id": "default",
    "external_session_id": null, "appearance": null, "context_enabled": null, "model": null } } }
```

### ② 「命令返回时库已落」— **FAIL（严格口径）**

命令返回后**立刻**复制主库再查，`characters` 表里**没有这一行**：

```
$ date -u +"%Y-%m-%dT%H:%M:%SZ"                       # create 之前
2026-12-08T10:25:43Z
$ python3 ... stratix_character_create ...             # 返回 character_1796725543327_1
$ cp .../stratix.db.sqlite /tmp/probe-after-create.sqlite
$ sqlite3 -header -column /tmp/probe-after-create.sqlite \
    "select id,name,kind,level,exp,skin_id,context_enabled,instance_id,role_id,created_at,updated_at
     from characters where name like 'release-7d8893dc%';"
id  name  kind  level  exp  skin_id  context_enabled  instance_id  role_id  created_at  updated_at
--  ----  ----  -----  ---  -------  ---------------  -----------  -------  ----------  ----------
$ sqlite3 /tmp/probe-after-create.sqlite "select count(*) from characters where name like 'release-7d8893dc%';"
0
```

8 秒后重新复制，行**已在**，且 `instance_id` 与当前副本一致：

```
$ cp .../stratix.db.sqlite /tmp/probe2.sqlite
$ sqlite3 /tmp/probe2.sqlite "select count(*) from characters where name like 'release-7d8893dc%';"
1
$ sqlite3 /tmp/probe2.sqlite "select id,name,instance_id from characters where id='character_1796725543327_1';"
character_1796725543327_1|release-7d8893dc|wsp_sandbox
```

**纳秒级复测（探针 2）**，排除「cp 抢跑」：

```
t0_before_call=1796725567.886943936
$ python3 ... stratix_character_create '{"name":"release-7d8893dc-t2",...}'
t1_after_return=1796725567.946127529      # MCP 命令已返回
character_id = character_1796725567927_2
$ cp .../stratix.db.sqlite /tmp/probe-t2.sqlite
t2_after_cp=1796725567.952572460          # cp 完成，晚于返回 6 ms
db_mtime=2026-12-08 18:25:43.439245058 +0800   # 副本对应的主库 mtime 仍是上一次写入
$ sqlite3 /tmp/probe-t2.sqlite "select count(*) from characters where name='release-7d8893dc-t2';"
0                                        # ← 返回后 6 ms 复制，库里没有
# 3 秒后再复制
character_1796725567927_2|release-7d8893dc-t2|wsp_sandbox
db_mtime_after=2026-12-08 18:26:08.039365437 +0800
```

**延迟定量（探针 3）**：

```
t0=1796725584.033943627
$ python3 ... stratix_character_create '{"name":"release-7d8893dc-t3",...}'
t1_return=1796725584.095225989
character_id = character_1796725584076_3
# 返回后每 ~50 ms 复制一次查一次
FOUND at t=1796725584.227112398 iter=3
db_mtime=2026-12-08 18:26:24.200444259 +0800
```

主库文件落盘时刻 `18:26:24.2004`（= epoch `1796725584.2004`）比命令返回时刻 `1796725584.0952` **晚 105 ms**；在副本里首次可见是返回后 **132 ms**（第 3 次复制）。

**判定**：按本单口径「命令返回时库已落」，**FAIL** —— 三次独立复测都显示命令返回后主库文件里还查不到该行，落库滞后约 **105 ms**（副本首次可见 132 ms）。同一行最终确实落到 `characters` 且 `instance_id = wsp_sandbox`，所以「最终一致」成立、数据不丢；但「返回即已落」这一条**不成立**，本单不改代码去凑，如实记 FAIL。

### ③ edit 改名 — 严格口径 FAIL，1 秒后 PASS

```
$ python3 ... stratix_character_edit \
    '{"character_id":"character_1796725543327_1","name":"release-7d8893dc-edited"}'
{ "ok": true, "data": { "character_id": "character_1796725543327_1", "changed": ["name"], "unchanged": [],
  "character": { "name": "release-7d8893dc-edited", ... } } }
t1_return=1796725593.614440544
$ cp .../stratix.db.sqlite /tmp/probe-after-edit.sqlite
$ sqlite3 /tmp/probe-after-edit.sqlite \
    "select id,name,instance_id,updated_at from characters where id='character_1796725543327_1';"
character_1796725543327_1|release-7d8893dc|wsp_sandbox|1796725543335     # ← 仍是旧名、旧 updated_at
# 1 秒后重新复制
character_1796725543327_1|release-7d8893dc-edited|wsp_sandbox|1796725593602   # ← 改后的名字
```

工具返回的名字是改后的，库里 1 秒后也确实是改后的（`updated_at` 从 `1796725543335` 变为 `1796725593602`）；但返回即刻的副本里**还是旧名**，与 ② 同一个滞后现象。

### ④ delete — 严格口径 FAIL，1 秒后 PASS

```
$ python3 ... stratix_character_delete '{"character_id":"character_1796725543327_1"}'
{ "ok": true, "data": { "character_id": "character_1796725543327_1", "name": "release-7d8893dc-edited",
  "removed_unit_id": "unit_character_1796725543327_1" } }
t1_return=1796725594.695437099
$ cp .../stratix.db.sqlite /tmp/probe-after-del.sqlite
$ sqlite3 /tmp/probe-after-del.sqlite "select count(*) from characters where id='character_1796725543327_1';"
1                                        # ← 返回即刻仍 1 行
# 1 秒后重新复制
0                                        # ← 行已消失
```

`characters` 表**没有软删列**（schema 只有 `id / name / kind / persona / level / exp / appearance / body_type / skin_id / external_session_id / context_enabled / created_at / updated_at / instance_id / role_id`），所以删除是**硬删**，1 秒后该 id 计数为 0 即行消失。

### 清理 — 干净

三个探针（`character_1796725543327_1` / `character_1796725567927_2` / `character_1796725584076_3`）全部删除：

```
$ python3 ... stratix_character_delete '{"character_id":"character_1796725567927_2"}'
"name": "release-7d8893dc-t2"   "removed_unit_id": "unit_character_1796725567927_2"
$ python3 ... stratix_character_delete '{"character_id":"character_1796725584076_3"}'
"name": "release-7d8893dc-t3"   "removed_unit_id": "unit_character_1796725584076_3"
$ cp .../stratix.db.sqlite /tmp/probe-final.sqlite
$ sqlite3 /tmp/probe-final.sqlite "select count(*) from characters where name like 'release-7d8893dc%';"
0
$ python3 ... stratix_registry '{}' | grep -c "release-7d8893dc"
0
```

库内残留 **0 行**，名册残留 **0 条**；三个探针对应的战场单位也随删除一并撤下（`removed_unit_id`）。

## 4. 审批绑定 commit — 真机未验证，仅由测试覆盖

这一条**没有可在真机上触发的路径**：只有自循环任务才走 `approve_merge`，而本实例（`wsp_sandbox`）上没有在跑的自循环任务，`stratix_mission_status` 里 `mission_1796722471421_4` 的 `phase` 已是 `cancelled`、唯一子任务 `task_1796724887966_1` 为 `failed`。因此**未做任何真机验证**，不以测试覆盖冒充真机通过。

覆盖它的是父会话独立复核数字（R2 `task_1796722501820_16` 交付后、PR #151 合并前）：**全量 jest 523 套 / 8521 条 0 失败**，typecheck ×3。

---

## 备注：本单未改任何源码

写范围仅 `reports/weak-model/release-7d8893dc-verify.md` 与 `reports/weak-model/2026-12-08.md`；未 push、未开 PR、未 merge、未 rebase、未 amend，未写主检出与 `.long-run-agent`。第 3 条的 FAIL 按合同如实记录，未改代码去凑。
