# mission_queue_summary_heading 施工报告

- 任务：Agent 面板队列摘要不带 Markdown 井号 —— `truncateTaskSummary` 先剥首行标题记号再截断（编组任务 mission_1796740696925_14，分支 autopilot/mission-queue-summary-heading）
- 执行角色：负暄（OpenClaw 通道 worker）
- 自报模型标识：newapi/qwen4-35b-a3b（取自本回合 runtime context 的 Current model identity；通道为 OpenClaw，绑定模型以 runtime 注入为准）
- 运行时：Node v23.11.1（`mise where node@23.11.1` 前置 PATH），npm 10.9.2
- worktree：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796745892322_7/worktree（基线 a722a291）
- 耗时：以 Stratix 时间戳为准，本报告不自记起止时间。

## 改动文件清单

1. `src/hud/panels/agent-catalog.ts`
   - 新增模块级常量 `const SUMMARY_HEADING_MARKER = /^#{1,6}\s+/;`，注释说明与 deriveGoalTitle 同口径（prompt 首行标题记号不是内容）。
   - `truncateTaskSummary`：trim 后循环剥首行 ATX 记号（最多 6 次，覆盖「## # x」类怪写法），剥完再 trim，然后按原口径截断（maxLen 缺省 TASK_SUMMARY_DISPLAY_LEN=40、超长加「…」、`.length` 口径均不变）。函数签名不变。
2. `src/hud/__tests__/agent-catalog.test.ts`
   - 在既有条目「摘要 40 字截断加省略号；未超长原样（trim 后计）」之后新增一条测试，4 组断言：
     - `'# 发版验收补：修 Pages 悬空 gitlink'` → `'发版验收补：修 Pages 悬空 gitlink'`（剥一级记号）
     - `'## 标题\n正文第一段'` → `'标题\n正文第一段'`（剥后保留换行正文）
     - `'#tag 不是标题'` → 原样（井号后无空白，不算记号，不剥）
     - `'# ' + '长'.repeat(50)` → `'长'.repeat(40) + '…'`（剥完再截）
   - 既有断言未动、未删、未放宽。

## 验收命令与退出码（均在 worktree 内、Node 23.11.1 PATH 下运行）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | task-engine dist 构建清单写入成功，无 TS 报错（日志 /tmp/qs_1.log） |
| `npx jest src/hud/__tests__/agent-catalog.test.ts --runInBand` | 0 | `Tests: 51 passed, 51 total`（/tmp/qs_2.log） |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed`，`Tests: 31 passed`（/tmp/qs_3.log） |
| `npx jest --maxWorkers=4`（先 `nproc; uptime`：20 核，load 0.89） | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530`，`Tests: 19 skipped, 8603 passed, 8622 total`，`grep -c '^FAIL'` = 0（/tmp/qs_4.log）。注：该命令超时转后台后 exec 句柄丢失，改以日志汇总行确认完成与结果 |
| `git diff --check` | 0 | 无输出 |

## 已知限制

- 剥记号只做开头 ATX 形式（1–6 个 `#` + 空白，最多剥 6 次），不做 deriveGoalTitle 的括号记号/句末截断/取首个非空行逻辑 —— 按合同刻意收窄。
- `\s+` 贪婪匹配意味着 `#` 后若紧跟换行会被一并吞掉（如 `'#\n正文'` → `'正文'`）；合同示例未覆盖此边界，行为与「剥记号」字面一致，未额外加特判。
- 全量 jest 的 1 skipped suite / 19 skipped tests 为仓库既有跳过项，非本次改动引入。
- 未 push、未开 PR、未 merge、未动写范围外文件；`git status --short` 提交后为空。
