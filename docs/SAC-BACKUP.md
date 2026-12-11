# SAC 引擎库备份 / 恢复流程（C36）

> 适用对象：stratix-autopilot 引擎的 SQLite 库（`/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite`，
> 即服务环境 `STRATIX_DATA_DIR` 下的主库；实测 2026-12-11，7.0M / 1804 页 / 43 张业务表）。
> 工具：`scripts/sac-backup.mjs`（备份）+ `scripts/sac-restore.mjs`（恢复 / 校验），均为零第三方依赖的
> node 脚本，better-sqlite3 从引擎检出或本仓检出按「真能建连」探测（绑定按 node ABI 编译，懒加载）。

## 谁跑 / 放哪

| 事项 | 值 |
|------|-----|
| 定时触发 | systemd user timer `stratix-backup.timer`，`OnCalendar=hourly`（每小时整点）+ `Persistent=true`（挂起/关机错过的会补跑一次） |
| 服务单元 | `stratix-backup.service`（Type=oneshot，TimeoutStartSec=300），journal 里 `SyslogIdentifier=stratix-backup` |
| 单元文件位置 | `~/.config/systemd/user/stratix-backup.{service,timer}` |
| 执行脚本（稳定副本） | `~/.local/share/stratix-backup/sac-backup.mjs`（**不依赖 git 检出**，worktree 清理后 timer 依然可用） |
| 手动入口（仓库内） | `node scripts/sac-backup.mjs backup`（子命令缺省 = backup） |
| 备份存放 | `<dataDir>/backups/hourly/stratix-hourly-YYYYMMDD-HHMMSS.sqlite` |
| 清单 | `<dataDir>/backups/hourly/manifest.json`（原子写，只列仍存在的脚本产出） |
| 保留策略 | 保留最近 **N=24** 份（`--keep` / `SAC_BACKUP_KEEP` 可调）；只清理本脚本命名的文件，既有迁移备份（`stratix-pre-*`、`pre-restart-*`）一律不碰 |
| 查看运行状态 | `systemctl --user list-timers stratix-backup.timer`；`journalctl --user -u stratix-backup.service` |

安装 / 重装（改了脚本或换了 node 之后执行一次，在仓库检出处跑）：

```bash
node scripts/sac-backup.mjs install-units
# = 把脚本复制到 ~/.local/share/stratix-backup/ + 写单元文件 + daemon-reload + enable --now
```

## 备份怎么做（三档方法，自动选择）

1. **better-sqlite3 `db.backup()`**（首选）——引擎同款驱动，走 SQLite Online Backup API。
   备份期间源库可持续写入，并发写脏的页会被自动重拷，副本一致性由 SQLite 保证。
   绑定按序探测：引擎检出（`SAC_BACKUP_ENGINE_DIR`，缺省 `/home/hotjp/Work/stratix-autopilot`）→ 本仓检出。
2. **sqlite3 CLI `.backup`** —— 同样是 Online Backup API（`/usr/bin/sqlite3`）。两处绑定与当前
   node ABI 都不合拍时兜底（2026-12-11 实测：定时任务在 mise node 23.11.1 下走此档）。
3. **文件级 copy** —— 最后兜底；**WAL 有未并入内容（`-wal` 非空）时直接拒绝**，宁可失败不出坏备份；
   副本必须过 `PRAGMA integrity_check`，不通过即删件报错。

**WAL 注意事项**：生产库实测 `journal_mode=delete`，平时没有 `-wal` 文件。若引擎未来切到 WAL：
backup API / CLI 两档会自动把 `-wal` 内容并入副本，无需额外动作；唯独「文件级 copy」必须先
`PRAGMA wal_checkpoint(TRUNCATE)`（或 `-wal`/`-shm` 与主库一起拷且写者停手），否则副本缺最新事务。

每次备份完成后自动做三件事：副本 `integrity_check`（不 ok 即删件退出 1）→ 保留策略收口（清理过期）→
manifest.json 原子更新。manifest 条目含 `file / createdAt / sizeBytes / method / integrity / pageCount /
pageSize / tableCount / durationMs`。

手动备份（临时验证 / timer 故障时补一轮）：

```bash
node scripts/sac-backup.mjs backup            # 缺省对生产库
node scripts/sac-backup.mjs backup --json     # 机器可读整份清单
```

## 怎么恢复

恢复的正确姿势是「先停引擎 → 换文件 → 再拉起」，`sac-restore.mjs restore` 把这三步编排好：

```bash
# 1) 先看计划（零写入）：探测服务状态、安全副本路径、sidecar，打印将执行的每一步
node scripts/sac-restore.mjs restore --from <备份文件> --dry-run

# 2) 真恢复生产库（目标=默认生产库 且服务在跑 ⇒ 自动 stop → 安全副本 → 删 sidecar →
#    原子替换 → start → 轮询 active → 恢复后 integrity_check）
node scripts/sac-restore.mjs restore --from <备份文件> --yes --against <参照库>
```

安全机制（逐条）：

- **先验后动**：备份文件先过 `integrity_check`，不 ok 直接拒（fail closed），什么都没动。
- **覆盖门槛**：目标已存在且非空 ⇒ 必须 `--yes`（或 TTY 交互确认；非 TTY 无 `--yes` 拒绝）。
- **安全副本**：恢复前把现有目标库复制到 `<dataDir>/backups/pre-restore-<时间戳>/`（对齐既有
  `pre-restart-*` 惯例；非生产目标放目标旁）。`--no-safety-copy` 关闭。
- **原子替换**：备份先拷成目标旁临时文件（fsync）→ `rename` 覆盖，不会出现半截库。
- **sidecar 清理**：目标的 `-journal`/`-wal`/`-shm` 属于旧库，替换前删除（留着会把新库错误回滚）。
- **编排失败回拉**：start 后 30×2s 轮询不 active ⇒ 报错并尝试把服务拉回原状态，提示人工介入。
- 服务编排判定：显式 `--service <unit>` 强制；或目标 = 默认生产库且服务在跑时自动；`--no-service`
  永不动服务（恢复到临时目录 / 离线副本用这个）。

恢复到任意路径（不动服务，如演练 / 出库分析）：

```bash
node scripts/sac-restore.mjs restore --from <备份文件> --to /tmp/restored.sqlite --no-service --against <生产库>
```

`--against <参照库>` 会在恢复后做**全表行数对账**（43 张全比，不是抽几张）：缺表 / 多表 / 行数差
都算不一致，退出码 1。注意与**生产库**对账时，引擎持续写入的热表（session_events / task_flow /
command_logs 等）会自然漂移——那是活库增量，不是恢复丢失；判断恢复保真用「副本 vs 其备份源」对账
（应全表全等）。

## 校验（verify 子命令）

```bash
node scripts/sac-restore.mjs verify --db <库路径>                    # integrity + 全表行数
node scripts/sac-restore.mjs verify --db <库路径> --against <参照库>  # + 全表行数 diff，不一致 exit 1
```

## 恢复演练（2026-12-11 实测记录）

见 `reports/sac/C36-backup-restore.md` §演练：备份生产库 → 恢复到临时目录 →
`PRAGMA integrity_check` ok + 全表行数对比（副本 vs 备份源全等）→ 报告留档。

## 故障排查

| 现象 | 查哪里 |
|------|--------|
| timer 列表里没有 / 不触发 | `systemctl --user list-timers stratix-backup.timer`；确认 `~/.config/systemd/user/` 两个单元在 + `daemon-reload` 过 |
| service 跑了但没产出 | `journalctl --user -u stratix-backup.service -n 50`；`[sac-backup] 失败：` 行带原因（源库不存在 / 锁被占 / integrity 不 ok） |
| 备份方法降到 file-copy 警告 | 说明两处 better-sqlite3 绑定与 CLI 都不可用——检查 `SAC_BACKUP_ENGINE_DIR` 下 node_modules 与 `/usr/bin/sqlite3` |
| 手动备份报「另一个备份进程正持有锁」 | 整点附近撞上 timer 的活儿了，等一下再跑；>10 分钟的陈锁会被自动接管 |
| worktree 清理后 timer 还能用吗 | 能——执行脚本在 `~/.local/share/stratix-backup/`；要更新脚本时在任一检出重跑 `install-units` |
| systemd 单元要卸载 | `systemctl --user disable --now stratix-backup.timer` 后删两个单元文件 + `daemon-reload` |

## 环境变量速查（两脚本共用口径）

| 变量 | 缺省 | 说明 |
|------|------|------|
| `SAC_BACKUP_DATA_DIR` | `/home/hotjp/Work/stratix-autopilot-data` | dataDir（服务 `STRATIX_DATA_DIR` 同值） |
| `SAC_BACKUP_DB` / `SAC_RESTORE_DB` | `<dataDir>/stratix.db.sqlite` | 库路径 |
| `SAC_BACKUP_OUT_DIR` | `<dataDir>/backups/hourly` | 备份目录 |
| `SAC_BACKUP_KEEP` | `24` | 保留份数 |
| `SAC_BACKUP_ENGINE_DIR` / `SAC_RESTORE_ENGINE_DIR` | `/home/hotjp/Work/stratix-autopilot` | better-sqlite3 第一候选解析目录 |
| `SAC_RESTORE_SERVICE` | `stratix-autopilot.service` | 恢复编排的目标服务 |
| `SAC_RESTORE_SYSTEMCTL` / `SAC_BACKUP_SYSTEMCTL` | `systemctl` | 测试可注入 stub |
