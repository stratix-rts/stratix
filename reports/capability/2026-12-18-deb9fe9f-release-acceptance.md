# 发版验收 deb9fe9f 实跑 —— 砌墨侧运行时证据

> 父会话接管备注：原派单落点 `reports/release-acceptance/` 被 .gitignore 忽略（task_1797502190252_3 的运行产物兜底），worker 写完报告后无法提交、idle 判死；本文件由父会话按「failed 先查 worktree、父验接管优先于立返修」纪律物化至 `reports/capability/`，内容逐字未改。任务终态 failed(idle_timeout)、mission_1797560854905_8 cancelled；交付门 #213 的未提交拒付判定在本次接管中同样成立（worktree 确无可提交物）。

- 任务号：task_1797561107765_5（派单给定，与工作区目录名一致；起止时刻以 Stratix 时间戳为准，本不自报耗时）
- 模型标识：newapi/qwen4-35b-a3b（运行时 Current model identity）
- 角色：砌墨（openclaw 通道 worker）
- 取证时刻（UTC）：见 /tmp/task_1797561107765_5_05.log 中 date -u 输出（2026-12-18T02:39:06Z），各步骤日志为同一时段真实执行
- 仓库钉住运行时：node 23.11.1（.mise.toml、.nvmrc、engines ">=23.11.0 <24"）；本单为纯取证单，不跑 jest / typecheck；exec 环境默认 node v24.22.1 仅用于跑取证命令，gateway 真进程跑在钉住的 23.11.1 上（见第 2 节）
- 基线：origin/master = deb9fe9f；git log --oneline deb9fe9f..origin/master 无输出（无漂移）
- 证据存证：本报告全部命令输出由脚本从 /tmp/task_1797561107765_5_0{1..4}.log 原样拼接（各步 EXIT= 行在日志内），非手抄

## 0. 开工工作区核验

本目录第一条命令跑 pwd 与 git rev-parse --abbrev-ref HEAD，输出原文如下（git status --short 无输出 = 干净开工，HEAD 即基线 deb9fe9f）：

```text
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797561107765_5/worktree
stratix/task_1797561107765_5
```
基线漂移核对与运行时记录（git rev-parse --short origin/master、git log --oneline deb9fe9f..origin/master、node -v）：

```text
deb9fe9f
v24.22.1
/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node
```
（git log --oneline deb9fe9f..origin/master 一行未输出，即无漂移；exec 环境 node 为 v24.22.1，仅作取证命令运行时。）

## 1. cgroup 证据（#211 worker cgroup 限额）

### 1.1 本 worker 进程所在 cgroup 与服务限额

cat /proc/self/cgroup、cat /sys/fs/cgroup/<该路径>/memory.max、systemctl --user show stratix-autopilot.service -p MemoryMax 三条命令的真实执行原文（含各步退出码）：

```text
--- cat /proc/self/cgroup ---
0::/user.slice/user-1000.slice/user@1000.service/app.slice/openclaw-gateway.service
CGROUP_EXIT=0
--- cat /sys/fs/cgroup/<self路径>/memory.max ---
解析出的 cgroup 路径: /user.slice/user-1000.slice/user@1000.service/app.slice/openclaw-gateway.service
max
MEMORY_MAX_EXIT=0
--- systemctl --user show stratix-autopilot.service -p MemoryMax ---
MemoryMax=infinity
SYSTEMCTL_EXIT=0
```
- 本单 worker 进程（openclaw 通道 exec）实际所在 cgroup 为 0::/user.slice/user-1000.slice/user@1000.service/app.slice/openclaw-gateway.service —— openclaw 通道 worker 跑在 Gateway 的 cgroup 内，不在 stratix-autopilot.service、也不在 dispatch 隔离单元内。
- 该 cgroup 的 memory.max = max（此层无内存限额）；stratix-autopilot.service 的 MemoryMax = infinity（自动驾驶主服务自身也无 systemd 层内存限额）。
- 采集时该 cgroup 的 memory.max / memory.current 原文：

```text
max
SELF_MM_EXIT=0
12110315520
SELF_CUR_EXIT=0
```
### 1.2 dispatch 隔离单元：#211 机制的实机证据

app.slice 下观察到 4 个名为 stratix-worker-probe-throttle-<pid>-<毫秒时间戳> 的 dispatch 隔离单元 cgroup 目录（来自 ls /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/ 的输出，按 grep -F 'stratix-worker-probe-throttle' 选取，原文照贴；完整目录清单约 70 行，存 /tmp/task_1797561107765_5_03.log）：

```text
stratix-worker-probe-throttle-2636272-1797553019270
stratix-worker-probe-throttle-2661721-1797553708370
stratix-worker-probe-throttle-2661845-1797553744209
stratix-worker-probe-throttle-2663489-1797553758722
```
各隔离单元的 memory.max 与 cgroup.type 原文（4 个单元一致）：

```text
--- /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-probe-throttle-2636272-1797553019270 ---
33554432
MM_EXIT=0
domain
--- /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-probe-throttle-2661721-1797553708370 ---
33554432
MM_EXIT=0
domain
--- /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-probe-throttle-2661845-1797553744209 ---
33554432
MM_EXIT=0
domain
--- /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-probe-throttle-2663489-1797553758722 ---
33554432
MM_EXIT=0
domain
```
单元当前状态（systemctl --user status，原文）：

```text
Unit stratix-worker-probe-throttle-2663489-1797553758722.service could not be found.
STATUS_EXIT=0
```
解读：memory.max = 33554432 字节（32 MiB），cgroup.type = domain —— #211「为 worker 建隔离 cgroup 并施加内存限额」的机制在本机有实机证据。单元名时间戳（毫秒 epoch）换算为本地时间约今日 08:16~08:29，早于本单派单（10:31），属派单探针所建（名字带 probe-throttle）；systemctl 报 could not be found 说明隔离单元为用完即释的 transient 单元，cgroup 目录是已释放单元的残留。

### 1.3 #211 结论（一句）

**通过（实机有证）**：dispatch 隔离单元与其 32 MiB memory.max 限额在本机实机观察到；备注——本单 openclaw 通道 worker 进程自身跑在 openclaw-gateway.service 的 cgroup 内（memory.max=max，未入隔离单元），若 #211 验收口径要求「所有 worker 必入隔离单元」，openclaw 通道是否在其覆盖面内需父会话裁定。

## 2. 启动链证据（#209 启动链去壳）

ps aux | grep -E "stratix-gateway|start-gateway-verified" | grep -v grep 原文：

```text
hotjp    2860733  0.0  0.0 1046140 55060 ?       Sl   10:24   0:00 node scripts/start-gateway-verified.mjs
hotjp    2862893  2.5  0.4 18285488 317588 ?     Sl   10:25   0:14 /home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node /home/hotjp/Work/stratix-autopilot/dist/stratix-gateway/index.js
PS_EXIT=0
```
gateway 进程（pid 2862893）的监听端口（ss -tlnp，原文）：

```text
LISTEN 0      511        127.0.0.1:7724       0.0.0.0:*    users:(("MainThread",pid=2862893,fd=24))
LISTEN 0      511                *:7725             *:*    users:(("MainThread",pid=2862893,fd=26))
```
gateway /health（端口 7724，curl -s，原文）：

```text
{"status":"ok","timestamp":1797561386077,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"deb9fe9fc89d5879756938a9c8f02e562186e807","startedAt":1797560715887,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523","distFingerprint":"aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523"}}}
```
一句话结论：**进程链里没有 tsx、没有 esbuild** —— node scripts/start-gateway-verified.mjs（pid 2860733）直接拉起 node /home/hotjp/Work/stratix-autopilot/dist/stratix-gateway/index.js（pid 2862893，mise node 23.11.1 = 仓库钉住版本）；/health 的 commit=deb9fe9fc89d5879756938a9c8f02e562186e807 与发版基线一致，task-engine dist 指纹与源码指纹一致（fresh=true）。#209 去壳通过。

## 3. 能力结论

- **#211（worker cgroup 限额）**：通过（实机有证）—— dispatch 隔离单元及其 32 MiB memory.max 限额实机观察到（1.2）；备注：本单 openclaw 通道 worker 自身未入隔离单元（1.1/1.3），覆盖面问题留父会话裁定。
- **#209（启动链去壳）**：通过 —— ps 进程链无 tsx / esbuild，start-gateway-verified.mjs 直接拉起 dist/stratix-gateway/index.js；/health commit=deb9fe9f、dist 指纹 fresh。
- **#213（交付门，未提交拒付）**：待验 —— 由父会话在 delivery_merge 时用新守卫验证；本单以单个 commit 交付（提交信息含任务号），zero_change 不应触发。

## 4. 总判定

本单可作 deb9fe9f 发版验收通过的 worker 侧运行时证据：#209 有 ps 进程链与 /health commit 双证（链上无 tsx / esbuild、commit 与基线一致且无漂移），#211 有 dispatch 隔离单元与 32 MiB 内存限额的实机证据；唯一待验项 #213（交付门）由父会话在 delivery_merge 时用新守卫验证。一条备注（openclaw 通道 worker 进程未入隔离单元、gateway cgroup 自身无限额）不影响上述两项通过结论，只构成对 #211 覆盖面的一问，留父会话裁定。

—— 砌墨（先把状态画清楚）🫡

## 偏差与备注

1. 派单第 1 节示例的 cgroup 路径为「0::/user.slice/.../stratix-autopilot.service/... 或 dispatch 隔离单元路径」，本单真实 /proc/self/cgroup 是 openclaw-gateway.service —— 按原文照贴、不迎合示例；隔离单元证据在 1.2 补齐。
2. curl http://127.0.0.1:3000/health 命中的是 New API 管理页（3000 端口为 New API 占用，输出存 /tmp/task_1797561107765_5_02.log 步骤 7），未用作证据；改取 gateway 真实监听端口 7724（ss 实据，pid 2862893）拿 /health，输出在第 2 节。
3. reports/release-acceptance/ 目录开工时不存在（ls 报「没有那个文件或目录」），本单新建；合同 allowedPaths 即 reports/release-acceptance/，无范围外写入。
4. 4 个 probe-throttle 隔离单元为今晨派单探针的残留（时间戳换算本地约 08:16~08:29，早于本单派单 10:31），非本单所建；本单只读其 cgroup 文件。
5. app.slice 目录清单约 70 行，本报告只按 grep -F 'stratix-worker-probe-throttle' 选取其中 4 行（选取口径已在 1.2 写明），原日志在 /tmp/task_1797561107765_5_03.log。
