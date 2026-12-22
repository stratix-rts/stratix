# 自动驾驶服务单元内存护栏（MemoryHigh / MemoryMax）

> 适用单元：`stratix-autopilot.service`（systemd **用户级 transient** 单元，跑 `npm run start:verified`）。
> 事故背景：2026-12-22 17:10:43 systemd-oomd 杀了本单元 35 个进程，单元 `Failed with result 'oom-kill'`。
> 配套脚本：[scripts/apply-autopilot-memory-guard.sh](../scripts/apply-autopilot-memory-guard.sh)（生成 / 校验 / 撤销 drop-in）。
> 配套报告：[reports/weak-model/task_1797964754328_9.md](../reports/weak-model/task_1797964754328_9.md)。
> 本单**零 src 代码改动**：只落启动脚本与文档。

---

## 0. 事故原话（先摆证据，再谈改法）

system journal 原文（`journalctl --since '2026-12-22 17:10:40' --until '2026-12-22 17:12:00'`）：

```text
2026-12-22T17:10:43+08:00 omarchy systemd-oomd[994]: Considered 714 cgroups for killing, top candidates were:
2026-12-22T17:10:43+08:00 omarchy systemd-oomd[994]:         Path: /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
2026-12-22T17:10:43+08:00 omarchy systemd-oomd[994]:                 Current Memory Usage: 1.4G
2026-12-22T17:10:43+08:00 omarchy systemd-oomd[994]: Marked /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service for killing due to memory pressure for /user.slice/user-1000.slice/user@1000.service/app.slice being 52.74% > 50.00% for > 20s with reclaim activity
2026-12-22T17:10:43+08:00 omarchy systemd[1156]: stratix-autopilot.service: systemd-oomd killed 35 process(es) in this unit.
2026-12-22T17:10:43+08:00 omarchy systemd[1156]: stratix-autopilot.service: Main process exited, code=killed, status=9/KILL
2026-12-22T17:10:43+08:00 omarchy systemd[1156]: stratix-autopilot.service: Failed with result 'oom-kill'.
2026-12-22T17:10:43+08:00 omarchy systemd[1156]: stratix-autopilot.service: Consumed 14min 42.051s CPU time over 2h 18min 28.984s wall clock time, 8.8G memory peak, 4K memory swap peak.
```

**读法（这三条决定改法）：**

1. **被杀的是「单元」，不是「整机」**：oomd 的判据是 **app.slice 这一层的内存压力**（52.74% > 50%，持续 > 20s），
   被选中的候选叶子 cgroup 是本单元 ⇒ 一次压力事件把 autopilot 整个服务带走（在途任务陪葬）。
2. **8.8G 是单元自己的账**（systemd 报的是单元 cgroup 的 `memory.peak`）。本单元的 worker 沙箱组
   `app.slice/stratix-worker-*` 是**单元组的兄弟**（见 `src/app/services/cli-transport/cgroup-limit.ts`
   的落点推导），**不在单元 cgroup 里** ⇒ 8.8G **不是** worker 内存叠加出来的，是 gateway 自身的占用。
3. **单元当时没有任何 systemd 层内存限额**：`memory.max=max` / `memory.high=max`（本次实测，见 §2.1）
   ⇒ 内核没有任何东西阻止它涨到 8.8G。

---

## 1. 护栏落点：三条路，建议 ①+③ 并用

现网的单元是 **transient**（`systemd-run --user --unit=stratix-autopilot …`），机器重启后不持久，
靠 `~/.config/systemd/user/stratix-autopilot.service.d/` 下的 drop-in 补齐持久属性。现有 drop-in 四件套：

| 文件 | 内容 |
|---|---|
| `creds.conf` | `LoadCredential=STRATIX_DSH_API_KEY:…` / `DEEPSEEK_API_KEY:…` |
| `override.conf` | `ExecStart=` 复位 + `exec npm run start:verified`（**注意：没有 `Restart=`**） |
| `probe.conf` | `Environment=STRATIX_PROBE_ENABLED=1` |
| `world.conf` | `Environment=STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world` |

### ① 零停机当场生效（推荐给「现在就加护栏」）

`systemctl set-property` 直接改**运行中**单元的资源控制，**不重启、不打断在途任务**：

```bash
systemctl --user set-property --runtime stratix-autopilot.service \
  MemoryHigh=6G MemoryMax=9G
```

### ② 单元 drop-in（持久化，跨重建）

```bash
mkdir -p ~/.config/systemd/user/stratix-autopilot.service.d
cat > ~/.config/systemd/user/stratix-autopilot.service.d/memory-guard.conf <<'EOF'
[Service]
MemoryAccounting=yes
MemoryHigh=6G
MemoryMax=9G
OOMPolicy=kill
ManagedOOMPreference=avoid
EOF
systemctl --user daemon-reload
```

各行含义：

| 行 | 为什么 |
|---|---|
| `MemoryAccounting=yes` | 显式开内存计账，避免 `DefaultMemoryAccounting` 的默认值随 systemd 版本漂移；不设则限额可能压根不生效 |
| `MemoryHigh=6G` | **软限**：超过就开始节流 + 回收，**不杀进程**。本单元 81% 的占用是可回收页缓存 ⇒ 这一刀主要是把页缓存还回去 |
| `MemoryMax=9G` | **硬限**：超过才由内核 OOM 杀，且只杀本单元。取值高于历史峰值 8.8G（见 §2.2） |
| `OOMPolicy=kill` | 内核 OOM 杀掉主进程后，把单元内剩余进程一并收掉 ⇒ 不留「半死不活」的残留（与 worker 组 `memory.oom.group=1` 同一哲学） |
| `ManagedOOMPreference=avoid` | systemd 262 的 `user.oomd_avoid` 降权：**没有别的候选时才轮到本单元** ⇒ 实现 §3 的击杀顺序。语义依据见 `src/app/services/cli-transport/oomd-exemption.ts`（`avoid`＝降权、`omit`＝直接不作为候选） |

> **最小形态**：只要派单合同要的 `MemoryHigh` / `MemoryMax` 两行时，把 drop-in 缩成
> `[Service]\nMemoryAccounting=yes\nMemoryHigh=6G\nMemoryMax=9G` 即可；
> `OOMPolicy` 与 `ManagedOOMPreference` 是为「击杀顺序」和「不留残骸」加的，可拆。

### ③ 启动合同源头（每次重建都带上）

现网重建单元的脚本是 `/home/hotjp/.openclaw/workspace/scripts/stratix-autopilot-restart.sh`
（经 python 传参重建 `systemd-run --user --unit=stratix-autopilot …`）。它**每次重建都会带上**
`<dataDir>/autopilot-unit-props.extra` 里的一行一条 `-p` 属性：

```bash
cat >> /home/hotjp/Work/stratix-autopilot-data/autopilot-unit-props.extra <<'EOF'
MemoryHigh=6G
MemoryMax=9G
EOF
```

⇒ 下次重建等价于 `systemd-run --user --unit=stratix-autopilot --property=MemoryHigh=6G --property=MemoryMax=9G …`。
`ManagedOOMPreference` 同样可以走 `-p`，但它**不保证**被 `systemctl set-property` 接受（set-property 的属性集是白名单），
所以只放 drop-in。

> **①②③ 的关系**：① 是「现在就护住」，② 是「跨重建留住」，③ 是「重建路径也带上」。
> 三者指向同一组数值，重复不冲突；建议 **②+③ 持久化 + ① 在无在途窗口当场打上**。

---

## 2. 取值论证：为什么是 `MemoryHigh=6G` / `MemoryMax=9G`

### 2.1 实测基线（2026-12-23，宿主 `omarchy`，systemd 262.1，cgroup v2 统一层级）

单元 cgroup：`/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service`

| 指标 | 实测值 | 读法 |
|---|---|---|
| `memory.max` | `max` | **无硬限**（事故前提） |
| `memory.high` | `max` | **无软限**（事故前提） |
| `memory.current` | 1906126848 B（1.78 GiB） | 当前占用 |
| `memory.peak` | 3103014912 B（2.89 GiB） | 本次开机（12-22 17:15 重启后）以来的峰值 |
| `memory.events` | `low/high/max/oom/oom_kill` 全 0 | 从未被限过、也从未触发过内核 OOM |
| `memory.stat` anon | 278855680 B（266 MiB，15%） | 进程堆 |
| `memory.stat` file | 1560018944 B（1.45 GiB，**81%**） | **可回收页缓存**（读 node_modules 2.7 GB / dist 1.5 GB / 93 GB 工作区） |
| `memory.oom.group` | `0` | 内核 OOM 默认只杀组里**一个**进程 |
| 单元 cgroup 内进程数 | 7 | gateway 自身那一棵树 |

旁证（app.slice 那一层）：

| 指标 | 实测值 |
|---|---|
| `app.slice` `memory.current` | 25776410624 B（24.0 GiB） |
| `app.slice` `memory.peak` | 56582287360 B（52.7 GiB） |
| `app.slice` worker 组数量 | 1137 个 `app.slice/stratix-worker-*`（与单元组**兄弟**） |
| worker 组当前合计 | 744542208 B（710 MiB） |
| 主机内存 | 62 GiB 总 / 21 GiB 已用 |

worker 侧既有护栏（`src/app/services/cli-transport/cgroup-limit.ts`，journal `[worker-cgroup-limit] applied` 实测）：
`memory.max=3221225472`（3 GiB）、`memory.high=2147483648`（2 GiB）、`memory.oom.group=1`、`user.oomd_omit` 已打。

### 2.2 `MemoryHigh=6G`：先压，不杀

- **下限（不能低于）**：本单元自身峰值的已知上界是 **8.8 GiB**（12-22 事故），2026-12-18 的
  `reports/perf/rss-composition-2026-12-18.md` 还记录过 4.35 GiB 的单元级 peak。
  ⇒ `MemoryHigh` 取 **≤ 8 GiB**，否则这刀要么形同虚设、要么把正常负载判成越界。
- **上限（不宜高于）**：`MemoryHigh` 的语义是**节流 + 回收**，踩上去的代价是 worker 吞吐下降
  （`reports/ops/idle-vs-silent-cpu-20261219.md` 实测过 `memory.high` 顶穿 776312 次的回收抖动）。
  取 8 GiB 时，8.8 GiB 的事故峰值离阈值只剩 0.8 GiB ⇒ 事故当天这刀必然踩穿、必然进入节流态。
  取 6 GiB 时，离事故峰值还有 2.8 GiB 的缓冲。
- **为什么 6 而不是 8**：6 GiB = 当前单元峰值的 **2.07 倍**、事故峰值的 **0.68 倍**。
  它的定位是「把**可回收**的那部分压回去」，而不是「把常驻占用压下去」——
  本单元 81% 是 file（可回收）⇒ 压到 6 GiB 时内核回收页缓存就能达标，**不需要杀掉任何进程**。
- **为什么 6 而不是 4**：4 GiB 贴着 2026-12-18 那次 4.35 GiB 的历史峰值 ⇒ 正常负载就骑在阈值上，
  长期处于节流态（回收抖动重、worker 慢）。6 GiB 给的是「高于常态、低于事故态」的窗口。

### 2.3 `MemoryMax=9G`：兜底，不是「省内存」

- **必须高于历史峰值 8.8 GiB**：硬限一旦低于已知峰值，护栏就会把一次**可恢复的压力事件**变成**服务中断**——
  事故当天 8.8 GiB 时若 Max=8G，内核会当场 OOM 杀本单元，服务照样死（只是死法从 oomd 换成内核 OOM）。
  ⇒ `MemoryMax` 的语义是「**不许越过已知坏包络**」，不是「要压到多少」。
- **9 GiB = 8.8 GiB × 1.02**：刚好高过事故峰值一档，**不构成对正常峰值的削减**。
- **与整机余量的关系**：9 GiB（单元）+ 4 路 worker × 3 GiB（12 GiB）= 最坏 21 GiB，
  占 62 GiB 主机内存的 34% ⇒ 留足了 app.slice 其它成员（chromium / openclaw 等）与内核回缓存的余量。
- **踩到硬限的后果可控**：只杀本单元（内核 MEMCG 只在本 cgroup 内选进程；`OOMPolicy=kill` 收干净），
  **不牵连 app.slice 其它服务**——这正是 12-22 那次「35 个进程一起没」的对照组。

### 2.4 覆盖边界（必须写清楚，别把护栏说过头）

单元的 `MemoryHigh`/`MemoryMax` **只管单元 cgroup 及其后代**。
worker 沙箱组 `app.slice/stratix-worker-*` 是**单元组的兄弟**（`cgroup-limit.ts` 的设计：
单元组有直属进程、不能再加 memory 控制器 ⇒ worker 组只能落在 `app.slice` 下当兄弟）：

> ⇒ **worker 的 3 GiB×4 不在单元的 9 GiB 栅栏里**。worker 那一侧的防线是它自己的
> `memory.max=3G`（内核 MEMCG，组内 OOM，`memory.oom.group=1` 整组死）+ `user.oomd_omit`（oomd 不选它）。
> 单元这一侧的 6G/9G 管的是**gateway 自身 + 其后代 + 页面缓存**。
> 两者是**互补的两道**，不是同一道护栏的两个参数。

---

## 3. 击杀顺序：先压 worker，服务单元最后

### 3.1 三层防线（谁先死、怎么死）

| 层 | 机制 | 阈值 | 死谁 | 影响面 |
|---|---|---|---|---|
| L1 worker 组 | 内核 MEMCG（`memory.max` + `memory.oom.group=1`） | 3 GiB（high 2 GiB） | **只杀该 worker 组内全部进程** | 单轮任务死；gateway 与服务单元**不受影响** |
| L2 兄弟 scope | systemd-oomd 压力击杀 | app.slice 压力 > 50% 持续 > 20s | chromium 等**非 omit** 候选叶子组 | 别的应用被杀（本单元若 `avoid` 则排在后面） |
| L3 服务单元 | 内核 MEMCG 硬限（`MemoryMax`） | 9 GiB | **只杀本单元** | autopilot 服务重启；在途任务需重派 |

补充：worker 组带 `user.oomd_omit` ⇒ **systemd-oomd 永远不会选它**（oomd 判据是 PSI 压力，与 `memory.max` 无关；
这正是 `oomd-exemption.ts` 记录的两起 exit=137 事故的根因）。

### 3.2 加了护栏后的预期顺序

1. **worker 跑飞** → L1：内核在**该 worker 组内** OOM → `memory.oom.group=1` ⇒ 整组被杀 →
   这一轮照既有语义结算（传输层非零退出），**服务单元毫发无损**。
2. **app.slice 整体压力高** → L2：oomd 在**非 omit** 的候选里挑（chromium scope 等）；
   本单元因 `ManagedOOMPreference=avoid` 降权，**排不到第一**。
3. **本单元自己涨到 6 GiB** → `MemoryHigh` 触发：内核节流 + 回收页缓存（**不杀进程**），
   同时 app.slice 的压力被这一刀卸掉一部分 ⇒ 压力事件大概率**不再升级**。
4. **本单元硬涨到 9 GiB** → L3：内核 OOM 只杀本单元，`OOMPolicy=kill` 收干净 ⇒
   服务重启、**app.slice 其它服务不受牵连**（这是与 12-22 事故最大的差别）。

### 3.3 怎么认出是哪一层动的手（journal 特征）

| 现象 | 判读 |
|---|---|
| `[worker-cgroup-limit] triggered reason=oom_kill cgroup=…/stratix-worker-*` | L1：单个 worker 被打死，服务还活着 ⇒ **不用重启服务** |
| `systemd-oomd: Marked …/stratix-autopilot.service for killing due to memory pressure` | L2/L3 前兆：单元被选为候选 ⇒ 立刻查 `memory.current` 与 `app.slice` 压力 |
| `stratix-autopilot.service: Failed with result 'oom-kill'` + `systemd-oomd killed N process(es) in this unit` | 单元被 oomd 杀了 ⇒ 走 §4 恢复 |
| `stratix-autopilot.service: Main process exited, code=killed, status=9/KILL` + `memory.events` 里 `oom_kill` 计数非 0 | L3：内核硬限生效 ⇒ 护栏按设计工作，查为什么没被 `MemoryHigh` 拦下 |
| `memory.events` 里 `high` 计数持续增长但 `oom` 为 0 | L3 的第一档：正在被节流 ⇒ **该扩容或压负载**，还没到要死的那一步 |

---

## 4. 恢复步骤

### 4.1 现状：oom-kill 之后**不会**自动拉起

现网 `~/.config/systemd/user/stratix-autopilot.service.d/override.conf` 里**只有 `ExecStart=` 复位，没有 `Restart=`**：

```ini
[Service]
ExecStart=
ExecStart=/bin/bash -c 'export STRATIX_DSH_API_KEY="$(cat /home/hotjp/.openclaw/newapi-key)"; exec …/npm run start:verified'
```

⇒ 单元被杀后停在 `failed`，**NRestarts 不会涨、不会自愈**。
12-22 事故实测：17:10:43 被杀 → 17:15:41 才重新起来（**空窗 4 分 58 秒**），那段空窗期间自动驾驶完全停摆。

> **建议（不在本单写域内，由 owner / 父会话在无在途窗口执行）**：在同一份 `override.conf` 里补
> `Restart=always` + `RestartSec=5`，让被杀后能自动拉起（`docs/GETTING-STARTED.md` §1.3 已记载这条口径与实测：
> 没配时 `kill -9` 后单元宕在 failed、NRestarts=0 不自动拉起；配上后 8 秒内自动拉起）。
> 补这一行时**顺带**把 `MemoryMax` 的兜底价值接上：自动拉起 ≠ 不用管内存，只是不再空窗 5 分钟。

### 4.2 重启服务（两条路径）

```bash
# 路径 A：单元还在（只是 failed）—— 最快，不重建、不改检出
systemctl --user start stratix-autopilot.service
systemctl --user show stratix-autopilot.service -p ActiveState -p SubState -p NRestarts
curl -fsS http://127.0.0.1:7724/health
```

```bash
# 路径 B：单元已被 GC（transient 不持久，LoadState=not-found）—— 走现网重建脚本
#   （它会带上 autopilot-unit-props.extra ⇒ §1③ 的护栏自动跟着重建生效）
/home/hotjp/.openclaw/workspace/scripts/stratix-autopilot-restart.sh <commit-sha>
```

> **不要**用 `systemctl --user restart` 去做「带新 drop-in 的一次重启」——transient 单元的 drop-in
> 只在单元**重建**时重新装载；`restart` 复用同一个 transient 单元定义，**新的 `MemoryHigh`/`MemoryMax` 不会生效**。
> 要让 drop-in 生效，走路径 B（重建）或路径 ①（`set-property` 直接改运行中单元）。

### 4.3 在途任务怎么重派

服务起来后，**gateway 的开机对账会自动兜住大部分**（12-22 事故实测的原文行）：

```text
[task-service] 开机重新入队 1 条排队任务：task_1797929190750_16
[orphan-reconcile] 转待续 1 条（task_1797929190750_16）
[lost-session-residue] 清单投递（task=task_1797929190750_16）结局：delivered
[service] 启动对账：打捞 6 条、判死 2 条、孤儿 worktree 0 条、判死后仍在跑 1 条
[service] 对账判死回执：2 条已留痕（审计已追加）
```

对应关系（读 `src/app/services/task-service.ts` `requeueOnBoot` 与
`src/app/services/persistence/instance-loader-node.ts` 的 `orphan-reconcile`）：

| 任务原态 | 谁处理 | 动作 |
|---|---|---|
| 排队中 | `requeueOnBoot` | 自动重新入队（进泵） |
| 在跑（执行体随服务一起死） | `orphan-reconcile` | 自动转「待续」⇒ 重新派发 |
| 会话残留 | `lost-session-residue` | 投递清单，交接给新会话 |
| 兜不住（执行体没了、租约失联） | `orphan-task-reconcile` | 落 `failed` + 审计留痕 ⇒ **要人工/父会话重派** |

⇒ **要人工介入的只有「判死」那一批**：日志里 `[service] 启动对账：… 判死 N 条` 的那 N 条，
由父会话用 MCP 工具重派（`stratix_task_assign` 重新下单；`stratix_task_steer` 给还在跑的任务补授权/延时；
`stratix_task_list` / `stratix_task_status` 查账）。
工具清单见 `docs/MCP-SPEC.md` §2.2 / §2.44 / §2.53。

### 4.4 守望会话

守望脚本 `/home/hotjp/Work/stratix-autopilot-data/autopilot-watch.sh` 盯的是 **4 条在途任务**
（同时也是「在制上限 4」的实证出处）——它靠 `stratix_task_status` 查账，
**服务停摆期间它只会一直轮询直到 45 分钟兜底超时** ⇒ 服务恢复后守望仍能读到终态，不会丢。

---

## 5. 生效验证

### 5.1 主判据（有效值，权威）

```bash
systemctl --user show stratix-autopilot.service -p MemoryHigh -p MemoryMax
# 期望（systemd 以**字节**回显，不回显 6G/9G 字面量）：
#   MemoryHigh=6442450944      # = 6 GiB
#   MemoryMax=9663676416       # = 9 GiB
# 未加护栏时长这样（infinity = 无上限）：
#   MemoryHigh=infinity
#   MemoryMax=infinity
```

### 5.2 辅助判据

```bash
# ① drop-in 是否被 transient 单元装载（看行，不看值）
systemctl --user cat stratix-autopilot.service | grep -E 'MemoryHigh|MemoryMax|MemoryAccounting'

# ② 单元 cgroup 侧的直接事实（不依赖 systemd）
CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
cat $CG/memory.max $CG/memory.high     # 期望：6442450944 / 6442450944 起步，max 降到 9663676416
cat $CG/memory.events                  # high/max/oom/oom_kill 计数：踩到就会长
```

> **口径**：`systemctl show` 对 `MemoryHigh`/`MemoryMax` 回显**字节数**（`6G` ⇒ `6442450944`）。
> 看到字节值不是异常，是 systemd 的正常归一化。

### 5.3 压测口径（**不要**在有在途任务时做）

别用「真把服务压到 9G」来验护栏——那会杀掉现役服务。验「生效」用 §5.1/§5.2 的只读口径；
验「会不会误伤」用**只读推演**：把 `memory.current` 与 §2.1 的基线对，
确认 1.78 GiB 的常态离 6 GiB 有 3.2 GiB 余量（≈ 2.1 倍）。

---

## 6. 回滚

```bash
# 撤 drop-in（持久化的那一半）
rm -f ~/.config/systemd/user/stratix-autopilot.service.d/memory-guard.conf
systemctl --user daemon-reload

# 撤运行中单元上的限额（即时的那一半）
systemctl --user set-property --runtime stratix-autopilot.service MemoryHigh=infinity MemoryMax=infinity
```

回滚后**必须**复核：`systemctl --user show stratix-autopilot.service -p MemoryHigh -p MemoryMax` ⇒ 两个 `infinity`。

---

## 7. 本单边界（明确不做的事）

- ❌ **不改 src 代码**：护栏全部落在 systemd 层（drop-in / `systemd-run --property`），一行 TS 都没动。
- ❌ **不重启现役服务**：本单只产出生成物与命令；应用由父会话在**无在途窗口**执行。
- ❌ **不碰 owner 的 dev 实例**：只针对 `stratix-autopilot.service`（生产检出 `/home/hotjp/Work/stratix-autopilot`）。
- ❌ **不改 `app.slice` 的 oomd 全局策略**：`ManagedOOMPreference=avoid` 只挂在**本单元**上，
  不动 app.slice / user.slice ⇒ 别的应用的压力击杀行为不变。
- ❌ **不动 worker 侧的 3 GiB 限额**：那是 `cgroup-limit.ts` 一处说了算的口径，本单不碰。
- ❌ **不 push / PR / merge**：改动只落在本任务 worktree。
