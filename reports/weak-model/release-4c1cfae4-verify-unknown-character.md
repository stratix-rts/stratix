# 发版验收 · unknown_character 根因复核 + 自解释错误码 · master 4c1cfae4（mission_1796650494948_11）

砌墨 · 任务 `task_1796764528950_1` · 本单只写这一份报告，源码 / 测试 / 文档一字未动

## 开工现场（实际输出）

```log
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796764528950_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-4c1cfae4-verify-unknown-character
```

- `git rev-parse HEAD` = `4c1cfae4f4784aa20768942c656e049c480e7735`（= 基线 `4c1cfae4`）；开工时 `git status --short` 为空。
- worktree 查证：`git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-4c1cfae4-verify-unknown-character` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796764528950_1/worktree  4c1cfae4 [autopilot/release-4c1cfae4-verify-unknown-character]`。
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）。
- 时间（UTC）：开工 `2026-12-08T21:15:36Z`；jest 复跑 `21:16:09Z` → `21:16:16Z`；报告组装时间见文末。
- 模型标识：`newapi/glm-5.4`（取自运行时上下文）。

先把状态画清楚。第 1–4 节与第 7 节是本单真机实跑的原始输出，第 5 节是父会话证据原文，第 6 节逐条判定，第 8 节偏差，第 9 节没修的。

## 1. 服务版本 — PASS

```log
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796765081177,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"4c1cfae4f4784aa20768942c656e049c480e7735","startedAt":1796764432720,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 4c1cfae4f4784aa20768942c656e049c480e7735 HEAD && echo contains-fix
contains-fix
$ git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD
4c1cfae4f4784aa20768942c656e049c480e7735
$ git -C /home/hotjp/Work/stratix-autopilot rev-parse --abbrev-ref HEAD
HEAD
$ systemctl --user show stratix-autopilot.service -p ActiveState -p SubState -p ExecMainStartTimestamp
ActiveState=active
SubState=running
ExecMainStartTimestamp=Wed 2026-12-09 05:13:49 CST
```

`health.commit` 以 `4c1cfae4` 开头；`taskEngine` 为 `fresh`；`contains-fix` 命中。
记一笔：主检出的 `--abbrev-ref HEAD` 回的是 `HEAD`（detached，直接指在 `4c1cfae4` 上，不是分支名），与 `health.commit` 一致，不算偏差。

## 2. 修复在运行实例的源码里 — PASS（五处全中）

```log
$ grep -n "character_not_in_active_instance" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/envelope.ts /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/types.ts
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/envelope.ts:28:   * 结构化补充（信封的一等字段，v1.22 起）：仅有需要的服务码才带（首个：character_not_in_active_instance）。
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/envelope.ts:61:  character_not_in_active_instance: {
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/types.ts:171:  | 'character_not_in_active_instance'
$ grep -n "active_instance_id" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/registry.ts
34:    'active_instance_id 是当前活跃副本（大厅态为 null）：名册只列活跃副本世界态里的角色 —— 名册里没有、但角色确实在档的，是它所在的副本被切走了',
85:        active_instance_id: state.activeInstanceId ?? null,
$ grep -n "startInstanceSwitchLog\|resolveCharacter" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/boot.ts | head -8
275:  readonly resolveCharacter: (characterId: string) => CharacterView | undefined;
369:export function startInstanceSwitchLog(
418:  const resolveCharacter = (characterId: string) => {
426:    const character = characterId ? resolveCharacter(characterId) : undefined;
552:    resolveCharacter,
600:    resolveCharacter,
900:  const stopInstanceSwitchLog = startInstanceSwitchLog(service.store, logger);
924:    resolveCharacter,
$ grep -n "resolveCharacter: booted.resolveCharacter" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/index.ts
399:    resolveCharacter: booted.resolveCharacter,
411:    resolveCharacter: booted.resolveCharacter,
$ grep -c "在档但被换出活跃副本" /home/hotjp/Work/stratix-autopilot/docs/MCP-SPEC.md
1
$ grep -n "startInstanceSwitchLog\|resolveCharacter" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/boot.ts | wc -l
8
```

- 目录项（`envelope.ts:61`）与联合成员（`types.ts:171`）都命中；`registry.ts` 的 `active_instance_id` 在；`index.ts` 两处都在；`MCP-SPEC.md` 计数 1。
- `boot.ts` 那条 grep 一共 8 行匹配，`head -8` 全出了。证据文件 §2 同一段只贴了 2 行（只含 `startInstanceSwitchLog` 的两行），少贴了 `resolveCharacter` 的 6 行；两处 `startInstanceSwitchLog` 的行号（369 / 900）与本单一致，不影响结论。

## 3. 只读接口读数 — PASS

两次调用都显式钉了 `STRATIX_MCP_URL=http://127.0.0.1:7724/mcp`（脚本缺省也是这个地址）。没碰 7523 / 7524 / 53317，没调任何写类工具。

```log
$ STRATIX_MCP_URL=http://127.0.0.1:7724/mcp python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_registry '{}'
# 原始输出 8185 字节 / 378 行（/tmp/reduc_3a.log），只贴尾部 8 行
  "totals": {
   "agents": 13,
   "characters": 18,
   "units": 18
  },
  "active_instance_id": "wsp_sandbox"
 }
}
```

- `data.active_instance_id` = `"wsp_sandbox"`
- `data.totals` = `{"agents": 13, "characters": 18, "units": 18}`
- `data.characters` 条数 = **18**（18 个 id 互不重复）

```log
$ STRATIX_MCP_URL=http://127.0.0.1:7724/mcp python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_mission_status '{"mission_id":"mission_1796650494948_11"}'
# 原始输出 2363 字节 / 51 行（/tmp/reduc_3b.log），只贴 phase 所在行
7:   "phase": "running",
```

- `phase` = `"running"`，位置在 **`data.mission.phase`**。如实记：我第一次按 `data.phase` 取，得到 `null`（这个键不存在），换到 `data.mission.phase` 才是 `running`。
- 顺带读到的：`data.mission.instance_id` = `"wsp_sandbox"`；`data.task_totals` = `{"total": 1, "completed": 0, "running": 1, "failed": 0}`。
- 编组任务的验收原文（`data.mission.brief.acceptance`，原样），第 8 节第 5 条要用：

```text
复现路径写清（什么时点调用会 unknown_character）；修复后同样的 15 id 探活连续多次全通过；补回归单测覆盖「重写期间读 characters」；相关 jest、三向 typecheck 通过；全量 jest 0 失败
```

## 4. 副本切换日志 — PASS

```log
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 05:13:49" --no-pager -o cat | grep "副本切换"
[service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 0
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 05:13:49" --no-pager -o cat | grep -c "副本切换"
1
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 05:13:49" --no-pager -o short-iso | grep "副本切换"
2026-12-09T05:14:46+08:00 omarchy npm[2666954]: [service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 0
```

只有去、没有回：专用实例此刻停在 `wsp_sandbox`，与第 3 节 `active_instance_id` 的读数对得上。这一行与证据文件 §4 贴的是同一行。

## 5. 父会话实测（证据文件原文）

原文：`/home/hotjp/Work/stratix-autopilot-data/release-verification/unknown-character-4c1cfae4-evidence.md`（只读打开；69 行 / 4887 字节；mtime 12-09 05:15）。下面是 `cat` 的整段结果，一个字没改、没删行。

<!-- evidence:begin -->
`````text
# 父会话真机取证 · unknown_character R2+R3 · 专用实例 master 4c1cfae4（2026-12-09 05:13 发版）

- 取证人：父会话（寻迹，cron 4dd8cc5b）；时间一律 UTC。取证脚本：`workspace/tmp/ws-probe.mjs`（world-sync 客户端）、`workspace/tmp/uc-release/probe.py`（MCP 守门探活）。
- 发版：`stratix-autopilot-restart.sh 4c1cfae4…` 05:13:49 CST 起；发版前备份 `backups/stratix-pre-r23-20261209-051343.sqlite` 与 `world-snapshot-pre-r23-20261209-051343.json`。

## ① 服务版本
```
health.commit = 4c1cfae4f4784aa20768942c656e049c480e7735
taskEngine = fresh True
4c1cfae4 Merge pull request #175 from stratix-rts/autopilot/mission-unknown-character-r3-final
contains-merge-4c1cfae4
```

## ② 修复在运行实例的源码里
```
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/envelope.ts:28:   * 结构化补充（信封的一等字段，v1.22 起）：仅有需要的服务码才带（首个：character_not_in_active_instance）。
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/envelope.ts:61:  character_not_in_active_instance: {
/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/types.ts:171:  | 'character_not_in_active_instance'
34:    'active_instance_id 是当前活跃副本（大厅态为 null）：名册只列活跃副本世界态里的角色 —— 名册里没有、但角色确实在档的，是它所在的副本被切走了',
85:        active_instance_id: state.activeInstanceId ?? null,
369:export function startInstanceSwitchLog(
900:  const stopInstanceSwitchLog = startInstanceSwitchLog(service.store, logger);
399:    resolveCharacter: booted.resolveCharacter,
411:    resolveCharacter: booted.resolveCharacter,
```

## ③ 重启后（开机 = 大厅态）registry 与守门探活
```
registry(after restart, lobby): active_instance_id = None | totals = {'agents': 13, 'characters': 18, 'units': 18} | characters = 18
data keys: ['agents', 'characters', 'units', 'totals', 'active_instance_id']
2026-12-08T21:14:21Z
2026-12-08T21:14:41Z registry active_instance_id=None characters=18
gate probe: 18/18 stopped at driver_not_active
bogus id -> {"code": "unknown_character", "message": "未找到角色「character_0000000000_0」的档案", "retryable": false, "hint": "用 stratix_registry 查可用的角色 id"}
active tasks after probe: []
```

## ④ 经 world-sync 客户端进入默认沙盒：副本切换日志 + registry
```
2026-12-08T21:14:46Z ws probe: enter wsp_sandbox
2026-12-08T21:14:46.106Z open ws://127.0.0.1:7724/ws/world-sync
2026-12-08T21:14:46.111Z snapshot #1 seq=11 {"activeInstanceId":null,"characters":18,"missions":100,"tasks":0,"units":18}
2026-12-08T21:14:46.111Z forward project.enter wsp_sandbox commandId=probe-1796764486111
2026-12-08T21:14:46.126Z ack {"type":"command.ack","commandId":"probe-1796764486111","ok":true,"seq":11}
2026-12-08T21:14:46.138Z snapshot #2 seq=12 {"activeInstanceId":"wsp_sandbox","characters":18,"missions":100,"tasks":100,"units":18}
2026-12-08T21:14:46.140Z closed
--- journal 副本切换:
[service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 0
--- registry after enter:
active_instance_id = 'wsp_sandbox' | totals = {'agents': 13, 'characters': 18, 'units': 18}
```

## ⑤ 进入沙盒后的守门探活
```
2026-12-08T21:14:54Z registry active_instance_id='wsp_sandbox' characters=18
gate probe: 18/18 stopped at driver_not_active
bogus id -> {"code": "unknown_character", "message": "未找到角色「character_0000000000_0」的档案", "retryable": false, "hint": "用 stratix_registry 查可用的角色 id"}
active tasks after probe: []
```

## ⑥ 限流熔断跨重启（顺带复核）
```
GET /api/rate-limit/channels → {"success":true,"data":{"now":1796764506496,"quotaGroups":[["claude-code","minimax"]],"channels":[{"key":"claude-code","kinds":["claude-code","minimax"],"status":"open","cooldownUntil":1796776154755,"remainingMs":11648259,"failures":0,"quotaFailures":1,"lastKind":"quota_exhausted","generation":1,"restored":true}]}}
[task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 11722 秒
```

## ⑦ 没做的（如实）
- 没有在专用实例上触发 `character_not_in_active_instance`：触发条件是把活跃副本切走 —— 专用实例上没有第二个副本，`project.exit` 会把未终结的编组任务归档（src/core/types.ts:2046-2062 的裁决说明），不发。该码的行为级证据在真 SQLite + 真快照 + 真 boot 的单测里（`character-survives-entity-replace.test.ts`、`task.test.ts`、`chat.test.ts`、`error-envelope.test.ts`，线上形状另有真 express + fetch 用例）。
- 「切走副本期间同样的 id 探活照常通过」不成立（本轮不修架构）：被换出的角色照样派不了单，只是拒绝的理由、hint 与信封字段说对了。
`````
<!-- evidence:end -->

证据文件 §6（限流熔断跨重启）不属于本编组任务的验收口径，本单不判。

## 6. 逐条判定与总判

证据文件的节号在下面写作 §N（§3 大厅态探活、§4 进沙盒、§5 沙盒态探活、§7 没做的），验收条目写作 ①–⑧。

| # | 验收口径 | 判定 | 依据 |
|---|---|---|---|
| ① | 复现路径写清（什么时点会 `unknown_character`） | **真机未验证** | 证据文件没有这一节，不替它补。仓库内旁证见 6.1，不改判 |
| ② | 根因给出到 file:line | **真机未验证** | 同 ①。旁证见 6.1（含一条 R1 自述的「未解」与行号漂移），不改判 |
| ③ | 回归单测覆盖「整份替换期间 / 之后读 characters」 | **PASS**（单测层） | 证据文件 §7 只点了文件名。判据来自本单复跑（第 7 节，86 / 86）与实读用例名，读法见 6.2 |
| ④ | 在档但被换出活跃副本 ⇒ `character_not_in_active_instance`（不再误报 `unknown_character`；仍是拒绝） | **真机未验证** | 证据文件 §7 自述：专用实例上没有第二个副本，没触发。单测层绿（第 7 节）；守门没放宽，`unknown_character` 抛点仍在（6.1 的 grep） |
| ⑤ | `stratix_registry` 说出活跃副本 | **PASS** | 证据文件 §3（大厅态 `None`）→ §4（进沙盒后 `'wsp_sandbox'`）；本单只读复读 `"wsp_sandbox"`（第 3 节）；源码 `registry.ts:85`（第 2 节） |
| ⑥ | 副本切换留日志 | **PASS** | 证据文件 §4 的 journal 行与本单 `journalctl` 读到同一行（第 4 节） |
| ⑦ | 重启后 18 个角色 id 探活全部通过角色守门（大厅态与进入默认沙盒后各一轮） | **PASS**（据证据文件；本单未复跑） | 证据文件 §3 与 §5 各一轮，都是 `gate probe: 18/18 stopped at driver_not_active`。「停在 `driver_not_active`」= 过了角色守门才轮到 driver 守门：运行实例 `task.ts` 里 `:506` 先 `guardCharacter`，`:511` 才抛 `driver_not_active`（只按 grep 行序读，没读函数体）。本单没复跑：探活要走 `stratix_task_assign`，写类工具，禁调。证据只给汇总条数，没有 18 个 id 的逐条回执 |
| ⑧a | 相关 jest | **PASS** | 本单复跑 3 套：`Tests: 86 passed, 86 total`（第 7 节） |
| ⑧b | 三向 typecheck | **未在证据里** | 证据文件没写，本单没复跑。两轮交付的门禁记录：R2 报告 `:73`（三条 typecheck 串跑，退出码 0）、R3 报告 `:75-77`（三条各自退出码 0） |
| ⑧c | 全量 jest 0 失败 | **未在证据里** | 证据文件没写，本单没复跑（派单只要求复跑三份）。交付门禁记录：R3 报告 `:80` `Tests: 19 skipped, 8692 passed, 8711 total`（退出码 0）。R3 §7 `:117` 写明返修提交之后的实测输出「见交付回报（提交后不回写本文件）」，那一段在仓库里查不到 |

（R2 报告 = `reports/weak-model/mission_unknown_character_r2.md`，R3 报告 = `mission_unknown_character_r3.md`，R1 报告 = `mission_unknown_character_root_cause.md`。）

总判（严格口径）：**FAIL 0 条**，但不是全过。

- PASS：③ ⑤ ⑥ ⑦ ⑧a
- 真机未验证：① ② ④
- 未在证据里：⑧b ⑧c

没有 FAIL，所以没有「本单引入」的失败项；未验证项也都不是本单引入的——①②④ 是证据文件的覆盖缺口，⑧b ⑧c 在派单的复跑范围之外。

### 6.1 仓库内旁证（针对 ①②，不改判）

R1 的根因报告随 PR #174（`f0012029`）在 master 里。本单实读到的：

- **根因位置**：R1 `:34` 写的是 `src/app/services/persistence/instance-loader.ts:242`（`project.enter` 的 load）与 `:253`（`project.exit` 的 unload）。本单在运行实例上复核，仍是这两行：

```log
$ grep -n "replaceEntities(" /home/hotjp/Work/stratix-autopilot/src/app/services/persistence/instance-loader.ts
242:      store.replaceEntities(snapshot);
253:      store.replaceEntities({ missions: [], tasks: [], sessions: [], characters: [], units: [] });
$ grep -n "export function guardCharacter\|unknown_character" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/common.ts
79: * 不通过即抛对应错误码：unknown_character / character_not_in_active_instance /
84: * 回查不到 ⇒ 照旧 unknown_character（文案逐字不变）。不给 ⇒ 行为逐字不变。
87:export function guardCharacter(
106:    throw new McpToolError('unknown_character', `未找到角色「${characterId}」的档案`, {
$ grep -n "guardCharacter(\|driver_not_active" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/task.ts    # 只取 :506 :511 两行
506:    guardCharacter(state, characterId, 'assign', host.findCharacterRecord);
511:      throw new McpToolError('driver_not_active', driverRejection, {
```

- **时点**：R1 `:79` —— UI 客户端加载后约 4 分钟，是失败窗口（21:25–21:31）里的第一批 MCP 调用；服务重启（开机大厅态）后恢复。
- **R1 `:182` 自述一条未解**：「同时段名册与快照都列着这两个 id」与机制在同一时刻互斥，「这一点未解」。裁决 ①② 时要看到它。
- **行号漂移**：R1 的 file:line 抄自 `3a8f4bb3` / `093fe39b`，R2 / R3 之后有漂移。R1 `:56` 记守门在 `common.ts:43`、`:50`、`:52`；运行实例现在是 `guardCharacter` 在 `:87`、`unknown_character` 抛点在 `:106`（上面 grep）。根因位置本身（`instance-loader.ts:242` / `:253`、`store.ts:370` / `:379`）没漂。

### 6.2 ③ 的读法

「期间 / 之后」在用例里的落法。用例名实读自本单 worktree（基线 `4c1cfae4`）：

```log
$ grep -n -E '^\s*(describe|it|test)\(' src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts
92:describe('整份替换之后角色守门读 characters 不丢角色（mission_1796650494948_11）', () => {
183:  test('开机后新建的角色：切到别副本再切回（两轮整份替换）仍在名册里，角色守门认得', async () => {
223:  test('在档但被换出活跃副本 ⇒ 自解释错误码：停在别的副本期间，本副本角色对角色守门是 character_not_in_active_instance', async () => {
270:  test('副本切换日志：经 core 命令切副本，每次切换 logger 收到一行（不漏不重）；stop 之后不再记', async () => {
$ awk 'NR>=1990 && NR<=2110 && /^[[:space:]]*(it|test)\(/ {print NR": "$0}' src/stratix-gateway/mcp/__tests__/task.test.ts
2026:   it('① 宿主挂了 findCharacterRecord、角色在档但不在 state.characters ⇒ character_not_in_active_instance（details 三字段 + message 逐字）', async () => {
2047:   it('大厅态（活跃副本为 null）：message 写「大厅」，details.active_instance 保持 null', async () => {
2068:   it('② 两处都没有（store 与 characters 表都查不到）⇒ 仍是 unknown_character，文案与今天逐字相同（对照）', async () => {
2082:   it('③ 宿主没挂 findCharacterRecord ⇒ 被换出的角色仍回 unknown_character（旧行为逐字不变）', async () => {
$ awk 'NR==370||NR==374||NR==379 {print NR": "$0}' src/core/store.ts
370:     replaceEntities: (entities) => {
374:       return notify({
379:         characters: entities.characters.slice(0, MAX_CHARACTERS),
```

- 期间 = 角色被换出、停在别的副本期间：`character-survives-entity-replace.test.ts:223`、`task.test.ts:2026`。
- 之后 = 切回本副本之后：`character-survives-entity-replace.test.ts:183`。
- 没有「替换到一半的那一帧」的用例，也没有落点：`src/core/store.ts:370` 的 `replaceEntities` 把新状态对象一次拼好再交给 `notify`（`:374`），`characters` 在 `:379` 整份换掉，没有先清空再逐个回填的中间态（只读了 `:366-392`，没读 `notify` 的实现）。

## 7. 本单复跑三份用例（基线 `4c1cfae4`）

```log
$ npx jest src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/registry.test.ts src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts --runInBand
# 2026-12-08T21:16:09Z 开跑 → 2026-12-08T21:16:16Z；退出码 0；完整输出 206 行（/tmp/reduc_6.log），只摘 PASS 与汇总行
1:PASS src/stratix-gateway/mcp/__tests__/task.test.ts
174:PASS src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts
180:PASS src/stratix-gateway/mcp/__tests__/registry.test.ts
202:Test Suites: 3 passed, 3 total
203:Tests:       86 passed, 86 total
204:Snapshots:   0 total
205:Time:        6.176 s
```

`Tests:` 行：`Tests:       86 passed, 86 total`。3 套全 PASS，0 失败。

## 8. 偏差

派单点名的三类，逐条对：

| 偏差类型 | 是否出现 | 出处 |
|---|---|---|
| `health.commit` 不对 | 没出现 | 第 1 节 |
| 源码里找不到那几处 | 没出现，五处全中 | 第 2 节 |
| `active_instance_id` 缺失 | 没出现，键在，值是 `"wsp_sandbox"` | 第 3 节 |

**FAIL：无。** 下面五条是读数时看到的出入，都不构成 FAIL，记下来免得下一位误判：

1. 证据文件 §2 的 `boot.ts` 段少贴 6 行 `resolveCharacter`（第 2 节）。
2. `phase` 在 `data.mission.phase`，不在 `data.phase`（第 3 节）。
3. 主检出是 detached HEAD（第 1 节）。
4. R1 报告的行号有漂移（6.1）。
5. **验收口径出入**：编组任务验收原文写的是「同样的 15 id 探活连续多次全通过」；派单 ⑦ 的口径是 18 id、大厅态与进沙盒后各一轮。证据满足派单 ⑦；算不算满足「15 id 连续多次」，由父会话裁决。

## 9. 没修的

- **世界态仍跟着界面活跃副本走。** 切走副本期间，本副本的角色照样派不了单；变的只是拒绝的理由——从误报 `unknown_character` 变成 `character_not_in_active_instance`，hint 与信封 `details` 说对了。证据文件 §7 第二条原话：「切走副本期间同样的 id 探活照常通过」不成立（本轮不修架构）。R3 报告 §6 同口径。架构层怎么改由 owner 拍板（`mission_1796761063949_2`）。
- **`character_not_in_active_instance` 在真机上还没被触发过**（证据文件 §7 第一条）：专用实例上没有第二个副本；`project.exit` 会把未终结的编组任务归档，父会话没发。这个码的线上证据停在单测层。
- **R1 `:182` 那条「未解」没有后续**：12-07「同时段名册与快照都列着这两个 id」与机制互斥这一点，证据文件与 R2 / R3 报告都没回应。
- 范围外顺带（R3 §6 自述）：需求门的 `requirement_gate_unavailable` / `requirement_gate_not_passed` 仍是借码，没进目录。

## 10. 收尾与没做的

- 只写了一个文件：`reports/weak-model/release-4c1cfae4-verify-unknown-character.md`，单提交。源码 / 测试 / 文档一字未动。
- 没做：push / 开 PR / merge / rebase / amend；建角色、派任务；任何写类 MCP 工具；写 `stratix-autopilot-data/` 下的文件（证据文件只读，本单 worktree 是派单指定的写位置）；碰 7523 / 7524 / 53317。
- 没复跑：三向 typecheck 与全量 jest（派单只要求三份用例）、18 id 探活（写类工具）、`character_not_in_active_instance` 的真机触发（不许切副本）。
- 证据原文完整性：第 5 节代码块内 与证据文件逐字节一致（69 行 / 4887 字节；嵌入方式是 cat，组装脚本用 python 按字节比对，不是手抄）。

报告组装时间（`date -u`）：2026-12-08T21:24:41Z

敬礼。
