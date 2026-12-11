# W3 多项目账本分域 —— 投影与 CLI 按 project 分目录（切片报告）

- 合同：`designs-2026-12-09/sac/specs/W3-ledger-projects.md`（来源 PLATFORM-DESIGN §2.3）
- 日期：2026-12-11 ｜ 运行时 Node `v23.11.1`（mise，cpu-lock 串行跑门禁）
- 分支 `sac/w3-ledger-projects`（基线 master 头 = W1 扇出闸合并之后）；未 push 未 merge

一句话：账本投影从 `<dataDir>/ledger/tasks/` 单目录改为 `<dataDir>/ledger/<project>/tasks/`
分域（project = 任务行 instanceId，缺省 `default`）；rebuild/verify 按域写、按域扫孤儿、
按域核对；CLI 五命令全贯通 `--project`；旧单目录在引擎启动 / CLI 入口自动迁移（幂等）。
**core/ledger 渲染器纯函数逐字未动**（diff 可证：`src/core/ledger/` 零改动）。

## 一、交付对照（合同四条）

| 合同交付 | 落点 | 说明 |
|------|------|------|
| ① 投影路径带 project 段 | `ledger-projection-service.ts` 的 `ledgerProjectDirName` / `ledgerDomainTasksDir`（新导出，路径层唯一权威）+ `syncTask(row, project?)` | 路径 = `<ledgerDir>/<project\|default>/tasks/<taskId>.md`。project 取任务行的 instanceId；`undefined`/`null`/空白 ⇒ `default`。安全化同 `ledgerTaskFileName` 的字符白名单，另防 `.`/`..` 逃逸（落 `_`）。storage 组合根接线一处（`syncLedgerProjection` 传 `record.instanceId ?? undefined`），全部任务写路径（persistTask / persistTaskStrict / boot 旁路写）都从这一个口过 |
| ② rebuild/verify 分域 | `rebuildAll(scope?)` / `verifyAll(scope?)` | 行 → 域（`record.instanceId ?? default`），每域一份已见集，**孤儿按域比**（行改归属后别域的陈旧副本也能被该域的孤儿清扫看见——比全域一把 seen 更严）。`scope.project` 给了 ⇒ 只写/只核对该域，该域目录之外的文件一眼不看；缺省 = 全域（枚举 = 磁盘现存域目录 ∪ 本次写出的域，`orphaned/` 隔离区显式排除、绝不当域扫）。哨兵仍是 `ledger/.rebuilding` 一把（重建跨域互斥，语义不变） |
| ③ CLI --project | `scripts/stratix-ledger.mjs` 全局选项 | list / show / rebuild / verify / note 全部只看 `<ledger>/<project>/tasks/`；缺省 `default`（= 旧行为等价的救场面）。rebuild 输出带 `project=<域名>`；孤儿隔离日志带 `<域>/<id>`。project 段安全化与引擎侧同口径复制（service 模块挂 DAO 依赖链，CLI 不能 import —— 与既有 coerceSourceRecord 复制同一纪律） |
| ④ 旧目录自动迁移（幂等） | `migrateLegacyLedgerLayout(ledgerDir, logger)`（新导出） | 引擎侧挂**服务构造**（= 组合根，启动路径，「首次跑新版本」即迁移时刻）；CLI 入口先迁移再干活（救场 CLI 独立跑也自带）。三段语义：旧目录不在 ⇒ 幂等短路；在且 default 域不在 ⇒ **整目录 rename**（同盘原子，一次搬完）；两者并存（上次迁移被打断）⇒ 逐文件搬 + 撞名旧副本隔离进 `ledger/orphaned/`（不删任何数据），空壳才撤除。rebuild 兜底：迁移失败的最坏后果 = 旧投影停在旧目录，rebuild 全量重写新布局 |

## 二、边界遵守

- **`src/core/ledger/` 零改动**（`git diff --stat` 可证）——渲染器、`ledgerTaskFileName`、notes 契约、
  行映射全部原样；本片只动路径层（service 的路径推导 + CLI 的参数解析/IO 编排）。
- 不碰 goal/link/usage/fanout/workspace 域：usage 账本在 `<dataDir>/usage/`、工作区账本在
  `<dataDir>/workspaces/`，都不在 `ledger/` 下，分域目录枚举天然不会误伤（仍显式排除 `orphaned/`）。
- 测试不删不 skip：既有用例全部保留，仅同步更新断言路径（`tasks/` → `default/tasks/`）与
  漂移条目形状（新增 `project` 键）；新增 W3 用例 13 条（service 7 + CLI 2 + 夹具内断言展开）。

## 三、设计取舍（评审可能关心的两处）

1. **漂移条目带 `project` 键**：`LedgerDriftEntry` 加必填 `project: string` —— 多域报告里
   「哪个域漂了」是定位信息的第一位；全域 verify 的 orphan 判定按域比后，同一 taskId 在
   错域的陈旧副本会以 `<原域>/orphan` 点名（全域一把 seen 的写法会把它漏掉）。
2. **撞名迁移不裁决、隔离留痕**：旧副本与 default 域同名投影并存时（上次迁移被打断 /
   域已有写入），谁新谁旧现场无法安全判定 ⇒ default 域那份原样保留（权威写路径产物），
   旧副本 rename 进 `orphaned/` 给人恢复，绝不 unlink。整目录 rename 是主路径（原子），
   逐文件分支只是断点续迁的兜底。

## 四、门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck ×3 | `npm run typecheck` / `:app` / `:tests` | 全 exit 0 |
| eslint（改动 src 文件） | `eslint --cache -f json -o /tmp/w3-evidence/eslint.json` ×2 个 src 文件（service + storage；`__tests__`/`tests`/`scripts` 在 ignorePatterns 不列——内存教训） | **totalErrors 0 / totalWarnings 0** |
| 定向 jest | service 套 + CLI 套 + boot-requeue 套，`--runInBand` | 3 suites / **46 passed** / 0 fail |
| 架构 | `npm run test:arch` | 5 suites / 31 passed |
| 全量 jest | `npx jest --maxWorkers=4` | **621 suites passed（1 skipped 存量）/ 10648 passed / 19 skipped（存量）/ 0 fail**，84s |
| 补充 | `git diff --check` | exit 0（无空白错误） |

真机证据（只读，不动 live 数据）：live dataDir（`~/.local/share/stratix`）的 ledger 目录
**尚不存在**（真机还没跑过任何版本的任务投影），无旧布局可迁。取 live 库副本到 /tmp 冒烟：
- 副本库是**旧 schema**（无 `priority` 列——当前引擎版本从没在这台机开过库）：CLI 明确报错
  `no such column: priority`、exit 1，**无哨兵残留、无迁移副作用**（FIX6 的「哨兵在首条查询
  成功之后才落」防线在真机成立）。该失败与 master 行为逐字一致（原 queryTaskPage 同样
  SELECT priority），非本片回归；引擎下次启动时 `ensureCharacterTasksTable` 自补列后即恢复。
- 新 schema 路径的真实性由 46 条定向用例覆盖（真实 sql.js 适配器 + 真实 DAO 建表/落行，
  不 mock SQL），与生产同驱动。

## 五、已知尾巴

1. **CLI 对旧 schema 库的 SELECT 是脆的**（存量，非本片）：`queryTaskPage` 无条件 SELECT
   `priority` / `task_meta` / `instance_id` 等新列，打到老库直接 no such column。引擎启动
   自迁移后无感；但「拿几年前的库直接救场」的场景 CLI 会拒。要解得让 SELECT 按表实际列
   折叠（PRAGMA table_info），超出本片合同（W3 只动路径层），留单。
2. **同 taskId 的跨域陈旧副本**：行改归属后旧域残留文件，全域 verify 以 `<旧域>/orphan`
   报出、全域 rebuild 清除；但**域内** verify（`--project 旧域`）会把它当 orphan 报——
   这是「只核对本域」语义的自然结果（该域目录里的文件就该属于该域），不是漏报。
3. **project 名安全化后的撞域**：`proj/a` 与 `proj_a` 都落到 `proj_a` 目录（同一套白名单）。
   instanceId 现场词表是受控生成（`wsp_*` / 项目 slug），实际不会出现；真出现也只是同目录
   共存（taskId 全局唯一，文件不互踩），不丢数据。

## 六、提交清单

- `feat(sac): W3 多项目账本分域 —— 投影/CLI 按 project 分目录 + rebuild/verify 分域 + 旧目录幂等迁移`（源码 + 测试）
- `docs(sac): W3 报告 —— 分域四交付、门禁证据与已知尾巴`（本报告）
