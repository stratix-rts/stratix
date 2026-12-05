# task_188 弱模型执行记录

- 日期：2026-12-05
- worker：`kimi` CLI，实际弱模型 `glm-5.3-flash`
- Stratix task id：派单未提供，不编造；仅知派单标识 `task_188`
- 基点：`a7cfbec1432316f6514798cdec80ffbc9f1ae6b2`

## 指标

| 指标 | 结果 |
|---|---|
| 一次通过率 | 待父会话复核 |
| 返修轮数 | 暂 0 |
| 越界次数 | 3 次 harness 环境隔离失误，详见下文 |
| 人工介入 | 0 |
| 派单至施工完成耗时 | 约 14 分钟（08:09:42–08:23:48，含实测与验证） |

## 交付与真实结果

- 新增 `scripts/stratix-mem.py`：只采显式 PID，支持 root、非零窗口、窗口 CPU%、JSON、role/总计、进程退出和 SQLite 文件体积。
- 新增 `scripts/tests/test_stratix_mem.py`：9 条 Python unittest，不依赖真实 owner 进程。
- 新增 `docs/PERF-MEMORY.md`：真实 dev / production 各 30 秒样本、逐 PID 与 role 数据、原始 JSON、A/B 差值和未测缺口。
- 正式样本：dev 4 个常驻进程，426,816 KiB RSS / 295,652 KiB PSS / 0.699677% CPU；production 1 个常驻进程，139,340 KiB RSS / 102,005 KiB PSS / 0.266611% CPU。两侧 SQLite 文件均 606,208 bytes。
- production 样本无常驻 Vite、tsx、esbuild；未修改业务模块、`scripts/dev.mjs` 或 `scripts/smoke-production.mjs`。
- Electron、真实 Agent CLI 工作负载、渲染运行时及 SQLite 查询性能未测，没有写成 0 或“已优化”。

## 越界事实与处置

执行 shell 继承了 `STRATIX_DATA_DIR=/home/hotjp/Work/stratix-autopilot-data`；该变量优先于 `DATA_DIR`。以下三次预备启动未覆盖它，SQLite 初始化因此可能/已确认写到该既有数据目录：

1. 第一次 dev 探针还漏传动态端口与 `DATA_DIR`，启动未通过健康检查，trap 已回收本组进程。
2. 第二次 dev 预备样本只设置 `DATA_DIR`；`/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite` 的 mtime 为 2026-12-05 08:15:51 +0800，与该轮吻合，确认发生外部写入。
3. 第一次 production smoke 同样只依赖脚本的 `DATA_DIR`，继承变量使隔离失效；其 mtime 证据随后被第二轮覆盖，故不声称有独立文件证据。

这些进程均未计入正式 A/B。发现后未删除、回滚或继续修改外部数据，以免扩大影响；正式 dev/production 样本同时显式设置两个变量，最终 smoke 使用 `env -u STRATIX_DATA_DIR`。该问题属于本次施工失误，未通过删断言或降低验收标准掩盖。

## 本地验证

- `python3 -m unittest scripts.tests.test_stratix_mem`：首轮 1 failed / 8 passed，原因是 CPU 测试夹具把 100% 的算术结果误写为 40%；修正夹具后 9/9 passed，退出码 0。没有删除或 skip 测试。
- `python3 scripts/stratix-mem.py --help`：通过，退出码 0。
- `npm run typecheck`：通过，退出码 0。
- `npm run typecheck:app`：通过，退出码 0。
- `npm run typecheck:tests`：通过，退出码 0。
- `npm run build`：通过，退出码 0；306 modules，构建产出主包和 Phaser 包的 500 kB 警告已如实记录。
- `npm run smoke:production`：首次动态端口运行退出码 0，但存在上述继承环境隔离缺陷；最终 `env -u STRATIX_DATA_DIR SMOKE_PORT=<动态端口> npm run smoke:production` 通过，退出码 0，静态 UI 与 health=ok；外部数据库 mtime 保持 08:15:51，未再变化。
- `git diff --check`：通过，退出码 0；四个白名单文件另经行尾空白扫描，无匹配。
- 两份嵌入报告的原始 JSON 已重新解析校验，样本窗口、总计与 SQLite 大小一致。
- 没有变更 JS，故无对应变更脚本 ESLint 项。
- 全量 Jest：留待父会话复核，本 worker 未运行、未伪报。

## 父会话复核

待父会话复核。
