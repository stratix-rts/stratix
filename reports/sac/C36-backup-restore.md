# C36 SQLite 备份/恢复实测报告 —— 定时 timer 已上线自然触发，恢复演练三层证据全绿（2026-12-11）

## 结论

**五条交付全部落地且真机验证。** 备份脚本三档方法自动选择；systemd user timer `stratix-backup.timer`
enable --now 且**经 OnCalendar 自然触发真跑一轮**（23:00:15 产出，integrity ok）；恢复演练（合同硬验收）
恢复到临时目录后 `PRAGMA integrity_check` ok、44 张表行数与备份源**全表全等**、与生产活库对账也全表
全等、且副本与备份源**字节级一致**（`cmp` 无差异）。被测提交 `686a3bcb`（门禁在其上真实跑；本报告单独
提交，只多这一个 Markdown 文件）。

## 1. 现场读况（开工前实测）

| 项 | 值 | 证据 |
|----|-----|------|
| 引擎库路径 | `/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite`（7389184 字节 / 1804 页 / 页 4096） | `systemctl --user show stratix-autopilot.service` WorkingDirectory + 环境 `STRATIX_DATA_DIR`；ls 实测 |
| sqlite 驱动 | **better-sqlite3 ^12.1.0（原生，非 sql.js）**，`src/app/services/persistence/*` 在用 | autopilot 检出 package.json + src grep |
| journal 模式 | `delete`（**非 WAL**，平时无 `-wal` 文件） | `PRAGMA journal_mode`（只读 URI 连接） |
| sqlite3 CLI | `/usr/bin/sqlite3` 3.54.0（其 `.backup` 同走 Online Backup API） | `sqlite3 --version` |
| timer 参考 | `drm-dp-recover.timer`（system 级，OnBootSec+OnUnitActiveSec+AccuracySec，WantedBy=timers.target） | `/etc/systemd/system/` |
| 目标服务 | transient unit（systemd-run），带 T35 补配的 `Restart=always` override——恢复链「start 后拉起」的前提已在位 | `systemctl --user cat` |
| 业务表 | 44 张（含 tasks / sessions / agents / zone_* 等；snapshot 口径排除 `sqlite_%`） | `sqlite_master` 只读查询 |

**驱动形态结论**：better-sqlite3 是原生绑定且**懒加载**——`require` 成功不代表可用，必须真建一次
`:memory:` 连接（绑定按安装时 node ABI 编译：引擎检出配引擎 node 24，本仓 node_modules 配工具链
23.11.1）。备份配置据此设计成「候选目录 × 构造探针」，谁跟当前 node 合拍谁赢，全不合拍降级 CLI。

## 2. 交付清单

| # | 交付 | 落点 |
|---|------|------|
| 1 | 备份子命令 | `scripts/sac-backup.mjs`（`backup` 缺省子命令）：三档方法自动选择；保留 N=24 只收口本脚本命名（既有迁移备份 `stratix-pre-*`、`pre-restart-*` 不碰）；manifest 原子写；副本 `integrity_check` 不 ok 即删件退出 1 |
| 2 | 恢复子命令 | `scripts/sac-restore.mjs` `restore`：先验后动（坏备份拒收）/ `--dry-run` 零写入计划 / 覆盖门槛（非空目标非 TTY 必须 `--yes`）/ 安全副本 `backups/pre-restore-<ts>/` / 原子替换（fsync+rename）/ sidecar（`-journal`/`-wal`/`-shm`）清理 / 生产库自动 stop→换件→start 轮询（30×2s，失败回拉）/ `--against` 全表行数对账；另带 `verify` 子命令（integrity + 全表行数 diff） |
| 3 | systemd user timer | `~/.config/systemd/user/stratix-backup.{service,timer}` 已写入并 **enable --now**；`OnCalendar=hourly` + `Persistent=true` + `AccuracySec=1min`；ExecStart 走**稳定安装副本** `~/.local/share/stratix-backup/sac-backup.mjs`（不依赖 git 检出，worktree 清理后 timer 仍可用），由 `sac-backup.mjs install-units` 一键装/重装 |
| 4 | 流程文档 | `docs/SAC-BACKUP.md`：谁跑/放哪、三档方法与 WAL 注意、恢复姿势与安全机制、verify、故障排查、环境变量速查 |
| 5 | 恢复演练 | 见 §4，三层证据全绿 |

测试：`tests/sac-backup.test.ts` 17 条全绿（纯函数经 `node --input-type=module -e` 注入真实模块 +
子进程编排：备份产出/保留收口/恢复对账/坏备份拒收/dry-run 零写入/systemctl stub 编排/覆盖拒绝/行数漂移判红）。

## 3. 备份链路实测（三轮，从手动到 timer 自然触发）

| 轮 | 触发方式 | 备份文件 | method | integrity | 耗时 |
|----|----------|----------|--------|-----------|------|
| 1 | 手动（本仓检出，node 23.11.1） | `stratix-hourly-20261211-225920.sqlite`（7.0M） | better-sqlite3（binding from 本仓检出） | ok | 46ms |
| 2 | `systemctl --user start stratix-backup.service`（单元手动触发） | `stratix-hourly-20261211-225929.sqlite` | sqlite3-cli（稳定路径安装副本在 node 23 下探不到 node-24 ABI 绑定，正确降级） | ok | 71ms |
| 3 | **timer OnCalendar 自然触发**（23:00:00 计划，23:00:15 执行） | `stratix-hourly-20261211-230015.sqlite` | sqlite3-cli | ok | 90ms |

journal 证据（第 3 轮）：

```
12月 11 23:00:15 omarchy systemd[1156]: Starting Stratix 引擎库定时备份（每小时，保留 24 份）...
12月 11 23:00:15 omarchy stratix-backup[469507]: [sac-backup] method=sqlite3-cli src=.../stratix.db.sqlite
12月 11 23:00:15 omarchy stratix-backup[469507]: [sac-backup] 备份完成 .../backups/hourly/stratix-hourly-20261211-230015.sqlite（7.0M，90ms）
12月 11 23:00:15 omarchy stratix-backup[469507]: [sac-backup] integrity=ok pages=1804 tables=45
12月 11 23:00:15 omarchy systemd[1156]: Finished Stratix 引擎库定时备份（每小时，保留 24 份）.
```

manifest.json 收口正常：3 份 / keep=24，条目含 `method / integrity / pageCount / pageSize / tableCount /
durationMs`。timer 计划已排到下一小时（Sat 2026-12-12 00:00:00 CST）。

备份对写入方的影响：Online Backup API 分步拷贝允许写者交错；7MB / 1804 页实测 46–90ms 一次完成，
对引擎写入无可感知阻塞。

## 4. 恢复演练记录（合同硬验收）

**流程**：备份当前生产库（230015，距对账 < 2 分钟）→ 恢复到临时目录 → 完整性检查 + 行数对比。

```bash
node scripts/sac-restore.mjs restore \
  --from /home/hotjp/Work/stratix-autopilot-data/backups/hourly/stratix-hourly-20261211-230015.sqlite \
  --to /tmp/c36-drill/restored.sqlite --no-service
```

四层证据（`/tmp/c36-drill/` 留档 `restore.log / compare-fidelity.log / compare-prod.log`）：

| # | 检查 | 结果 |
|---|------|------|
| 1 | 恢复后 `PRAGMA integrity_check` | **ok**（pages=1804，pageSize=4096，44 张业务表） |
| 2 | 行数对比 · 副本 vs 备份源（恢复保真） | **44 张全表全等**，exit 0（含 tasks/sessions/agents/zone_* 等关键表；sessions=500、schema_version=6、characters=18 等） |
| 3 | 行数对比 · 副本 vs 生产活库（同刻快照对账） | **44 张全表全等**，exit 0（引擎此刻空闲，秒级间隔零漂移；若活跃期对账，热表差量属引擎持续写入，见 docs 的对账语义说明） |
| 4 | 字节级 | `cmp restored.sqlite <备份源>` **无差异**（两文件逐字节一致） |

**生产服务零接触**：演练全程 `--no-service`，未 stop/start stratix-autopilot（任务约束的例外路径只
留给真实恢复场景）。生产恢复姿势的真实形态由 **dry-run 计划证据**覆盖——对生产库目标 `--dry-run`
打印的计划与真恢复共用同一探测逻辑（打印的计划就是执行的计划）：

```
[sac-restore] 目标库：/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite（存在且非空，将被覆盖）
[sac-restore] 服务编排：stratix-autopilot.service（stop → 换文件 → start；目标是默认生产库且服务在跑（先停再换再拉起））
[sac-restore]   · verify-backup → stop-service → safety-copy(backups/pre-restore-…/) → replace-db → start-service → verify-target
[sac-restore] dry-run：以上为计划，未做任何写入
```

编排逻辑本身在 jest 里用 systemctl stub 真跑过：stop → 安全副本 → 删 sidecar → 原子替换 → start →
轮询 active → 恢复后 integrity ok，systemctl 调用序列恰为 `[stop, start]`。

## 5. 设计取舍与偏差

1. **绑定 ABI 双候选探测**：引擎检出的 better-sqlite3 按引擎 node（24.22.1）ABI 编译，本仓检出按
   23.11.1 编译；且 better-sqlite3 懒加载绑定，`require` 成功 ≠ 可用。解法：候选目录
   `[引擎检出, 本仓检出]` × `new Database(':memory:')` 构造探针。副作用：systemd 单元跑在 mise
   node 23.11.1 下时两候选探不中（引擎检出绑定 ABI 不合、`~/.local/share` 无 node_modules），
   定时备份走 sqlite3-cli 档——**同为 Online Backup API，一致性等价**，如实记录不粉饰。
2. **稳定安装路径**：单元 ExecStart 指向 `~/.local/share/stratix-backup/sac-backup.mjs` 而非 git
   检出——worktree 是一次性的，timer 不能随检出消失而哑掉；脚本更新经 `install-units` 重装。
3. **保留策略只碰自己**：清理与 manifest 只认 `stratix-hourly-*` 命名；`backups/` 下既有
   `stratix-pre-v18-*` 等迁移备份与 `pre-restart-*` 目录一概不动（jest 用假份钉住了这一语义）。
4. **WAL 拒绝优于坏副本**：file-copy 档检测到非空 `-wal` 直接报错拒备（宁可失败不出缺事务副本）；
   生产库现况 delete 模式不受影响，两档说明均写进 docs。
5. **`--against` 对账语义**：与生产活库对账时热表（session_events / task_flow 等）会随引擎写入自然
   漂移——这是活库增量不是恢复丢失；判断恢复保真的口径是「副本 vs 其备份源」全表全等。docs 已写明。
6. **dry-run 与真跑同构**：计划构造（`buildRestorePlan`）吃的是真实探测结果，打印的计划就是执行的
   计划——演练用 dry-run 出「生产恢复姿势」证据，不违反「演练不动生产服务」约束。

## 6. 五条门禁（真实跑，cpu-lock 串行，Node 23.11.1）

被测提交 `686a3bcb`（feat 提交后、报告提交前），门禁前工作区无未提交改动。

| # | 门禁 | 结果 |
|---|------|------|
| 1 | `npm run typecheck` | ✅ exit 0 |
| 2 | `npm run typecheck:app` | ✅ exit 0 |
| 3 | `npm run typecheck:tests` | ✅ exit 0 |
| 4 | `npx eslint scripts/sac-backup.mjs scripts/sac-restore.mjs tests/sac-backup.test.ts` + 定向 jest | eslint：3 个文件全被 ignorePatterns 忽略空转，0 errors（memory「ESLint 验收命令别列测试文件」同源纪律，如实记录）；定向 jest `tests/sac-backup.test.ts --maxWorkers=1` ✅ 17/17 |
| 5 | 全量 `npx jest --maxWorkers=4` + `git diff --check origin/master..HEAD` | jest ✅ **10776 通过 / 19 skip / 0 失败**（10795 条，87.8s，exit 0——无偶发重跑）；diff --check ✅ exit 0 无空白错误 |

## 7. 遗留与建议

1. **journal 模式升级观察**：若引擎未来切 WAL，备份两档不受影响（API 自动并入），file-copy 档会被
   拒绝保护——无需动作，但 docs 的说明位已留。
2. **`--keep` 与磁盘占用**：当前 7.0M × 24 份 ≈ 170MB 上限，量级无害；库若增长到 100M+ 再考虑压缩
   存档（zstd 落盘 + 校验），本期不做（最小变更）。
3. **恢复演练常态化**：本演练是一次性合同验收；建议 owner 决定是否把「备份→临时目录恢复→对账」
   四层证据脚本化进例行冒烟（`sac-release.mjs --full` 同位），本期未加（避免扩权自动动备份链）。
4. **schema_version 表**：生产库 6 行版本记录——恢复后首启若遇 schema 迁移，迁移备份惯例
   （`stratix-pre-*`）依旧由引擎侧负责，与本工具正交。
