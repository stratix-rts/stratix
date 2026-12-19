# typecheck 堆 OOM 修复：6144 上限 + 存量指令单行清障（task_1797666983472_1）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797666983472_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task-typecheck-oom-fix
$ git rev-parse --short HEAD
ac0dfe20
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

## 0. 结论一行

OOM 根因坐实且不止一处：`typecheck` / `typecheck:app` 于 2026-12-18 17:45（a57c1e86）被人为加上 2048 上限，
而 **`typecheck:tests` 从未有过上限**，跑在 node 23.11.1 默认堆 **≈1048MB** 上，面峰值 ≈1932MB ⇒ 必然
`FatalProcessOutOfMemory`（本单实测复现 exit 134）；本单把三条 typecheck 家族脚本统一钉到 **6144**（对齐 lint 4096
先例）后，`typecheck` 3×、`typecheck:app` 3× 全绿，门禁运行窗口零新增 coredump。存量 `@ts-expect-error` 清障
**未执行**：实证该指令在 tests 面（allowJs）失效、但在 typecheck/app 面（无 allowJs）承重（压着 TS7016），
「仅删这一行」会让验收①③转红 —— 按越域先 question 纪律保留原行并外部化（见 §3），需父会话扩权仲裁。

## 1. 修复改动（package.json，逐条）

| 脚本 | 修前 | 修后 |
|---|---|---|
| `typecheck` | `NODE_OPTIONS='--max-old-space-size=2048'` | `--max-old-space-size=6144` |
| `typecheck:app` | `NODE_OPTIONS='--max-old-space-size=2048'` | `--max-old-space-size=6144` |
| `typecheck:tests` | **无上限**（默认堆 ≈1048MB，134 元凶） | 新增 `NODE_OPTIONS='--max-old-space-size=6144'` |

`src/world/scenes/spike/spike-scene.ts`：**与 HEAD 逐字节一致，零改动**（原因见 §3；该文件不在本单最终 diff 里）。
最终 diff 范围 = `package.json` + `reports/**`，无越域。

## 2. tsconfig.test.json vs app 面文件量差异（brief 第 3 项）

两套配置都把全量 `src/**` 拉进程序，差异在**附加面与排除面**：

| 面 | include 额外面 | exclude 排除 | allowJs |
|---|---|---|---|
| `tsconfig.app.json`（及 typecheck 面） | 仅 `vite.config.ts`；排除 gateway 301 个 ts | `**/*.test.ts`(866) + `*.spec.ts`(1) 不进 app 面 | ❌ |
| `tsconfig.test.json` | `tests/**`(147，排除 e2e/utils 54 后净 93) + `scripts/**` 指名 8 个 | 排除 `tests/e2e`、`tests/utils`（归 electron 面） | ✅（vendor/pixelfx ESM 源码进编译） |

- src：1854 个 `.ts` + 1 `.vue`（app 面含全部 src 测试文件以外的代码；866 个 `src/**/*.test.ts` 只进 tests 面）。
- 全仓（src+tests+packages）ts 总行数 ≈ 64.4 万；packages/task-engine 21 + contracts 10 个 ts（由 build:task-engine 预编译，dist 进 `@stratix/*` 别名）。
- ⇒ tests 面程序 = src 全量 + 93 tests + 8 scripts + **allowJs 推断**，是三面中最大的程序 —— 与实测峰值最高（1932MB）一致。

## 3. ⚠️ 冲突升级：第 22 行 `@ts-expect-error` 是双面行为，不能单删（越域先 question）

父会话预检只在 tests 面看过（TS2578 unused）。实测（钉版 node 23.11.1，各 3 次，日志在 `reports/ops/verify-logs/`）：

```text
# 删指令后 typecheck 面（tsconfig.typecheck.json / app 面，无 allowJs）：
src/world/scenes/spike/spike-scene.ts(25,47): error TS7016: Could not find a declaration file
for module '../../../../adapters/phaser/SpriteStack'. ... implicitly has an 'any' type.
# 3 连跑：exit=2 ×3（typecheck-postdelete-evidence-{1,2,3}.log）
```

- 根仓 `adapters/phaser/` 只有 `SpriteStack.js`（无 `.d.ts`）；上游声明在 vendor 副本 `spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts`，而 vendor 属**禁改**。
- tests 面有 `allowJs: true` ⇒ 从 `.js` 推断出类型 ⇒ 指令失效（TS2578）；
  typecheck/app 面无 allowJs ⇒ 模块无声明 ⇒ TS7016，**正是这条指令在压着**。
- 即：删 ⇒ ①③ 红（TS7016）；不删 ⇒ ② 红（存量 TS2578）。两面不可能靠这单行同时变绿，扩权范围不足。
- **本单选择**：保留原行（工作树不引入新红），验收②外部化。
- **给父会话的选项**（按代价排序）：
  a. 扩权本文件：把指令改为 `// @ts-expect-error TS7016 上游 SpriteStack.d.ts 未随迁（allowJs 面失效系预期）` 的
     面间折衷不可行（tests 面仍 TS2578）——**真正可行的是**：扩权新增 `src/adapters/phaser/SpriteStack.d.ts`
     （内容 = vendor 副本声明，或最小 `export {}` 占位 + 该文件本就在本地接口断言路径上），随后删第 22 行指令，三面全绿。
  b. 或扩权给 `tsconfig.typecheck.json`/`tsconfig.app.json` 加 `allowJs`（影响面大，不建议）。
  c. 或撤销验收②，接受 TS2578 存量（不推荐：门禁红字常驻）。
- 收割者若按 checkpoint 直接删行：请同步跑 ①③（会现 TS7016 ×3 面），勿只验 tests 面。

## 4. bisect：tsc 峰值首现点（方法 + 证据）

**方法**：`git archive <ref>` 抽历史树到临时目录（不动工作树索引）+ 软链现 node_modules，裸/定上限跑
`tsc -p tsconfig.app.json --noEmit`（历史树缺 task-engine dist 的提交 exit 2 属既有存量错，不影响内存量测），
`/proc/<pid>/VmHWM` 每 3-5s 采样峰值 RSS；再以 `v8.getHeapStatistics().heap_size_limit` 实测本机默认堆
（node23.11.1=1048MB，node24.22.1=1120MB）作死亡判据。经验校准：死亡时 VmHWM ≈ 堆上限 + 50~130MB 非堆开销
（16:13 实测：heap 1120 死于 VmHWM 1173）。

| 日期 | 提交 | 文件量(src+pkgs) | app 面峰值 | 判定 |
|---|---|---|---|---|
| 11-07 | 5a083c27 | 852 | 878MB | 绿 |
| 12-05 | c7bfcbab | 1045 | 938MB | 绿 |
| 12-10 | 1761f479 | 1316 | （死时 VmHWM ~1167） | **exit 134 首个死亡点** |
| 12-12 | c4b9d22e | 1405 | 1465MB | 裸跑必死（>默认堆+开销阈值） |
| 12-15 | b3161bb4 | 1626 | 1448MB | 同上 |
| 12-17 | d10c177a | 1792 | 1499MB | 同上 |
| 12-18 | 4a8a997f | 1871 | 1516MB | 同上 |
| 12-19 | ac0dfe20(HEAD) | 1908 | 1512MB | 裸跑必死；6144 下全绿 ✓ |

**首现结论**：tsc 峰值越过裸 node 默认堆（≈1.0–1.1GB）的窗口 = **2026-12-06（938MB）→ 12-10（首次实测死亡）**
之间；12-12 起稳超 1.4GB，逼近 2048 无余量区。当前最高面为 tests 面 **1932MB**（6144 下量得）——2048 上限对
tests 面无意义（其元凶是根本没上限），对 app/typecheck 面余量也已不足 25%，故统一 6144（lint 4096 先例 + 4 倍余量）。

**为什么 coredump 首条是 12-18**：SIGABRT+node 记录 12-18 才首现（14:57:22 `npm run typecheck:app`，当时无上限、
默认堆必死）；12-02 起 electron SIGTRAP 记录仍在 ⇒ journal 保留期覆盖 12-02 之后，12-10~12-17 的观测空白说明
该窗口内无人以崩溃配置跑全量类型门禁，非日志被清理。

**2048 上限落地史**：a57c1e86（2026-12-18 17:45:58，WIP task_1797585252307_27）给 typecheck/typecheck:app 加
2048 —— 当天即止住这两面的脚本内崩溃；**但 typecheck:tests 漏加**，此后其裸默认堆崩溃持续到今天：
12-18 23:13、12-19 10:56、11:44、14:40、14:41（coredumpctl cmdline 全录）⇒ 本单补上 6144。
另注：上限落地后仍有大量崩溃是 **jest 无上限** 与 **`npm exec tsc` 裸调用（绕过脚本上限）**，不在本单写域，见 §7 交接。

## 5. coredumpctl 证据（验收④）

- 修前基线（开工时 ~15:47）：`coredumpctl list --since=today | grep -c SIGABRT` = **36**；按干净口径（SIGABRT∧node）
  今日 38、12-18=29、其余天 0。
- 门禁矩阵运行窗口（日志 mtime 16:04:26–16:06:36，typecheck 3× + typecheck:tests 3× + typecheck:app 3×）：
  **零新增 SIGABRT** ✓（窗口前一 cr 记录 15:58:04/05，后一 16:08:35）。
- 会话内账本 +4（36→40）：15:58:04/05（`npm run typecheck:tests`，无 `-s`，非本单逐字命令行，发生在本工作树，
  推定并行预检/他者，恰为修前无上限行为的活体复现）、16:08:35 + 16:13:37（**本单有意的修前 OOM 复现**：
  bisect 12-10 点与 tests 面无上限探针，cmdline 可查）。除两次有意复现外，本单门禁运行零崩溃。

## 6. 修复前后对照（钉版 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v`=v23.11.1 逐条前置）

| 跑法 | 修前 | 修后 |
|---|---|---|
| `npm run -s typecheck:tests`（脚本无上限） | **exit 134**（开工基线，FatalProcessOutOfMemory）；无上限裸探针复现 134，死时 VmHWM 1173MB | —（见 §3 外部化） |
| `npm run -s typecheck` ×3 | （有 2048，勉强活：峰值 1075MB，余量 ~0） | **exit 0 ×3**（6144，峰值 1054MB） |
| `npm run -s typecheck:app` ×3 | （2048 下 1516MB 级余量不足） | **exit 0 ×3** |
| tests 面峰值量测 | 无上限=死 | 6144→1932MB 绿；2048→1976MB 勉强活（余量 ~70MB） |

验收①③ 达成（各 3 次 exit 0，日志 `reports/ops/verify-logs/{typecheck,tc-app}-restored-{1,2,3}.log`）。
验收② 外部化（§3）；验收⑤ 全量 jest 归父会话（本单未跑）。

## 7. 交接（本单未动的相邻雷）

1. §3 的指令双面冲突，需扩权仲裁（选项 a 为推荐路径）。
2. `typecheck:tests` 修绿仍需删第 22 行（或 §3a 落地后删）——一行改动，收割时可执行。
3. jest / `npm exec tsc` 裸调用均无堆上限，今日 coredump 里 jest 占比过半 —— 建议另开单统一钉上限。
4. `npm exec tsc -p tsconfig.app.json`（绕过脚本上限）今日 10:19 / 13:23 各崩一次 —— 需要口径统一走 npm scripts。
5. 测量纪律备注：cpu-lock.sh 在本通道沙箱内 flock 落只读区失效（脚本仍串行执行命令）；本单 CPU 密集跑全部单任务串行（后台 job 逐个排队，无并行 tsc/jest）。
