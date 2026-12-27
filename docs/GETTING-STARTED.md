# Stratix 上手手册：从零到首单（新手视角）

> 面向第一次接触 Stratix 的人：装起来、跑起来、配一个 worker 池、入队第一单、看它被认领交付、然后会观测、会发版回滚。
> 写法纪律：**每一步都给可复制的命令与真实输出**；本文没有的漂亮话不写。
>
> **走查声明（2026-12-11，本手册写作时）**：新手流程按「假装第一次用」真实走过一遍 ——
> - **已验证（隔离实例）**：在一台隔离实例上（临时目录当数据目录、独立端口、一次性 git 仓库当项目根）真实跑通全链：driver 接管 → 配池 → 入队 → 四拍认领交付 → 门禁 → 交付后评审入池 → 观测五件。文中标注「✅ 已验证」的输出都是当时抓的原样（id / 时刻按当次实录，你跑出来的 id 会不同）。
> - **已验证（生产只读）**：对生产实例（`127.0.0.1:7724`）只做了读操作：`/api/tasks`、`stratix status`、`task list / show`、`sac-release smoke`、systemd 属性读取。
> - **未验证**：会改生产状态的操作一律没在生产上跑（生产入队、`sac-release release / rollback`、systemd 单元重建）；开发形态启动（`npm run dev` / `electron:dev`）未在本文走查中启动。这些步骤的命令形状逐字对过对应文档与脚本，标「⏳ 未验证」。

---

## 0. 30 秒总览

Stratix 是**本地多 agent 工作台**：一个常驻网关进程（service）持有引擎与数据库，对外开三条通路 ——
MCP 工具面（给 agent / CLI 调）、HTTP API（给界面 / 脚本）、WebSocket（给界面推世界态）。
活（任务）由人或副驾**入队**，池里的 worker（CLI agent 会话）**认领**后干，交付过**门禁**（真实跑验证命令）才算数。

| 你要碰的东西 | 端口 / 位置 | 说明 |
|---|---|---|
| MCP 工具面（HTTP） | `http://127.0.0.1:<PORT>/mcp` | 生产 `PORT=7724`；开发缺省 `7524`；只绑回环 |
| HTTP API | `http://127.0.0.1:<PORT>/api/…` | 冒烟口 `GET /api/tasks`；`GET /health` 健康检查 |
| WebSocket | `ws://127.0.0.1:<WS_PORT>` | 生产 `WS_PORT=7725`；开发缺省 `7525` |
| Web 界面（开发） | `http://127.0.0.1:7523` | vite dev server，`/api`、`/ws` 代理到后端 |
| stratix CLI | `<repo>/scripts/stratix-cli.mjs` | 十命令薄壳，HTTP MCP 唯一后端，零模型调用 |
| 数据目录 | `STRATIX_DATA_DIR`（绝对路径） | SQLite + 各类账本 / 登记 / 工作区都在这棵树里 |

一张图（MCP 与 service 同进程，工具看见的是真状态）：

```
浏览器 / Electron ──HTTP API──┐
CLI agent / curl ──/mcp───────┤→ gateway 进程 = service（core 状态机 + SQLite 独占写）
worker（openclaw exec 等）────┘         │
                                       └─ 调度泵按节拍签票叫醒池里的 worker
```

---

## 1. 安装与启动

### 1.1 工具链（⏳ 全新机器未验证；本检出按此口径运行 ✅）

仓库固定 Node **23.11.1** / npm 10.9（`.nvmrc` 与 `.mise.toml` 都已写好）：

```bash
nvm use            # nvm 用户
# 或：mise install；之后所有命令用 mise exec -- <命令> 前缀
npm ci
npm run doctor     # 工具链自检（端口 / 依赖 / 目录）
```

> 本手册写作时的检出是用 `cp -al` 从主检出硬链接复制的 `node_modules`（没有重新 `npm ci`）；
> `npm ci` 全新安装这条没在走查里跑过，但它是仓库 Quick Start 的标准入口。
> 注意克隆 / 硬链接来的 `node_modules/@stratix-rts/task-engine` 可能仍是指向源检出的软链 ——
> typecheck 会读别家的陈旧 dist，重指到本检出再 `npm run build:task-engine`。

### 1.2 开发形态（⏳ 未在走查中启动；端口与数据目录口径已核对启动器源码 ✅）

```bash
npm run dev              # backend(7524) + frontend(7523)
npm run electron:dev     # Electron 壳 + backend + frontend（三合一，推荐）
npm run demo             # 隔离数据 + 离线 CLI，不调用真实模型 —— 没有凭据时先玩这个
```

**先钉数据目录再启动**（重要）：启动器不设 `DATA_DIR` 时按「`<cwd>/stratix-data` 存在则用之，否则 `~/.local/share/stratix`」解析 —— 后者往往是一台旧库（旧 schema），引擎开库会做迁移。开发演练请显式给一个独立目录：

```bash
export DATA_DIR=$HOME/stratix-dev-data    # 绝对路径；生产用 STRATIX_DATA_DIR，见 §1.4
npm run dev
# 就绪判据：curl -fsS http://127.0.0.1:7524/health → {"status":"ok",...}
```

停：`npm run dev:stop`（只清理本启动器登记的进程树）；端口占用看 `npm run dev:ports`。

### 1.3 生产形态：systemd 用户级服务（生产实测 ✅ 状态读取；重建命令 ⏳ 未验证）

生产部署 = 一个**注册 worktree 检出**（如 `/home/hotjp/Work/stratix-autopilot`）+
systemd **用户级 transient 单元**跑 `npm run start:verified`（构建校验后起网关）：

```bash
systemctl --user show stratix-autopilot.service -p ActiveState -p SubState -p NRestarts
# ActiveState=active
# SubState=running
# NRestarts=1
curl -fsS http://127.0.0.1:7724/api/tasks     # 冒烟口：success=true + data.tasks 数组
```

单元不存在（新机器 / transient 不持久，机器重启后需重建）时按 [SAC-RELEASE.md](SAC-RELEASE.md) §4 的样子重建：

```bash
systemd-run --user --unit=stratix-autopilot \
  --setenv=PORT=7724 --setenv=WS_PORT=7725 \
  --setenv=STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
  --setenv=STANDALONE_MODE=true \
  --working-directory=/home/hotjp/Work/stratix-autopilot \
  npm run start:verified
```

> 现网这台的真实单元比上面多两样（读 `systemctl --user cat stratix-autopilot.service` 可见）：
> `LoadCredential=STRATIX_DSH_API_KEY:<密钥文件>`（敏感值不进单元文件，凭据只走进程环境）与
> `STRATIX_DSH_RUNNER` / `STRATIX_DSH_MODEL_ENDPOINT` 等评审模型端点环境。

**Restart=always（崩溃自动拉起）**：transient 单元本身不带 Restart 策略，靠 override 补（持久化在
`~/.config/systemd/user/stratix-autopilot.service.d/override.conf`，重建单元后要确认它还在）：

```bash
mkdir -p ~/.config/systemd/user/stratix-autopilot.service.d
printf '[Service]\nRestart=always\nRestartSec=5\n' \
  > ~/.config/systemd/user/stratix-autopilot.service.d/override.conf
systemctl --user daemon-reload
```

实测口径（见 `reports/sac/T35-crash-drill.md`）：没配 override 时 `kill -9` 后单元宕在 failed、
NRestarts=0 **不自动拉起**；配上后复测 8 秒内自动拉起、API 恢复、NRestarts +1。
`journalctl --user -u stratix-autopilot.service` 看服务日志。

### 1.3.1 单元内存护栏（MemoryHigh / MemoryMax）

自动驾驶服务单元自身**没有 systemd 层内存限额**（实测 `memory.max=max` / `memory.high=max`）：
2026-12-22 17:10:43 systemd-oomd 因 app.slice 内存压力（52.74% > 50%，持续 > 20s）把本单元
选为候选并杀掉 35 个进程，单元 `Failed with result 'oom-kill'`，在途任务陪葬（journal 原文见
[scripts/start-autopilot-memory-guard.md](../scripts/start-autopilot-memory-guard.md) §0）。

护栏取值与落点（**先压 6G / 兜底 9G**，另有击杀顺序与恢复步骤）：

```bash
# ① 零停机当场生效（不重启、不打断在途任务）
systemctl --user set-property --runtime stratix-autopilot.service \
  MemoryHigh=6G MemoryMax=9G

# ② 持久化（跨单元重建；drop-in 生成物见 scripts/apply-autopilot-memory-guard.sh --install）
#    ~/.config/systemd/user/stratix-autopilot.service.d/memory-guard.conf
#    [Service] / MemoryAccounting=yes / MemoryHigh=6G / MemoryMax=9G / OOMPolicy=kill / ManagedOOMPreference=avoid

# ③ 启动合同源头（stratix-autopilot-restart.sh 每次重建都带上这两行）
#    <dataDir>/autopilot-unit-props.extra 追加：MemoryHigh=6G / MemoryMax=9G
```

生效验证：`systemctl --user show stratix-autopilot.service -p MemoryHigh -p MemoryMax`
⇒ 期望 `6442450944` / `9663676416`（systemd 以**字节**回显，不回显 6G/9G 字面量）。

> **注意**：transient 单元的 drop-in 只在单元**重建**时重新装载 ⇒ `systemctl --user restart` **不会**
> 让新的限额生效（它复用同一个 transient 单元定义）；要么走 `set-property`（①），要么重建单元。

### 1.4 数据目录（已核对解析契约 ✅）

`STRATIX_DATA_DIR`（绝对路径）> `DATA_DIR` > legacy `<cwd>/stratix-data`（存在才用）> 平台目录
`~/.local/share/stratix`。生产必须给 service（与界面进程）配**同一个绝对路径**。
它只统一物理位置，不会自动搬迁已分叉的库 —— 详见 [DATA-DIR-OWNERSHIP.md](DATA-DIR-OWNERSHIP.md)。
本手册后面所有「`<dataDir>`」都指这个目录。

---

## 2. 配池（派单策略 + worker 组 + 模型映射）

配池 = 三件事：**① 认领 driver**（谁有权改配置）→ **② 派单策略**（池怎么排、谁先领）→ **③ 能力登记表**（每个 worker 会什么、在哪个池、并发几）。
没有 ②③ 引擎按「空池策略」运行：一切照常，只是泵无人可派。

### 2.1 先认领 driver（✅ 已验证 —— 不做这步后面全是 `driver_not_active`）

MCP 工具面按「端点身份」判 driver 授权：公共端点的身份是 `external:mcp`。
**新手最稳的开局：把 `external:mcp` 认领为活跃 driver** —— 之后 CLI 四拍、配置工具全部顺滑，无需任何 `--driver` 旗标：

```bash
curl -fsS -X POST http://127.0.0.1:7724/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"stratix_driver_claim",
       "arguments":{"instance":"wsp_sandbox","driver":"external:mcp"}}}'
# {"ok":true,"data":{"instance_id":"wsp_sandbox","driver":"external:mcp",
#  "previous_driver":"ui-copilot","changed":true}}
```

> - 缺省项目实例 id 是 `wsp_sandbox`（隔离实例与生产同名）。拿不准就先调
>   `stratix_driver_status` 看登记，或随便发一个写工具 —— 拒绝文案里会写明项目名与活跃 driver。
> - 想用别的 driver 名（比如 `external:我的编排器`）也行，但**之后每个无票调用都要显式带它**，
>   而 CLI 的 `complete` / `fail` 没有旗标可带（见 §8 踩坑 1）。人机混用时认领 `external:mcp` 最省心。
> - 交还内置副驾：`stratix_driver_claim {"driver":"ui-copilot"}`。

### 2.2 派单策略（✅ 已验证；两段式 set + 审计账本）

策略落在 `<dataDir>/dispatch-policy.json`，改它的唯一入口是 MCP 工具
`stratix_dispatch_policy_set`：**不带 `confirm` 只预览 diff，带 `confirm` 才落盘**；每次落盘追加一行审计到
`<dataDir>/dispatch-policy-audit.jsonl`。先看现状：

```bash
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"stratix_dispatch_policy_get","arguments":{}}}'
```

没配过时回 `source:"default"` 的空池策略（`pools` / `weights` / `budgets` 全空、`balance:"cheapest-first"`）。
改策略**必须整份合法** —— 校验不补缺省，漏一个键整份被拒（实测漏 `priority.byKind` 被拒：
「调度策略不合法，没有落盘：priority.byKind 缺失」）。所以流程是 **get 拿现状 → 改字段 → set 带 confirm**。
定义一个演示池 `local`（跑 glm 系模型、并发 2）：

```bash
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"stratix_dispatch_policy_set",
       "arguments":{"reason":"新手演练：定义 local 池","confirm":true,
       "policy":{"version":1,
         "pools":{"local":{"modelFamilies":["glm"],"concurrency":2}},
         "priority":{"default":["local"],"byKind":{}},
         "reserve":{},"claimGraceMs":60000,"balance":"cheapest-first",
         "weights":{},"budgets":{},"unmatchedTimeoutMs":600000,"respectPoolHint":false,
         "tierFloor":{"simple":["simple","medium","hard","unknown"],
                      "medium":["medium","hard"],"hard":["hard"]}}}}}'
# {"ok":true,"data":{"status":"policy_applied","actor":"external:mcp",...}}
```

策略怎么起作用（调度泵每拍读它，详见 [SAC-PUMP.md](SAC-PUMP.md)）：
`priority.default` 定池次序（`cheapest-first` 下前一个池用满才轮到下一个）；`reserve` 把强池留给指定 kind；
`weights` + `balance:"weighted"` 按比例分摊；`budgets.*.perHour` 是池的时预算；
`tierFloor` 是档位地板（任务难度 vs worker 能力档）；`claimGraceMs` 是入队后首选池的优先认领窗口。

### 2.3 能力登记表：worker 组与模型映射（✅ 已验证）

每个 worker 用 **`<通道>+<模型>`** 作键登记（这就是「模型映射」的落点），写池归属、并发、能力档与标签：

```bash
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"stratix_worker_profile_set",
       "arguments":{"key":"openclaw+newapi/glm-5.3-flash",
       "patch":{"competence":{"docs":"medium","code":"medium"},
                "labels":["kind:docs"],"pool":"local","concurrency":1}}}}'
# {"ok":true,"data":{"created":true,"record":{"key":"openclaw+newapi/glm-5.3-flash",
#  "pool":"local","concurrency":1,"labels":["kind:docs"],...}}}
```

- `pool` 必须逐字命中 §2.2 策略里已定义的池名，否则 `unknown_pool`（实测如此，回执还教你怎么补）。
- `labels` 必须在受控词表内（`stratix_label_define action=list` 看词表 / 加标签）；
  `competence` 四族（code / docs / ui / analysis）取 `simple / medium / hard / unknown`。
- 落盘 `<dataDir>/capability-registry.json`；证据（评测分数）不在这里写，只由评测流程写入。
- 读回：`stratix_capability_get`（单条）或 `action=list`。

### 2.4 配完池之后泵会做什么（✅ 已验证，含一次真实 spawn）

调度泵缺省**开**（节拍 10 秒；`STRATIX_DISPATCH_PUMP=0` 总闸关）。登记表一旦有对得上的 worker，
每拍它就会：给排队任务**签唤醒票**（票面任务 90 秒内只许被点名的 worker 领）→ 按通道**真叫醒 worker**
（当前接 openclaw 嵌入式 exec：`openclaw agent exec --cwd <任务worktree> --model … -- <开工prompt>`）。
隔离走查里这一幕真实发生了：泵给演示任务起了真 openclaw 进程（因沙箱没配模型端点而 exit=1，
泵如实记 `task.wake_failed` 并在下一拍重排，不影响队列）。含义：**配池 = 交出自动派单开关**。
想手动演练认领，把 `<dataDir>/capability-registry.json` 暂时挪走（泵每拍重读，不缓存），或等 90 秒软预留过期。

---

## 3. 建项目 / 入队首单

Stratix 里「项目」= **副本（instance）**，任务入队时落进当前活跃副本（回执 `instance_id` 可见）。
新手第一单推荐**拉取式（pull）任务**：只入队不点名，谁有空谁认领。

### 3.1 姿势一：MCP `stratix_task_enqueue`（✅ 已验证）

必填四件：`title`（≤80 码点单行）、`prompt`（SPEC 全文，与标题拼接 ≤20000 码点）、
`kind`（裸名字，如 `docs` / `tests`，须在词表内）、`delivery`（交付合同：`allowedPaths` 与
`verificationCommands` 都非空）。认领时引擎据 `delivery` 建隔离 worktree（基点 `base_ref`，缺省 `origin/master`）：
`verificationCommands` 一律从任务 worktree 的**仓根**执行 —— 路径按仓根写
（正例 `python3 scripts/tests/test_x.py`；反例 `tests/test_x.py`：缺 `scripts/` 前缀，
worker 在仓根按命令自验必失败；task_1797439388320_5 即因此好交付被判 failed）。
派单工具（scripts/stratix-dispatch.py）对这类缺前缀写法做启发式探测：仓根不可达而
`scripts/tests/`、`scripts/__tests__/`、`tests/` 之一确有同名文件 ⇒ 派单前 stderr
打警告放行（不拦派单、不改写命令；识别不出就不报）。

```bash
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"stratix_task_enqueue",
       "arguments":{"title":"给 README 补一行使用说明",
         "prompt":"在 README.md 末尾追加「## 用法」一节。不要改其他文件。",
         "kind":"docs","family":"docs","priority":"P2","base_ref":"main",
         "delivery":{"allowedPaths":["README.md"],
                     "verificationCommands":["git diff --check"]}}}}'
```

回执（✅ 实测，字段摘录）：

```jsonc
{ "ok": true, "data": {
  "task_id": "task_1797002268759_1", "status": "queued", "source": "pull",
  "instance_id": "wsp_sandbox", "priority": "P2",
  "workspace": { "base_ref": "main", "allowed_paths": ["README.md"],
                 "verification_commands": ["git diff --check"] },
  "pipeline": { "stage": "queued", "attempts": 0 },
  "poll":   { "tool": "stratix_task_status", "args": { "task_id": "task_…" } },
  "claim":  { "tool": "stratix_task_claim" } } }
```

常见拒收（都见过实测或与 SPEC 一致）：`unknown_label`（kind / 标签不在词表 → 先
`stratix_label_define`）、`driver_not_active`（§2.1 没做）、`task_capacity_exceeded`（每副本在办 100 上限）。

### 3.2 姿势二：Web 界面（⏳ UI 操作未逐点走查；入口与命令链路已核对代码 ✅）

```bash
npm run dev          # 或 npm run electron:dev；界面在 http://127.0.0.1:7523
```

界面里与任务有关的两条路（HUD 面板，见 `src/hud/panels/`）：

- **「派任务」表单（agent 侧栏）**：发的是 `task.assign` —— **推送式**，直接点名某个角色去干，
  不进池。适合「我就要这个人现在做」。
- **副驾（Atlas）对话**：副驾专用 MCP 端点（`/mcp/copilot`）白名单里有 `stratix_task_enqueue`
  （副驾只入队，不认领）—— 用自然语言跟副驾商量出一件活，让它入队进池。
- 入队后的任务在任务看板（task board）看相位流转。

### 3.3 入队之后会发生什么

1. 任务相位 `queued`，进当前副本的待领池，按 `priority`（P0–P3，缺省 P2）+ 入队时间排序；
2. 泵下一拍开始点名（§2.4）；没人能领且超过策略 `unmatchedTimeoutMs`（缺省 10 分钟）时记 `task.unmatched`，
   原因七取一（`tier` / `modality` / `label` / `pool` / `family` / `busy` / `mutex`）—— 这是「为什么没派出去」的权威答案；
3. 写范围互斥：`allowedPaths` 与任何**在办**任务前缀重叠的任务不会被认领（`scope_conflict`），排队等。

### 3.4 派单基线：本地合并未 push 时必须 `--base-ref` 钉本地头

派单 worktree 的基点缺省是 `origin/master`（对外安全缺省：未 push 的本地提交对外不可见）。
**基线漂移**陷阱：如果你刚在本地把活合进 master 但还没 push，`scripts/stratix-dispatch.py`
切出来的 worktree 停在旧基线上 —— worker 的改动引用不到你刚合入的新代码，验收命令会
全红，好交付被误判 failed（实证 `task_1797768477783_30`，2026-12-20）。派单预检对此有
**基线漂移警告**：未显式 `--base-ref` 且 `origin/master` 解析值 ≠ 本地 master HEAD 时，
stderr 打一行警告列出两侧短 sha；警告不阻断派单。碰到它就要钉本地头：

```bash
python3 scripts/stratix-dispatch.py assign \
  --instance <实例id> --character <角色id> --prompt-file <SPEC文件> \
  --base-ref master \
  --allowed-path <写范围> --verification-command <验收命令>
```

显式给了 `--base-ref`（哪怕是 `origin/master`）⇒ 调用方已自行选择基线，预检不再出警告。

---

## 4. worker 认领干活

### 4.1 stratix CLI 四拍（✅ 已验证 —— 隔离实例全链实录）

CLI 是零模型调用的薄壳（[SAC-MERGE-TRAIN](SAC-MERGE-TRAIN.md) 同款纪律；工具映射见
`reports/sac/E13-thin-cli.md`）。先给个顺手别名：

```bash
alias stratix='node /path/to/stratix/scripts/stratix-cli.mjs'
# 或一次性的：ln -s <repo>/scripts/stratix-cli.mjs ~/bin/stratix
export STRATIX_MCP_URL=http://127.0.0.1:7724/mcp   # 缺省即此，跨机才需要改
```

worker 在一个**自己的工作目录**里跑四拍（认领回执写进 `<cwd>/.stratix/session.json`，0600）：

```console
$ stratix ready                       # 第一拍：看有什么可领（claim:false，不认领）
待领候选 1 条（池里共 1）：
  1. task_1797002268759_1 [docs/P2] 给 README 补一行使用说明（排队 4s）
下一步：stratix claim 认领（带 --ticket 用泵签的票，或自报 --worker-id）

$ stratix claim --worker-id worker-1  # 第二拍：认领（原子；回执落 .stratix/session.json）
已认领 task_1797002268759_1（identity=driver-fallback，worker=worker-1，epoch=1）
工作区：/…/task-workspaces/task_…/worktree（分支 stratix/task_…，基点 771aee0）
租约至：2026-12-11 23:32:55 —— 到期前跑 stratix heartbeat 续租
令牌：st_u0t…2CC8（全文已存 …/session.json，后续拍自动带上）
验收命令：git diff --check
----- SPEC -----
# 给 README 补一行使用说明
…

$ stratix heartbeat                   # 第三拍：续租（缺省租约 15 分钟，续租不改 epoch）
已续租 task_1797002268759_1：租约至 2026-12-11 23:32:58（epoch 不变 = 1）

$ # …… 在工作区里干活：改文件、commit（干活本身用你自己顺手的工具）……

$ stratix complete --summary "README.md 已补「用法」一节；git diff --check 干净。"
已交付 task_1797002268759_1，status=completed，stage=delivered，epoch=1，identity=driver-fallback
会话已关闭（session.json 已清理）
```

干不下去就**报失败**退出（第五拍，与 complete 同级；原因码五取一
`spec_unclear / cannot_reproduce / out_of_scope_blocked / environment / other`）：

```console
$ stratix fail --reason out_of_scope_blocked --detail "要走查的改动不在本任务范围内"
已报失败 task_…，status=failed，epoch=1，identity=driver-fallback
会话已关闭（session.json 已清理）
```

要点：

- **租约过期**会被标过期并 `claim_epoch +1` —— 旧 epoch 的 heartbeat / complete / fail 一律作废
  （fencing）。挂着超过 15 分钟的活要记得 heartbeat。
- **`scope_token` 是凭据**（`st_…`，明文只在认领回执里出现一次）：后续调用只能动这一条任务、
  只能调作用域白名单里的工具。人话输出里永远脱敏，`--raw` 才透全量。
- **回合结束 ≠ 交付**：worker 进程退出而没显式 complete / fail，任务按
  `failed (worker_exited_without_result)` 收尾并 `attempts+1`。
- 幂等：同一张票 / 同一 worker 重复 claim，回的是**同一份回执**，不会领出第二条任务。

### 4.2 MCP 两姿势（✅ 形状对 SPEC 核对；票姿势在隔离实例按泵日志验证过签发）

直接调 MCP 工具（自己写编排时）：

| 姿势 | 身份 | 适用 |
|---|---|---|
| **带唤醒票** | `wake_ticket`（泵叫醒时只给被叫 worker 的那份；票就是身份，不问 driver） | 泵自动派单链路（生产常态） |
| **无票自报** | `worker_id` + driver 授权回退（要求该 driver 是项目活跃驱动者） | 人 / 脚本手动认领（§2.1 认领 `external:mcp` 后即可裸用） |

```bash
# 只看候选（也要身份：候选对每名 worker 不一样）
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"stratix_task_claim",
       "arguments":{"claim":false,"worker_id":"worker-1","limit":3}}}'

# 真认领（成功回执带 SPEC 全文 / worktree 三件套 / scope_token / claim_epoch / lease_until）
curl -fsS -X POST http://127.0.0.1:7724/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"stratix_task_claim",
       "arguments":{"worker_id":"worker-1"}}}'
```

错误码速查：`no_claimable_task`（此刻没活，可重试）/ `claim_conflict`（票面任务被抢，
`details.next_candidate` 给下一条）/ `held_for_other`（90 秒软预留内，等等再来）/
`driver_not_active`（§2.1）/ `wake_ticket_invalid`（票过期 / 不是你的）。

### 4.3 交付之后会发生什么（✅ 已验证）

1. **门禁真实跑**：`delivery.verificationCommands` 在任务 worktree 里逐条执行（逐条顺序、required
   失败不提前退出），证据落 `<dataDir>/task-artifacts/<taskId>/gates/`（每条一个 log + 一份
   `gates.json` 汇总）。全绿 → `pipeline.stage='gates_passed'`；红 → 返修（任务直写回 `queued`、
   epoch 作废旧认领）或轮次用尽转副驾。worker 可控文本一律不进命令行（防注入边界见 [SAC-GATES.md](SAC-GATES.md)）。
   注意执行目录是 worktree **仓根**：验收命令里的相对路径按仓根写（正例
   `python3 scripts/tests/test_x.py`；反例 `tests/test_x.py`）。
2. **跨模型评审任务自动入池**（✅ 实测）：交付成功后引擎生成一条
   「评审：对任务 … 的交付做跨模型评审」的 pull 任务排队，评审 worker 所在池与实现者**不同模型族**才可领。
3. **评审不通过 / 评审任务失败** → 实现任务拉回 `running` + 转副驾（`needs_copilot`），进「需要你」收件箱
   （✅ 实测：把隔离实例的评审任务 `fail` 掉后，实现任务如约回到 running 等人）。

### 4.4 救场三件（✅ 已验证）

```bash
stratix task list [--phase active|done|failed]   # 分相位的任务清单（分页看 --raw 的 next_cursor）
stratix task show <task_id>                      # 状态 / 阶段 / 工作区 / 验证 / 结果摘要
stratix task reset <id> <cancelled|failed> […]   # 状态流转救场
```

实测注意：**cancel 需要执行现场** —— 本进程没有该任务的执行环时（比如任务是被外部 worker 认领的
running 任务），`task_cancel` 拒绝受控停止（`task_not_cancellable`：不能只改状态而让进程继续跑）。
这种场合由**持有它的 worker** 自己 `stratix fail` 收尾（✅ 实测通过，会话随之关闭）。

---

## 5. 观测

### 5.1 `stratix status` 一屏（✅ 生产实测）

```console
$ stratix status
服务：在线（http://127.0.0.1:7724/mcp）
  systemd：active (running)，NRestarts=1，pid=453170（stratix-autopilot.service）
  部署：v-wave-e @ /home/hotjp/Work/stratix-autopilot
活跃驱动者：wsp_sandbox → external:xunji（外部编排）
在办任务（view=active）：1 条 —— 在途班次 0（running 0、awaiting_approval 0）｜队列深度 1（queued）
池位：策略文件不在（…/dispatch-policy.json）—— 引擎按缺省空池策略运行
泵：leader 在位 —— holder=pump-…，租约至 …（剩 20s）
L2 usage 近 24h：无落账（…/usage 不在或为空）
最近失败（近 5 条）：…
自检速览（doctor 七项 --skip-loop）：✅ 2 / ⚠️ 2 / ❌ 3（详情：stratix doctor）
```

> CLI 的**本地读数**（池位 / 泵租约 / usage）按 `STRATIX_DATA_DIR` 找数据目录 ——
> 指错地方会读到另一个（旧）库的文件，还显示「策略文件不在」。
> 看生产就把 `STRATIX_DATA_DIR` 钉到部署数据目录（✅ 两种都实测过，读数随之不同）。

### 5.2 台账投影 `stratix-ledger.mjs`（✅ 已验证）

任务级 markdown 投影，按 **project（= instanceId）分域**，对 SQLite 只读、零模型调用：

```bash
node scripts/stratix-ledger.mjs list  --data-dir <dataDir> --project wsp_sandbox
node scripts/stratix-ledger.mjs show  <taskId> --data-dir <dataDir> --project wsp_sandbox
node scripts/stratix-ledger.mjs rebuild       # 投影目录不存在 / 想全量重建时先跑这个
node scripts/stratix-ledger.mjs verify        # 全量哈希比对（exit 1 = 有漂移）
node scripts/stratix-ledger.mjs note <taskId> "人工备注"
```

实测输出（隔离实例，`list` + `show`）：

```console
task_1797002268759_1	completed	# 给 README 补一行使用说明
task_1797002301006_4	queued	# 评审：对任务 task_1797002268759_1 的交付做跨模型评审
```

```markdown
# task_1797002268759_1 # 给 README 补一行使用说明
- phase: completed
## recent trail
- claim worker=t37-worker-1 epoch=1
- stage=gates_passed attempts=1
- outcome completed at=…
```

投影不存在时报「先跑 rebuild」，别慌 —— 权威在库，投影是派生物。

### 5.3 usage 落账 `stratix-usage.mjs`（✅ 命令已验证；有班次数据后才有非零行）

```bash
node scripts/stratix-usage.mjs summary --data-dir <dataDir>             # 总量与缓存命中
node scripts/stratix-usage.mjs list --data-dir <dataDir> [--date YYYY-MM-DD]
node scripts/stratix-usage.mjs summary --by model --data-dir <dataDir>  # 按模型拆
```

`stratix status` 里的「L2 usage 近 24h」读同一棵账（`<dataDir>/usage/`）；没有班次时如实报「无落账」。

### 5.4 七项自检 `sac-doctor.mjs`（✅ 已验证，两种数据目录都跑过）

```bash
node scripts/sac-doctor.mjs --skip-loop          # 缺省 = 生产端点 + resolveRuntimePaths 的 dataDir
node scripts/sac-doctor.mjs --data-dir <目录> --mcp-url http://127.0.0.1:7724/mcp --skip-loop
```

七项：库 schema 版本 / 池配置完整性 / 账本投影一致性 / MCP 工具面计数 / worker 通道回环
（`--skip-loop` 跳过，报 ⚠️）/ 发版一致性 / usage 落账。退出码 0 = 全绿（允许 ⚠️），1 = 有 ❌。
隔离实例实录：`✅ 4 / ⚠️ 2 / ❌ 1` —— 那个 ❌ 是「发版一致性」（部署检出 HEAD ≠ origin/master），
**在开发检出上跑必红，属预期**，不是你的错。池配置项的文案自带下一步提示（「要接入 worker 先写策略与能力登记表」）。

---

## 6. 发版与回滚（sac-release）

> 全文见 [SAC-RELEASE.md](SAC-RELEASE.md)。前置：master 已含要发的提交（**本脚本不 push** ——
> 合并与 push 是列车流程 `scripts/sac-merge-train.mjs` 的事）、部署检出干净、单元存在。

```bash
node scripts/sac-release.mjs smoke                       # 巡检：只读，退出码即线上健康与否
node scripts/sac-release.mjs release --version v-<wave名> # tag → 部署检出切 tag → 重启 → 冒烟
node scripts/sac-release.mjs rollback                     # 回到上一个发版 tag + 重启 + 冒烟
```

- `smoke` 三项判绿：API `success===true`、服务 `active`、冒烟窗口内 NRestarts 未增。
  ✅ 生产实测：退出码 0，报告落在**当前检出** `reports/sac/release-smoke-<时间戳>.md`（副作用，记得别把它带进提交）。
- `release`：tag 已存在拒绝不覆盖；checkout / restart / 冒烟任一失败**自动回滚**到上一 tag
  （回滚结果写进同一份报告）；失败 tag 保留给人工定位，修复后换新版本号重发。
- `rollback`：按 tag 创建时间取比当前更旧的；已是最旧则退出码 1 并说明。
- 冒烟红先看 `journalctl --user -u stratix-autopilot.service`；报告 §3 有自动回滚的结果。
- （⏳ `release` / `rollback` 未在走查中执行 —— 它们动生产部署；命令形状与编排逻辑由
  `tests/sac-release.test.ts` 与多份交付报告背书。）

---

## 7. 快速验证清单

装完 / 配完 / 干完活，按这张表逐条跑（每步一条命令 + 预期）：

| # | 步骤 | 命令 | 预期 |
|---|------|------|------|
| 1 | 工具链 | `node --version && npm run doctor` | `v23.11.1`；doctor 退出码 0 |
| 2 | 服务活着 | `curl -fsS http://127.0.0.1:7724/health` | `{"status":"ok",…,"sqlite":"initialized"}` |
| 3 | API 冒烟 | `curl -fsS http://127.0.0.1:7724/api/tasks` | `success:true` 且 `data.tasks` 是数组 |
| 4 | systemd 健康 | `systemctl --user show stratix-autopilot.service -p ActiveState -p NRestarts` | `active`；NRestarts 没在增长 |
| 5 | MCP 可达 | `stratix status`（或 doctor 第 4 项） | 「服务：在线」；工具面计数 ≥40 |
| 6 | driver 就位 | `stratix_driver_claim {"instance":"wsp_sandbox","driver":"external:mcp"}` 后调 `stratix_dispatch_policy_get` | `ok:true`（不再 `driver_not_active`） |
| 7 | 池配置 | `stratix_dispatch_policy_get` | `source:"file"`（不再是 default）；doctor 池配置 ✅ |
| 8 | worker 组 | `stratix_capability_get`（list） | 登记 key 含 `pool` 与 `concurrency` |
| 9 | 入队 | `stratix_task_enqueue …` | 回执 `status:"queued"`、`source:"pull"` |
| 10 | 可领 | `stratix ready` | 候选清单出现刚入队的任务 |
| 11 | 认领 | `stratix claim --worker-id w1` | 回执含 worktree 三件套 + 租约时刻；`.stratix/session.json` 出现（0600） |
| 12 | 续租 | `stratix heartbeat` | 「租约至 …（epoch 不变）」 |
| 13 | 交付 | `stratix complete --summary "…"` | `status=completed, stage=delivered`；session.json 清掉 |
| 14 | 门禁证据 | `cat <dataDir>/task-artifacts/<taskId>/gates/gates.json` | `"passed": true`；每条命令一个 log |
| 15 | 台账 | `stratix-ledger.mjs list --project wsp_sandbox` | 该任务 `completed`；多半多一条「评审：…」排队 |
| 16 | 观测 | `stratix status` | 在办 / 队列深度 / 泵租约与实际相符 |
| 17 | 自检 | `node scripts/sac-doctor.mjs --skip-loop` | 退出码 0（开发检出发版项 ❌ 属预期，见 §5.4） |
| 18 | 线上健康 | `node scripts/sac-release.mjs smoke` | 退出码 0（报告落在当前检出，别提交它） |

---

## 8. 踩坑速查（本手册走查真实撞到的）

1. **`driver_not_active` 满天飞**：无票调用的 driver 授权回退认的是「端点缺省身份 = `external:mcp`」。
   实测：活跃 driver 是自定名（如 `t37-lab`）时，CLI `complete`（没有 `--driver` 旗标可带）被拒 ——
   换 MCP 直调带 `driver` 能过，但最省事还是 §2.1：**开局就把 `external:mcp` 认领为活跃 driver**。
2. **instance 名不叫 "default"**：`stratix_driver_claim` 对着自造实例名调用会「成功」，
   但任务实际落在 `wsp_sandbox` —— 后续写工具照样 `driver_not_active`。以 `stratix_driver_status`
   或拒绝文案里的项目名为准。
3. **`dispatch_policy_set` 整份校验**：不补缺省、不丢弃未知字段。漏 `priority.byKind` 实测整份被拒。
   永远 get → 改 → set。
4. **配了池 = 泵开始真点名**：登记表有对得上的 worker 后，泵每拍签票 + 90 秒软预留 +
   （wake 接通时）真 spawn worker 进程。手动演练认领前把 `capability-registry.json` 挪走，
   或等软预留过期；`ready` 里 `held_for_other` / `scope_conflict` 多半就是它。
5. **cancel 不是万能救场**：没有执行现场的 running 任务（外部 worker 持有）`task_cancel` 拒收。
   由持有者 `stratix fail` 收尾（✅ 实测）。
6. **交付会生成评审任务**：pull 任务交付后引擎自动入池一条跨模型评审任务；评审任务失败会把
   **实现任务**拉回 `running` 转副驾。台账里多出来的「评审：…」不是泄漏。
7. **CLI 本地读数认 `STRATIX_DATA_DIR`**：`status` 的池位 / 泵 / usage 读本地文件，指错目录
   会读到旧库的账，显示「策略文件不在」「泵没在跑」。
8. **ledger 分域**：投影按 project（= instanceId）分目录，CLI 缺省只看 `default` 域 ——
   实例化部署要带 `--project wsp_sandbox`；「投影不存在 → 先 rebuild」。
9. **smoke / doctor 有落盘副作用**：`sac-release smoke` 与 doctor 的发版项会在当前检出
   `reports/sac/` 落报告 —— 跑完删掉或别提交。
10. **transient 单元不持久**：机器重启后 systemd 单元消失，按 §1.3 重建；`Restart=always`
    靠 override.conf（也持久化在 `~/.config/systemd/user/`，重建后确认仍在）。

## 9. 下一步读什么

- 工具面全契约：[MCP-SPEC.md](MCP-SPEC.md)（49 件工具逐件 schema；本手册只展开新手路径）
- 调度泵细则（退避 / 熔断 / unmatched）：[SAC-PUMP.md](SAC-PUMP.md)
- 门禁与防注入边界：[SAC-GATES.md](SAC-GATES.md)
- 会话复用（cache-aware 派单）：[SAC-SESSION-REUSE.md](SAC-SESSION-REUSE.md)、[SAC-SESSION-LINKS.md](SAC-SESSION-LINKS.md)
- program 级目标编组：[SAC-PROGRAM-GOALS.md](SAC-PROGRAM-GOALS.md)
- 发版与回滚全文：[SAC-RELEASE.md](SAC-RELEASE.md)；列车流程 [SAC-MERGE-TRAIN.md](SAC-MERGE-TRAIN.md)
- CLI 十命令的工具映射与 session.json 契约：`reports/sac/E13-thin-cli.md`
