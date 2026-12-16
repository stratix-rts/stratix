# SAC 发版与回滚（sac-release）

> 脚本：`scripts/sac-release.mjs`（纯 Node 内置模块，承 `sac-merge-train.mjs` 同款纪律）。
> 生产形态：master 合并后，部署检出 `/home/hotjp/Work/stratix-autopilot`（同仓库注册 worktree，refs 共享）
> 切到发版 tag，systemd 用户级 transient 单元 `stratix-autopilot.service` 跑 `npm run start:verified`，
> API 冒烟口 `http://127.0.0.1:7724/api/tasks`（PORT=7724 在单元 Environment 里，重启不丢）。

## 1. 谁在什么时候跑

| 场景 | 谁 | 命令 |
|---|---|---|
| 列车收官、master 已合并且 push 后，发版 | 发版执行人（人工或收官 agent） | `node scripts/sac-release.mjs release --version v-<wave名>` |
| 每日巡检 / 怀疑线上状态时 | 值班 | `node scripts/sac-release.mjs smoke` |
| 线上异常需要退回上一版 | 值班 / 发版执行人 | `node scripts/sac-release.mjs rollback` |

前置条件：

- master 已含要发的提交（**本脚本不 push**——master 合并与 push 属于列车流程 `scripts/sac-merge-train.mjs`，发版只消费已合并的本地 master）；
- 部署检出没有未提交的跟踪文件改动（未跟踪文件不挡）；
- `stratix-autopilot.service` 单元存在（`systemctl --user show stratix-autopilot.service` 有输出）。

## 2. 三个子命令

### release

```bash
node scripts/sac-release.mjs release --version v-wave-c [--ref <commit>] [--out <报告路径>]
```

流程：master（或 `--ref` 指定的提交，用于造旧点）打 annotated tag → 部署检出 `git checkout --detach <tag>`
→ `systemctl --user restart` → 冒烟门禁 → markdown 报告（版本 / 提交 / 冒烟结果 / 时间）。

- tag 已存在 ⇒ 拒绝、不覆盖（换版本号重发）。
- tag 打上之后，checkout / restart / 冒烟任一失败 ⇒ **自动回滚**到上一个 tag（按 tag 创建时间取更旧的那个），
  回滚结果写进同一份报告，退出码 1。回滚冒烟绿不改变 release 的失败判定。
- 失败的 tag 保留不删（留给人工定位）；修复后发下一个版本号，废弃 tag 由人工处置。

### smoke

```bash
node scripts/sac-release.mjs smoke
```

只跑冒烟门禁，只读不改：不动 tag、不动部署检出、不重启服务。退出码 0/1 即线上健康与否。

### rollback

```bash
node scripts/sac-release.mjs rollback
```

回滚到上一个可用 tag（tag 列表按创建时间新→旧，取比当前部署更旧的一个；当前部署不在发版 tag 列表里
⇒ 回到最新 tag）。然后重启 + 冒烟 + 报告。已是最旧 tag（无处可回）⇒ 退出码 1 并说明。

## 3. 冒烟门禁（三项，全部通过才算绿）

| 检查项 | 判定 | 抓的是什么 |
|---|---|---|
| API success | `curl -fsS` 退出码 0 + 响应 JSON `success===true` 且 `data.tasks` 是数组 | 网关起来了、业务读口可用 |
| 服务 active | `systemctl show -p ActiveState` = `active` | 单元没崩、没挂起 |
| NRestarts 未增 | 冒烟窗口内的 NRestarts ≤ 重启前基线 | 服务没在冒烟期间崩过被 systemd 拉起 |

冒烟有轮询重试（默认 30 次 × 2s）——容忍 tsx 冷启动；窗口内始终起不来 ⇒ 红。

实现细节（真机踩过）：systemctl 属性用 `Key=Value` 形式按名解析，**不用 `--value` 行序**——
systemctl 会按自己的规范序重排属性，按行序解析会把 MainPID 当成 NRestarts。

### 3.1 python 自测门禁（上游，task_1797440603134_10）

冒烟门禁之前还有一道更上游的门：**服务根本没起来**这一层，由 `npm run start:verified` 自己挡 ——
它的启动序列里含 **python 自测**（`node scripts/check-python-selftests.mjs`）：

- 收编 `scripts/tests/*.py` 与 `scripts/__tests__/*.py`，每个套件跑直跑 + `python3 -m unittest` 模块两种形态；
- 任一红 ⇒ `start:verified` 非零退出 ⇒ **服务不起** ⇒ 冒烟自然红 ⇒ `sac-release release` 失败并走自动回滚。

即「python 自测红 ⇒ 发版被挡」在两层各有一道闸（启动层非零退出 / 冒烟层服务不在线）。
门禁明细见 [RELEASE-ACCEPTANCE.md](RELEASE-ACCEPTANCE.md)。
**注意**：回滚路径同样走 `start:verified` —— 目标 tag 的 python 自测若红，回滚也起不来，发版前先确认。


## 4. 失败怎么办

1. **release 冒烟红（自动回滚已发生）**：报告里看「§3 自动回滚」的回滚冒烟结果。
   - 回滚绿：生产停在上一可用 tag。人工定位失败 tag 的问题（服务日志 `journalctl --user -u stratix-autopilot.service`），
     修复后用**新版本号**重发；废弃 tag 由人工 `git tag -d` 处置。
   - 回滚红（罕见：旧点也起不来）：人工介入——看服务日志、手工 checkout 更早的可用点再 `systemctl --user restart`。
2. **release 在 checkout / restart 就失败**：同样自动回滚（这些状态比冒烟红更紧急——生产已离开上一可用点）。
3. **rollback 说无处可回**：没有更旧发版 tag。人工从 master 历史里挑上一个已知好的提交，
   `git tag -a v-< emergency> <sha>` 打上后重跑 rollback。
4. **服务单元不存在了**（`smoke` 报「读不到服务状态」）：用 systemd-run 重建 transient 单元（Environment
   照抄现有单元的 `systemctl --user show -p Environment` 输出）：
   ```bash
   systemd-run --user --unit=stratix-autopilot \
     --setenv=PORT=7724 --setenv=WS_PORT=7725 \
     --setenv=STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
     --setenv=DATA_DIR=/home/hotjp/Work/stratix-autopilot-data \
     --setenv=STANDALONE_MODE=true \
     --working-directory=/home/hotjp/Work/stratix-autopilot \
     /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified
   ```
   然后 `smoke` 验证。

## 5. 环境变量（测试注入 / 现场覆盖）

| 变量 | 缺省 | 说明 |
|---|---|---|
| `SAC_RELEASE_DEPLOY` | `/home/hotjp/Work/stratix-autopilot` | 部署检出路径 |
| `SAC_RELEASE_SERVICE` | `stratix-autopilot.service` | systemd 单元名 |
| `SAC_RELEASE_SMOKE_URL` | `http://127.0.0.1:7724/api/tasks` | 冒烟 URL |
| `SAC_RELEASE_PREFIX` | `v-` | 发版 tag 前缀（排除 `v3.2` 等非发版 tag） |
| `SAC_RELEASE_SYSTEMCTL` | `systemctl` | 可注入 stub（测试用） |
| `SAC_RELEASE_CURL` | `curl` | 可注入 stub（测试用） |
| `SAC_RELEASE_SMOKE_TRIES` / `SAC_RELEASE_SMOKE_INTERVAL_MS` | 30 / 2000 | 冒烟轮询 |
| `SAC_RELEASE_TAIL_LINES` | 20 | 报告输出尾行数 |

退出码：0 = 冒烟全绿；1 = 失败（报告有明细）；2 = 用法错误。

## 6. 用例

`tests/sac-release.test.ts`：纯函数（tag 列表解析 / 冒烟判定 / 回滚选择 / 报告渲染）经 node ESM 子进程
直测；编排（三子命令）跑真脚本，systemd/curl 用注入 stub，临时 git 仓库当靶子，不碰真实部署与真实 systemd。
