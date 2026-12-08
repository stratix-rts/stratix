# mission_1796618059913_144 —— .gitignore 别再吞掉测试夹具目录里的日志样本（R1，负暄 / OpenClaw 通道）

## 结论先说

- 合同 A / B / C 三项做完，**一个** commit（message 含 `mission_1796618059913_144`），写范围外改动文件数 = 0。
  未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出。
- 六条验收命令全部 exit 0（见「验收」）。全量 jest：529 套件通过、1 套件跳过；8585 用例通过、19 跳过、**0 失败**。
- 返修轮数 = 0；一次通过率：**待父会话复核**。
- 耗时：**以 Stratix 时间戳为准**，本报告不自算起止时间。

## 自报

- 模型标识：`newapi/glm-5.4` —— 取自运行时上下文的 Current model identity（网关路由标签），**未从上游 API 响应体回读**。
  ⚠ 与角色档案「绑定本地模型」的说法对不上：本次运行实际路由到的是 `newapi/glm-5.4`，请父会话知悉。
- 运行时：`node -v` = **v23.11.1**，`npm -v` = **10.9.2**（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）。
  子进程版本探针（`NODE_OPTIONS="-r <探针.cjs>"` 包住 `npm run typecheck`）：8 个 node 进程全部自报 v23.11.1，
  execPath 都在 mise 的 23.11.1 目录下。
- 工作位置：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796737205374_4/worktree`，
  分支 `autopilot/mission-gitignore-fixture-logs`，基线 `c242df9f` = `origin/master`
  （`git log HEAD..origin/master` 为空，**无漂移**，没碰到写范围）。git 2.56.0。
- 任务号真源：`/home/hotjp/Work/stratix-autopilot-data/world-snapshot.json` 里有 `"id":"mission_1796618059913_144"`
  （phase=running，P3，标题与本单一致）。

## 改动文件清单（4 个，全部在 G1 写范围内）

| 文件 | 改动 |
|---|---|
| `.gitignore` | 第 43 行加一行 `why` 注释，第 44 行加 `!**/__fixtures__/**/*.log`（`*.log` 仍在第 42 行，既有引用不受影响） |
| `src/architecture/__tests__/repo-ignore-rules.test.ts` | 新增，4 条用例 |
| `DEV.md` | §4「数据、缓存和日志」末尾加 3 行（第 70–72 行） |
| `reports/weak-model/mission_gitignore_fixture_logs.md` | 本报告 |

没有新增或 `git add -f` 任何 `.log` 夹具；既有的 `task-253/kimi-code-quota-429.log` 原样保留。

## 第 2 步 D：真实输出（改动后，本 worktree）

```
$ git check-ignore -v --no-index src/app/services/cli-transport/adapters/__fixtures__/sample/x.log
.gitignore:44:!**/__fixtures__/**/*.log	src/app/services/cli-transport/adapters/__fixtures__/sample/x.log
$ git check-ignore -v --no-index logs/x.log
.gitignore:41:logs/	logs/x.log
$ git check-ignore -v --no-index npm-debug.log.1
.gitignore:45:npm-debug.log*	npm-debug.log.1
$ git check-ignore -v --no-index tmp/x.log
.gitignore:83:tmp/	tmp/x.log
$ git ls-files | grep '__fixtures__/.*\.log$'
src/app/services/cli-transport/adapters/__fixtures__/task-253/kimi-code-quota-429.log
```

`-q` 下的退出码（合同 B 与验收命令用的口径）：

```
1 src/app/services/cli-transport/adapters/__fixtures__/sample/x.log
0 logs/x.log
0 npm-debug.log.1
0 tmp/x.log
```

说明：`-v`（verbose）模式下 git 把「命中否定规则」也算作 matched，所以夹具样本在 `-v` 下 exit 0 并打印 `!` 规则；
`-q` 下才是 1。两种口径都是真实输出，别把 `-v` 的 exit 0 读成「仍被忽略」。

## 验收（最后一次代码改动之后，按派单顺序各跑一遍）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| V1 | `npm run typecheck` | 0 | 无 tsc 报错 |
| V1 | `npm run typecheck:app` | 0 | 无 tsc 报错 |
| V1 | `npm run typecheck:tests` | 0 | 无 tsc 报错 |
| V2 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` / `Tests: 31 passed, 31 total` |
| V3 | `test "$(git check-ignore -q --no-index …__fixtures__/sample/x.log …; echo $?)" = "1"` | 0 | — |
| V3 | `test "$(git check-ignore -q --no-index logs/x.log …; echo $?)" = "0"` | 0 | — |
| V5 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530 total` / `Tests: 19 skipped, 8585 passed, 8604 total` / `Time: 61.611 s` |
| V6 | `git diff --check` | 0 | 无输出 |

- V6 补一句：`git diff --check` 不查未跟踪文件，所以暂存后又跑了 `git diff --cached --check`，它和提交在同一条 `&&` 链里 —— 链没断才有这个 commit。
- 用例数增量：架构套件只跑既有 4 份测试时 27 条，加上新文件后 31 条，增量**恰好 +4**（= 新增用例数）。新文件在全量 jest 里是 `PASS`。
- 全量 jest 之前：`nproc` = 20，load average 1.05 / 0.66 / 1.18；没有和别的重命令并行。
- 施工中红过的验收命令：**无**。只有变异抽检时故意改坏 `.gitignore` 的两轮是红的（见下）。

## 变异抽检（新测试有没有咬住）

| 变异 | 改法 | 结果 |
|---|---|---|
| M1 | 删掉 `.gitignore` 的 `!**/__fixtures__/**/*.log` 一行（恰好命中 1 处） | `Tests: 1 failed, 3 passed` —— 夹具样本那条红 |
| M2 | 删掉 `logs/`、`*.log`、`npm-debug.log*`、`tmp/` 四行（各恰好命中 1 处） | `Tests: 3 failed, 1 passed` —— 三条「仍被忽略」全红 |

两轮之后都 `cp` 还原并 `cmp` 确认一致。杀死 2 处、存活 0 处。

## 偏差（合同 vs 实做，请父会话裁决）

1. 仓根路径写成 `path.resolve(__dirname, '..', '..', '..')`（同目录既有四份测试的写法），与派单里的 `'../../..'` 等价。
2. B 的四条断言用 `it.each` 写成 **4 条独立用例**（分两个 `describe`），没有把三条「仍被忽略」塞进一个 `it` ——
   这样每条断言的退出码单独可见，变异抽检才能逐条看清。
3. 多加了一道守卫（`repo-ignore-rules.test.ts:30`）：`check-ignore` 的退出码不是 0 / 1 时直接判失败，
   git 缺失时抛出 `result.error`，不把 null 冒充成「不被忽略」。合同没写，属于防假绿。

## 已知限制

1. 三条「仍被忽略」的用例各自被**两条**规则同时守着（`logs/x.log`：`logs/` 与 `*.log`；`npm-debug.log.1`：`npm-debug.log*` 与 `*.log`；
   `tmp/x.log`：`tmp/` 与 `*.log`），所以单删一条规则不会让它们变红（例如只把 `*.log` 改名，它们仍绿）；M2 四条一起删才红。
   它们证明的是「这些路径仍被忽略」，不是「某一条具体的规则还在」。
2. 全量 jest 的 `Tests:` 总数**没有**改动前的基线（15 分钟预算内没跑第二遍全量）；增量是在架构套件上核的（27 → 31，+4）。
3. `node_modules/**/__fixtures__/*.log` 这条没法在本 worktree 上探：`node_modules` 是指向主检出的符号链接，
   `git check-ignore` 报「致命错误：路径规格 … 位于符号链接之后」（exit 128）—— 环境现象，不是规则问题。
   改用别的被排除目录验证了「父目录被排除时例外不生效」：`dist/x/__fixtures__/a.log` 命中 `.gitignore:8:dist/`（`-q` exit 0），
   `.test-worktrees/w/__fixtures__/a.log` `-q` exit 0。
4. 规则只在 git 2.56.0 上验证过；其它 git 版本的 `check-ignore -q` 退出码语义按官方文档应一致，未实测。
5. 模型标识是网关路由标签，不是上游回读值（见「自报」）。
