# 发布后真实任务报告 · 34da4390 · Manifest HTTP 投影验证

- **执行者**：执矩（Claude Code worker · 发布门禁与治理工程）
- **分支**：`autopilot/post-release-34da4390-manifest`
- **被验证服务**：专用 Gateway（`127.0.0.1:7724`，PID 1152859，`node --require .../tsx/... src/stratix-gateway/index.ts`，mode=standalone）
- **报告时间**：2026-12-06 01:02:21 CST（`date` 实读）
- **本轮性质**：**纯验证轮** —— 不改产品代码、不改其他文件；只写本报告
- **worktree HEAD**：`34da43905cd8dea60f4eec11a514c2c8215c8737`（与服务 `/health` 上报的 commit 一致）

---

## 1. 结论摘要

**PASS —— 全部断言真实通过，未做任何伪造、未启动/停止/重启任何服务。**

`python3 /tmp/verify-34da4390.py` 连续运行 3 次（含 1 次 `python3 -I` 隔离运行），**三次退出码均为 0**，输出逐字节一致。

| 合同断言 | 实测结果 | 判定 |
|---|---|---|
| 服务 commit == `34da43905cd8dea60f4eec11a514c2c8215c8737` | 一致 | ✅ |
| `/health` → `build.taskEngine.fresh === true` | `true`（status=fresh，source/dist 指纹同值 `968c7dd2…b16`） | ✅ |
| Manifest 数量 == 7 | `7` | ✅ |
| 七家精确名单 | `{claude-code, codex, opencode, kimi, openclaw, dsh, minimax}` 完全吻合，无多无缺 | ✅ |
| 必要同形字段齐备 | 每家均含 `kind, binary, launchPath, installSource, version, auth, capabilities, probeDiagnostics`（另有 `outputMode`） | ✅ |
| Claude 本机 path verified | `launchPath.status=verified`，`/home/hotjp/.local/share/mise/command-wrappers/bin/claude` | ✅ |
| Claude version verified | `version.status=verified`，`2.1.337` | ✅ |
| Kimi 本机 path verified | `launchPath.status=verified`，`/usr/bin/kimi` | ✅ |
| Kimi version verified | `version.status=verified`，`2.8.1` | ✅ |
| MiniMax auth 仍 blocked | `auth.status=blocked` | ✅ |

---

## 2. 命令原始输出（逐字粘贴）

### 2.1 验证脚本（任务指定入口）

```
$ python3 /tmp/verify-34da4390.py
{"commit": "34da43905cd8dea60f4eec11a514c2c8215c8737", "manifestCount": 7, "claude": {"path": "/home/hotjp/.local/share/mise/command-wrappers/bin/claude", "version": "2.1.337"}, "kimi": {"path": "/usr/bin/kimi", "version": "2.8.1"}, "minimaxAuth": "blocked"}
EXIT=0
```

复跑（稳定性取证，输出与首跑逐字节一致）：

```
$ python3 /tmp/verify-34da4390.py
{"commit": "34da43905cd8dea60f4eec11a514c2c8215c8737", "manifestCount": 7, "claude": {"path": "/home/hotjp/.local/share/mise/command-wrappers/bin/claude", "version": "2.1.337"}, "kimi": {"path": "/usr/bin/kimi", "version": "2.8.1"}, "minimaxAuth": "blocked"}
EXIT=0
```

### 2.2 `/health` 原始响应（`curl -sS --max-time 15 http://127.0.0.1:7724/health`）

```json
{"status":"ok","timestamp":1796490125239,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"34da43905cd8dea60f4eec11a514c2c8215c8737","startedAt":1796490093187,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","distFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"}}}
```

要点：`status=ok`、`http/websocket=running`、`dataStore/sqlite=initialized`、`mode=standalone`、`build.taskEngine.fresh=true`，且 **dist 指纹与源码指纹同值**（`968c7dd2…b16`），即构建产物未过期于源码。

### 2.3 服务进程与监听（只读观测，未做任何启停）

```
$ ss -ltnp | grep 7724
LISTEN 0  511  127.0.0.1:7724  0.0.0.0:*  users:(("MainThread",pid=1152859,fd=50))

$ ps -o pid,etime,cmd -p 1152859
   PID  ELAPSED CMD
1152859     00:39 /home/hotjp/.openclaw/tools/node-v24.22.1/bin/node --require /home/hotjp/Work/stratix-autopilot/node_modules/tsx/dist/preflight.cjs --import file:///home/hotjp/Work/stratix-autopilot/node_modules/tsx/dist/loader.mjs src/stratix-gateway/index.ts
```

### 2.4 HEAD / 工作区状态

```
$ git rev-parse HEAD
34da43905cd8dea60f4eec11a514c2c8215c8737
$ git status --porcelain
(空)
```

worktree 干净 —— 本轮未改任何产品文件。

---

## 3. 七家证据摘要（kind / path / version）

数据源：`GET http://127.0.0.1:7724/api/agents/manifests`（顶层键仅 `manifests`，数组 7 项）。以下字段全部来自响应原文，未加工推断。

| # | kind | binary | launchPath（status / value） | version（status / value） | installSource（status / value） | auth.status |
|---|---|---|---|---|---|---|
| 1 | `claude-code` | `claude` | **verified** · `/home/hotjp/.local/share/mise/command-wrappers/bin/claude` | **verified** · `2.1.337` | verified · `mise` | unknown |
| 2 | `codex` | `codex` | **verified** · `/home/hotjp/.local/share/mise/command-wrappers/bin/codex` | **verified** · `0.174.0` | verified · `mise` | unknown |
| 3 | `opencode` | `opencode` | **verified** · `/home/hotjp/.local/share/mise/shims/opencode` | **verified** · `2.4.5` | verified · `mise` | unknown |
| 4 | `kimi` | `kimi` | **verified** · `/usr/bin/kimi` | **verified** · `2.8.1` | verified · `system-path` | unknown |
| 5 | `openclaw` | `openclaw` | **verified** · `/home/hotjp/.openclaw/tmp/agent-cli/openclaw` | **verified** · `2026.12.1` | unknown · `null` | unknown |
| 6 | `dsh` | `npx` | **verified** · `/home/hotjp/.openclaw/tools/node-v24.22.1/bin/npx` | **verified** · `11.19.1` | verified · `npx-runner` | unknown |
| 7 | `minimax` | `mise` | **verified** · `/usr/bin/mise` | **verified** · `0.8.3` | verified · `system-path` | **blocked** |

补充观察（非断言项，如实记录）：

- **七家 `launchPath` 与 `version` 全部为 `verified`**，无一条降级为 `unknown` / `missing` / `blocked`。
- **MiniMax 是唯一 `auth.status != unknown` 的条目**，且为 `blocked`（符合"仍 blocked"的合同口径：探测到本机 binary 但鉴权未就绪，未被上游自动放行）。
- `openclaw` 的 `installSource` 为 `unknown`（响应原注：`路径不属于已知来源模式（mise / 系统 / npm / npx）`）—— 属来源**分类**未命中，不影响 path/version 的 `verified`。
- 七家 manifest 键集完全同形：`auth, binary, capabilities, installSource, kind, launchPath, outputMode, probeDiagnostics, version`。
- `probeDiagnostics` 字段**七家均存在**（满足合同"必要同形字段"存在性断言），但实测**均为空对象 `{}`**（`type=dict`、`keys=[]`）——即本次启动探测未产出诊断条目。此点属事实记录，合同未要求其非空。
- `capabilities` 六项子键七家齐备且同形：`drivability, finalStructuredOutput, machineEvents, model, session, vision`。

---

## 4. 凭据处理声明

任务要求"不得读取或写出任何凭据"。本轮处理方式：

1. **未主动读取**任何凭据文件（未 cat 任何 token/key 配置、未执行任何会打印密钥的命令）。
2. 为给证据表取材，仅从 Manifest 响应中提取**白名单字段**（`kind / binary / launchPath.status / launchPath.value / version.status / version.value / installSource.status / installSource.value / auth.status / capabilities 键集 / 字段名列表`），**未打印 `auth.value`、`auth.evidence`、`capabilities.*.evidence` 等证据文本的原文**。
3. 另跑一次**只统计不打印**的凭据形状扫描（正则：`sk-*` 前缀、JWT 三段、长 base64、`key/token/secret/password = 值` 赋值型、`Bearer <值>`），对响应全树扫描后 **命中数 0**，即该 HTTP 响应本身不含凭据材料（此前宽泛词表命中的 37 处均为 `note`/`evidence` 中的自然语言说明，如"未检测到 API key"之类措辞，非密钥值）。
4. 本报告中**未写入任何凭据内容**。

---

## 5. 边界遵守情况

| 约束 | 遵守情况 |
|---|---|
| 只做验证，不改产品 | ✅ 未改任何源码/配置；`git status --porcelain` 干净（写入本报告除外） |
| 只写 `reports/weak-model/post-release-34da4390.md` | ✅ 本轮唯一新增文件即本报告；临时取证脚本写在 `/tmp/evid-34da4390/`，未落入仓库 |
| 禁止启动/停止/重启任何服务 | ✅ 仅只读 HTTP GET + `ss`/`ps` 观测；服务 PID 1152859 与启动时间戳未被本轮改变（`startedAt=1796490093187`，`ELAPSED 00:39`） |
| 禁止 push / PR / merge / rebase / amend | ✅ 本轮**未执行**任何 `git push` / `gh pr` / `merge` / `rebase` / `commit --amend` |
| 不得读取或写出凭据 | ✅ 见第 4 节 |
| 禁止改其他文件 | ✅ 除本报告外无任何文件改动 |
| API 失败须如实报告 | ✅ 首次调用即成功，无失败重试、无伪造 |

---

## 6. 最终判定

**PASS。** 发布后真实服务在 commit `34da43905cd8dea60f4eec11a514c2c8215c8737` 上给出：

- 构建**新鲜**（`build.taskEngine.fresh=true`，dist 与源码指纹一致）；
- Manifest HTTP 投影**恰好七家**且与合同名单**精确一致**；
- 七家**必要同形字段齐备**，字段结构跨家完全一致；
- Claude Code 与 Kimi 的**本机 path 与 version 均为 `verified`** 且带真实取值；
- **MiniMax 鉴权仍为 `blocked`**，未被意外放行。

验证脚本三次运行退出码皆为 0，输出稳定可复现。**本轮无产品代码改动，无服务生命周期操作，无 git 越界操作。**
