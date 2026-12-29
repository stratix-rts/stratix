# Stratix 常驻进程性能基线报告（task_188 性能观测第一期）

> 采样时间：2026-12-30 06:15:03 – 06:16:09（Asia/Shanghai）
> 采样工具：`scripts/perf/sample-baseline.sh`（本次交付新增；纯只读：ps / /proc / systemctl --user，零信号、零重启、零配置改动）
> 数据文件：`reports/perf/baseline-20261230-061503.json`（机器可读，2 轮 74 条记录）+ 同名 `.md`
> 自检记录：`reports/perf/baseline-20261230-061739.{json,md}`（`--quick` 单轮骨架模式，退出码 0）
> 采样模式：完整 2 轮，轮间隔 60s，CPU% 为 2 秒窗口差分实测（另附寿命均值 pcpu 供对照）

---

## 1. 归属判断表

归属判断依据两路证据：① `/proc/<pid>/cgroup` 提取的 systemd --user 单元名；② 命令行特征（路径/入口脚本）归类。
特征匹配顺序经过修正：具体路径特征（如 `stratix-autopilot/dist/stratix-gateway`）先于宽泛特征（`openclaw`、`stratix-autopilot`），避免 worker brief 长文本或 `.openclaw` 路径前缀抢走归属。

| 归属 | 进程（证据） | RSS（轮1/轮2） | CPU%（2s 窗口） | 启动方式 | 判断依据 |
|---|---|---|---|---|---|
| OpenClaw 网关服务 | pid 3336658（MainThread，45 线程） | 2484MB / 2458MB | 12.5% / 13.0% | openclaw-gateway.service | cmdline `openclaw/dist/index.js gateway --port 18789`；cgroup=openclaw-gateway.service |
| OpenClaw 网关子进程 | pid 3336910（spawn-broker worker）、3336985、3717398/3722496/3727981/3743061/3775508（service-child-group-anchor，各 ~71MB） | 合计 478MB / 478MB | ~0–1% | openclaw-gateway.service | cmdline 含 `openclaw/dist/process/`；ppid 链指向网关 |
| OpenClaw 其它 | pid 3744374（openclaw CLI，124MB）、3336804（45MB）、3722503（bash）、2685615（systemd-inhibit，keep-awake） | 合计 179MB | ~0–0.5% | 混合（keep-awake 属 openclaw-keep-awake.service） | cmdline 含 openclaw 但非网关主入口 |
| Stratix autopilot 网关服务 | pid 3711944 | 405MB / 555MB | 2.5% / 50.5% | stratix-autopilot.service（transient，`npm run start:verified`） | cmdline `stratix-autopilot/dist/stratix-gateway/index.js`；单元 Memory=2.6G（peak 3.9G，high 5G，含子进程 jest） |
| Stratix 任务 worker/测试 | pid 3771935 等（task-workspaces 路径下的 node/jest 子进程，随派单生灭） | 122MB / 4MB（瞬时） | 1% / 0% | stratix-autopilot.service 派生 | cmdline 含 `stratix-autopilot-data/task-workspaces/` |
| jest 测试（瞬时负载） | 轮1 抓到 3 个（pid 3771988/3771989/3771924，其它任务正在跑 `jest src/stratix-gateway/...`）；轮2 已全部退出 | 轮1 合计 2912MB → 轮2 0MB | 轮1 合计 306%（145%/160%/0%） | autopilot 派生的测试 worker | cmdline `jest-worker`/`npmexecjests`；非驻留，属派单瞬时峰值 |
| Stratix UI/web 实例 | pid 3158840（stratix-ui-7723.mjs）+ 3158897（esbuild 22MB） | 345MB + 22MB（两轮稳定） | ~0–0.5% | stratix-web-7723.service（transient） | 单元名与 cmdline 双证；已运行 6h+，寿命 CPU 0.1% |
| opencode 服务 | pid 3214052 | 212MB（稳定） | ~0% | 无 systemd 单元（裸进程） | cmdline `@opencode/cli/bin/opencode.exe serve`；已运行 20 天 |
| Obsidian 编辑器（非 Stratix，仅参考） | electron 系列 7 个进程（含 1 个 `<defunct>`） | 合计 273MB | ~0% | open-synthesis-obs.service / 裸进程 | cmdline 含 obsidian user-data-dir；**不属 Stratix 观测范围，仅记录防误伤** |
| Electron 客户端（杂项） | electron 渲染/gpu/zygote 子进程 9 个 | 合计 44MB | ~0% | 混合 | cmdline `electron --type=`；多为 Obsidian/系统应用子进程 |
| EditHere 评审工具 | pid 179774 | 17MB | 0% | edithere-launch.service | 单元名直证；非 Stratix 常驻 |
| 未归类 | pid 2764（chrome_crashpad，3MB，OnePassword scope） | 3MB | 0% | app-com.onepassword… | 命中特征词但明显非 Stratix；保留原样不强行归类 |

**驻留进程 RSS 合计（剔除瞬时 jest 与参考项）**：OpenClaw 网关系 ~3.1GB + autopilot 网关 ~0.4–0.55GB + UI 实例 ~0.37GB ≈ **3.9–4.0GB**；加瞬时测试峰值时 autopilot 单元 cgroup 实测 peak 3.9G（上限 high=5G）。

---

## 2. 两轮对照（驻留大项）

| 进程 | 轮1 RSS | 轮2 RSS | Δ(60s) | 轮1 CPU窗口 | 轮2 CPU窗口 | 备注 |
|---|---|---|---|---|---|---|
| OpenClaw 网关 (3336658) | 2484MB | 2458MB | -26MB | 12.5% | 13.0% | 稳定高位，无 60s 内增长信号 |
| autopilot 网关 (3711944) | 405MB | 555MB | +150MB | 2.5% | 50.5% | 轮2 恰逢派单+jest 高峰，忙时增长属预期；泄漏判定需更长窗口（本期不下结论） |
| stratix-web-7723 (3158840) | 345MB | 345MB | 0 | 0.0% | 0.5% | 空闲驻留 |
| opencode (3214052) | 212MB | 212MB | 0 | 0.0% | 0.0% | 20 天空转 |
| jest 瞬时 (×3) | 2912MB | 0MB | -2912MB | 306% | 0% | 派单测试负载，生灭正常 |

---

## 3. 瘦身候选清单（按「预期收益 × 风险」排序，只列建议不实施）

| # | 候选 | 预期收益 | 风险 | 证据（数字） | 建议动作（未实施） |
|---|---|---|---|---|---|
| 1 | **OpenClaw 网关主进程 RSS 2.47GB** | 高（单进程占全场 ~60% 驻留内存） | 中（重启会打断在跑会话/派单，需选空档） | pid 3336658，运行 1 天 18h，RSS 2484→2458MB，45 线程，`--max-old-space-size=15964`；60s 窗口内无增长 | 先做 heap snapshot / 会话历史体量分析定位构成，再决定「定期重启空档」或「历史裁剪」；本期只记录 |
| 2 | **service-child-group-anchor 堆积（~71MB × 6+）** | 中（可回收 ~430MB） | 中（anchor 生命周期属网关进程管理，动它需读源码确认语义） | 轮1 抓到 6 个 anchor：elapsed 分别 1h21m / 1h05m / 49m / 14m / 3s / 0s，各 ~71MB，ppid=3336910（spawn-broker worker）——疑似每轮派单/服务调用派生一个、回收滞后 | 排查 anchor 的派生与回收路径（openclaw dist/process/supervisor），确认是设计驻留还是回收泄漏；本期只记录证据 |
| 3 | **jest 测试瞬时峰值 2.9GB / CPU 306%** | 中（削峰，避免逼近 autopilot cgroup high=5G） | 低（只影响测试并发度，不改产品） | 轮1 两个 jest-worker 各 1325/1502MB、CPU 145%/160%；单元 peak 3.9G | 评估 worker 沙箱内 jest `--maxWorkers` 限档或单 worker 内存上限（已有先例报告 reports/perf/worker-cgroup-limit-2026-12-18.md） |
| 4 | **stratix-web-7723 UI 实例空闲驻留 345MB** | 低-中 | 低（按需拉起即可，单元是 transient） | 运行 6h+，寿命 CPU 0.1%，RSS 两轮恒定 345MB | 改为按需启动/用后回收；或加空闲自动退出 |
| 5 | **opencode serve 20 天空转 212MB** | 低 | 低（非 Stratix 核心，但处置需 owner 确认用途） | pid 3214052，elapsed 20-14:19，寿命 CPU 0.2%，RSS 恒定 | 确认是否仍在用；不用则停。仅记录 |
| 6 | **失败单元残留（stratix-ui-7731/7732、stratix-web-lan-53317/7733）** | 极低（零 RSS，仅状态噪音） | 极低 | `systemctl --user list-units --state=failed` 实测 4 个 Stratix 相关 failed 单元 | `systemctl --user reset-failed` 清理；仅记录 |

**非候选（明确排除）**：Obsidian electron 系 273MB、EditHere 17MB、OnePassword crashpad 3MB——非 Stratix 常驻，不列入瘦身对象，仅防止后续采样误伤。

---

## 4. 疑似异常记录（只记录证据，不处置）

1. **electron `<defunct>` 僵尸**：pid 1852221（elapsed 15 天，RSS 0），父进程未回收。属 Obsidian 系，非 Stratix 范围，留档。
2. **anchor 堆积模式**（见候选 #2 证据行）：6 个同名 anchor 存活时长阶梯分布（1h21m→0s），符合「每轮派生、回收滞后」形态；60s 采样窗内不足以判定泄漏，需多轮长周期采样确认。
3. **autopilot 网关 60s +150MB**：与派单高峰同刻发生（CPU 50.5%），忙时缓冲增长属常见形态；单靠本期两轮数据不能判泄漏，不下结论。

---

## 5. 复跑方法

```bash
# 完整基线（2 轮，轮间隔 60s）
bash scripts/perf/sample-baseline.sh
# 快速自检（1 轮骨架，验收命令）
bash scripts/perf/sample-baseline.sh --quick
```

输出落 `reports/perf/baseline-<时间戳>.{json,md}`；同名结构、可重复执行、退出码 0。
可选参数：`--rounds N`、`--interval S`（默认 2 轮 / 60s）。
