# D10 发版与回滚 —— 真机报告

> 任务：把「master 打 tag → 部署检出切 tag → 重启 stratix-autopilot → 冒烟门禁 → 失败回滚」做成正式流程脚本并真机实跑验证。
> 检出：`/home/hotjp/Work/stratix-sac-d10`（分支 `sac/d10-release`，基线 709e5ad0 含 R3-09 报告）。
> 交付：`scripts/sac-release.mjs`（release / smoke / rollback 三子命令）+ `tests/sac-release.test.ts`（33 用例）+ `docs/SAC-RELEASE.md` + 本报告。
> 实跑原始输出存档：`reports/sac/runs/*.md`（4 份）。

## 0. 结论

- 脚本三子命令真机实跑 3 次全过：`release v-wave-c` → `release v-rollback-test`（造旧点）→ `rollback`（回 v-wave-c）。
- 冒烟门禁三项（API success / 服务 active / NRestarts 未增）在真机**真实可失败**：指向无监听端口即 FAIL + exit 1（§2.4）。
- 门禁五条全绿：build:task-engine / typecheck / typecheck:app / typecheck:tests / 全量 jest（10464 测试 0 失败）。
- 收官状态：部署检出 HEAD = `v-wave-c`（`e3215886`，= master），服务 `active running`，NRestarts=0。

## 1. 交付物

| 文件 | 内容 |
|---|---|
| `scripts/sac-release.mjs` | 三子命令；纯函数（`parseTagList` / `filterTagsByPrefix` / `chooseRollbackTag` / `parseSmokeResponse` / `parseServiceProps` / `judgeSmoke` / `renderReport`）export 供用例直测；只用 node 内置模块 |
| `tests/sac-release.test.ts` | 33 用例：纯函数 21 + 编排 12；systemd/curl 走 `SAC_RELEASE_SYSTEMCTL` / `SAC_RELEASE_CURL` 注入 stub，临时 git 仓库当靶子，不碰真实部署 |
| `docs/SAC-RELEASE.md` | 谁在什么时候跑 / 三子命令 / 冒烟口径 / 失败处置 / 服务单元重建 |
| `reports/sac/runs/` | 4 份真机实跑报告（§2 全部原始输出） |

关键设计：

- **tag 全仓库共享**：部署检出是同仓库注册 worktree，tag 在任一检出打、立即可见，无需 fetch/push。
- **冒烟可失败**：API 非 success / 服务非 active / NRestarts 增长 ⇒ 报告 FAIL + exit 非 0；冒烟有轮询（30×2s）容忍 tsx 冷启动，窗口内起不来即红。
- **自动回滚**：release 在 tag 打上后 checkout / restart / 冒烟任一失败 ⇒ 自动回退到上一个 tag（创建时间序），回滚结果写进同一份报告；失败 tag 保留不删，留给人工。
- **NRestarts 基线**：restart 前读一次做基线，冒烟后比对；`smoke` 子命令以进门口的读数为基线（检测冒烟窗口内的崩溃循环）。

## 2. 真机实跑记录（原始输出摘录）

### 2.1 `release --version v-wave-c`（2026-12-11 03:25:38 → 03:25:43，rc=0）

```
[sac-release] release｜退出码 0｜发版成功：`v-wave-c`（`e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d`）已部署，冒烟全绿。
```

- 真打 annotated tag `v-wave-c` → master 头 `e3215886`；部署检出 `git checkout --detach v-wave-c`（rc=0）；`systemctl --user restart stratix-autopilot.service`（rc=0，63ms）。
- 冒烟：轮询 3 次（4156ms），**PASS**——API success=true（tasks 1 条）、ActiveState=active running。
- ⚠️ 本次运行的 NRestarts 判定有 bug（读到的是 MainPID，见 §3 偏差 2），已于跑后修复并在同一部署上重跑验证（§2.2）。
- 原始报告：`reports/sac/runs/release-v-wave-c.md`。

### 2.2 `smoke`（修复后重验，2026-12-11，rc=0）

```
| API success | ✅ | success=true，tasks 1 条 |
| 服务 active | ✅ | ActiveState=active SubState=running MainPID=59371 |
| NRestarts 未增 | ✅ | before=0 after=0 |
```

NRestarts 读真值（不再混入 PID）。原始报告：`reports/sac/runs/smoke-after-fix.md`。

### 2.3 `release --version v-rollback-test --ref 741c0195`（造旧点，rc=0）

```
[sac-release] release｜退出码 0｜发版成功：`v-rollback-test`（`741c019520ba2b87edad208bb614795c98065d42`）已部署，冒烟全绿。
```

- 生产真实切到旧点（master 上一合并 741c0195）：`describe --tags --exact-match` = `v-rollback-test`。
- 冒烟 PASS：API success=true、active running MainPID=60674、NRestarts before=0 after=0。
- 原始报告：`reports/sac/runs/release-v-rollback-test.md`。

### 2.4 `rollback`（回 v-wave-c，rc=0）+ 真实失败路径

```
[sac-release] rollback｜退出码 0｜回滚成功：已回到 `v-wave-c`（`e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d`），冒烟全绿。
- 当前部署 tag：v-rollback-test；候选列表（新→旧）：v-rollback-test、v-wave-c
- 回滚选择：回退到上一个 tag v-wave-c
```

- 部署检出 HEAD 实测回到 `e3215886`；冒烟 PASS（MainPID=61171、NRestarts 0→0）。原始报告：`reports/sac/runs/rollback-to-v-wave-c.md`。
- **真实可失败证据**（同一真机）：`SAC_RELEASE_SMOKE_URL=http://127.0.0.1:9999/api/tasks node scripts/sac-release.mjs smoke` ⇒
  `判定：**FAIL**`、API ❌ `curl: (7) Failed to connect ... Could not connect to server`、**exit 1**；只读不动服务（事后 `ActiveState=active`）。
  原始报告：`reports/sac/runs/smoke-real-fail.md`。

## 3. 偏差

1. **「systemd-run --user restart」实现为 `systemctl --user restart`**：systemd-run 没有 restart 子命令；该服务是 systemd-run 创建的 transient 单元，重启本就走 systemctl。已在脚本口径与 docs/SAC-RELEASE.md 注明。
2. **run 1（§2.1）的 NRestarts 判定读到的是 MainPID**：`systemctl show --value` 会按自己的规范序重排属性列，按行序解析把 MainPID（4166078→59371）当成了 NRestarts，比对碰巧为真。跑完即发现并修复（改 `Key=Value` 按名解析，弃用 `--value`），新增「列序打乱仍按名对号」回归用例；§2.2 起所有运行均为修正后行为。run 1 的打 tag / 部署 / 重启 / API / active 判定不受该 bug 影响。
3. **自动回滚链路真机未演练**：需要故意给生产发一个坏版本。改用 stub e2e 全链路覆盖（`release 冒烟红 → 自动回滚 → 回滚冒烟绿` 用例断言：退出码 1、报告含自动回滚段、部署检出真实切回旧 tag、服务重启两次、失败 tag 保留）；真机演练了绿路径三次 + 真实失败 smoke 一次。
4. **不 push**（任务约束）：master 合并/push 属列车流程；tag 也不 push（refs 本机全域可见即够部署用）。文档注明 push 是发版前置的人工/列车步骤。
5. **node_modules 来自主检出 `cp -al` 硬链接克隆**（0.6s，未重装依赖）：`@stratix-rts/task-engine` 软链已重指本检出，build fingerprint（57a5f036…）五条门禁自洽。
6. **测试内 tag 排序用 `GIT_COMMITTER_DATE` 钉序**：creatordate 按 unix 秒，同秒创建的两个 tag 排序不稳定，用例以历史时间戳保证「新→旧」确定性。

## 4. 门禁（五条真实跑，cpu-lock 串行）

| # | 命令 | 退出码 | 证据 |
|---|---|---|---|
| 1 | `npm run build:task-engine` | 0 | dist 清单 fingerprint=`57a5f036cd7a19f7…` files=9 |
| 2 | `npm run typecheck` | 0 | 无输出（干净） |
| 3 | `npm run typecheck:app` | 0 | 无输出（干净） |
| 4 | `npm run typecheck:tests` | 0 | 无输出（干净） |
| 5 | `npx jest --maxWorkers=4` | 0 | Test Suites: 1 skipped, **613 passed**；Tests: 19 skipped, **10464 passed**，0 失败 |

单文件用例（迭代期）：`npx jest tests/sac-release.test.ts --maxWorkers=1` ⇒ 33/33 passed，复跑两次均全绿。

## 5. 留给下一棒

- 发版实操入口：`node scripts/sac-release.mjs release --version v-<下一波>`；流程与失败处置见 `docs/SAC-RELEASE.md`。
- `v-rollback-test` 是本次演练造的旧点 tag（741c0195）：可留作回滚演练靶子，不需要时 `git tag -d v-rollback-test`（人工处置）。
- 服务单元若丢失，重建命令样例在 docs/SAC-RELEASE.md §4（Environment 以现单元 `systemctl --user show -p Environment` 为准）。
