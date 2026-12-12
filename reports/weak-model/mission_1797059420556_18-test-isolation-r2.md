# atlas-agent-move 测试隔离 R2 · mission_1797059420556_18

## 结论

- 执行者：衡镜（Stratix 高级产品与工程 worker）。
- 自报模型：`kimi-code/k3.1-pro`（任务合同给定身份；本会话无法从上游响应体独立回读校验）。
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797059456978_18/worktree`
- 分支：`stratix/task_1797059456978_18`
- 基线：`a014f387`；开工无冲突 `git cherry-pick a2a9824b`，得到测试修复提交 `53a3f67d`。
- 目标隔离已验证：worktree 内放置未跟踪 `.stratix/project.json` 与 `.stratix/roster/pollution.json` 时，`atlas-agent-move.test.ts` 5/5 全绿，`not.toContain('<stratix-project>')` 未放宽。
- 全量 `npx jest` 未达到合同的 0 失败：未改动的 `delivery-gate-service.test.ts:563` 失败，单独复跑仍失败。本单按边界不修无关用例，不伪报全绿。
- `npx tsc --noEmit` 0 错；常规 ESLint 命令 0 error（该测试文件被仓库配置 ignore，详见验证节）。
- 未改生产代码、boot/health 测试、forbiddenPaths；未 push、未开 PR、未 merge。

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797059456978_18/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797059456978_18
```

## 改动文件与机制

唯一代码改动：`src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts`（续用 R1 WIP，+104/-70）。本报告为另一新增文件。

- `Harness` 保存 `originCwd`（`:24-30`）。
- `makeHarness` 创建临时目录后，以 `realpath` 归一并 `process.chdir` 到该目录（`:74-83`），使待分配任务的 cwd 与项目解析根都不再指向共享检出。
- 装配失败路径恢复原 cwd 并删除临时目录（`:154-159`）；正常 `cleanup` 也先恢复 cwd，再停服务、关库和删目录（`:184-191`），避免 Jest worker 复用时泄漏 cwd。
- 目标断言仍在 `:359-360`：派发 cwd 必须等于当前临时 cwd，且 prompt 不得含 `<stratix-project>`。alpha/beta 项目块的正向断言 `:374-377` 也原样保留。
- 共享夹具覆盖文件内 5 条用例；只有「移动只改当前归属并留日志…」的待分配任务依赖进程 cwd，其余用例均派发至显式 alpha/beta 副本根，隔离后语义不变。

调用链只读核对：`src/stratix-gateway/service/boot.ts:458-465` 将无副本归属的派单根回落到 `nodeProcessCwd()`，并把它交给项目上下文 loader；`src/app/services/task-service.ts:4717,4752` 分别取 cwd 和项目块；`src/app/services/project-context-loader.ts:541-568` 从该根的 `.stratix` 读取契约。这确认了污染机制，本单没有改变这条生产语义。

## 同类审计

审计命令：`git grep -n "process.cwd()"`，并交叉搜索 `resolveProjectContextBlock`、`<stratix-project>`、`provideProjectContext`、`createProjectContextLoader`、`bootStratixService` 的测试调用方。

### 项目块注入链路

| 用例/位置 | 是否依赖真实 cwd 解析注入块 | 处置与免疫证据 |
|---|---|---|
| `atlas-agent-move.test.ts:328-400`「移动只改当前归属…」 | **是**：`:350` 待分配派单，`:360` 无项目块断言 | 已由夹具 `:78-83` 钉临时 cwd；成功/失败路径均恢复；污染环境下 5/5 通过，未放宽断言。 |
| `src/app/__tests__/task-service.test.ts:2155-2327` | 否 | `makeHarness` 在 `:310-344` 直接装配 task service；测试通过 `provideProjectContext` 注入纯数据或显式 provider，未接真实 loader，不读 cwd。`:2248,2265,2311` 的负向断言分别针对续发、null/缺省/抛错和关闭开关，均免疫。 |
| `src/app/__tests__/project-context.test.ts:248-462` | 否 | builder/provider/resolve 的纯函数测试，快照由 `sampleInput` 或桩 provider 提供，无 fs/cwd。 |
| `src/app/__tests__/project-context-loader.test.ts:310-350` | 否 | loader 的 `root` 显式返回测试 `tmpRoot`（`:321-335`），缺省 root 测试不读盘。文件 `:373` 的 `process.cwd()` 仅用于仓根静态分层扫描，不参与项目块注入；atlas 已恢复 cwd，不会带偏它。 |
| `src/stratix-gateway/service/__tests__/task-execution.test.ts:306-353` | 否 | 直接 `createStratixService`，`cwdProvider` 固定为 `/tmp/m0-instance-root`，项目 provider 固定返回「雨林哨站」（`:323-330`），不读共享 `.stratix`。 |
| `src/stratix-gateway/service/__tests__/requirement-gate-wiring.test.ts:215-259` | 会经真实 boot/cwd 形成项目块，但断言不依赖该块 | 临时 `dataDir` 不替代项目根；不过 transport 输出固定，`:239-256` 只验任务终态、需求门账本、编组任务相位与守门调用，不断言 prompt/cwd。全量污染运行中该文件通过，因此结果免疫，无需为本单扩大 chdir 面。 |
| `src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts:167-204` | 否 | 显式 `instanceRegistry` 将默认副本根钉到临时 `root`（`:177-203`）。本单遵守边界，未改 boot 测试。 |

### `process.cwd()` 的其余测试命中

| 位置 | 审计结论 |
|---|---|
| `src/app/__tests__/cli-transport-claude-retry-diagnosis.test.ts:166-168,437-441,668,1176` | 用真实 cwd 派生转写诱饵目录，验证诊断器不得把缺失 cwd 回落到进程 cwd；不是项目块注入，不改。 |
| `e2e-tests/m0-project-context/fake-cli.ts:42`、`e2e-tests/m1-instance-switch/fake-cli.ts:42` | 子进程只上报自身 cwd 供端到端断言，不负责项目根解析，不改。 |
| `e2e-tests/perf-baseline/perf-service-process.ts:60`、`e2e-tests/qa-full-flow/qa-service-process.ts:132` | cwd 仅作为未显式传沙盒根时的进程级缺省，不走项目块断言，不改。 |
| `tests/e2e/global-setup.world-sync.ts:38` | 将 cwd 显式传给子进程 spawn，不解析项目块，不改。 |

审计结论：只有 atlas 目标用例的断言结果会被共享检出的 `.stratix` 改变；没有第二条需要同类修复的 `not.toContain('<stratix-project>')` 真实 cwd 用例。

## 生产侧证据（只报告，不改代码）

已确认行为：角色显式处于待分配（`instanceId: null`）时，`src/stratix-gateway/service/boot.ts:451-460` 不回落活跃副本，但会把派单根回落到进程 cwd；`:462-465` 让项目上下文从同一根加载，最终由 `src/app/services/task-service.ts:4752` 注入。因此，只要进程 cwd 存在有效 `.stratix`，待分配任务就会得到该项目的契约块。

这是否属于「待分配任务误解析默认副本项目块」的产品缺陷，需父会话另立产品单裁决；本单只消除测试对共享检出状态的依赖。

## 真实验证输出

以下 Jest 运行均在上述两份未跟踪 `.stratix` 文件在场时执行；验证后已删除这两份临时文件。

### 1. 合同目标命令

```text
$ npx jest src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts
PASS src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts (5.689 s)
  Atlas Agent 归属移动（真实 service 接线）
    ✓ task_183：外部接管后内置不能重复派单，任务/审计同源且切回后历史不变 (72 ms)
    ✓ task_175：副驾拿到真实契约/信箱通道，投递只产生目标项目任务与消息回执 (21 ms)
    ✓ 全局副驾从持久化名册路由非活跃项目，经真实执行环汇总且不改项目文件 (22 ms)
    ✓ 移动只改当前归属并留日志；后续任务 cwd、任务归属与项目块都来自目标项目 (29 ms)
    ✓ 执行中移动先拦截；确认后停止当前任务、保留旧任务归属，再移动并记强制停止日志 (35 ms)

Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
Snapshots:   0 total
Time:        5.843 s
Ran all test suites matching /src\/stratix-gateway\/service\/__tests__\/atlas-agent-move.test.ts/i.
```

### 2. 全量 Jest（有 1 个无关失败，不能记为全绿）

```text
$ npx jest
Summary of all failing tests
FAIL src/app/__tests__/delivery-gate-service.test.ts
  ● 超时 kill（真实 spawn） › 超时杀整棵树：bash 的孙进程（jest worker 同款，sleep 300 代替）一并被收走，执行器不等孤儿
    expect(received).toBe(expected) // Object.is equality
    Expected: false
    Received: true
      at Object.<anonymous> (src/app/__tests__/delivery-gate-service.test.ts:563:19)

Test Suites: 1 failed, 1 skipped, 646 passed, 647 of 648 total
Tests:       1 failed, 19 skipped, 10998 passed, 11018 total
Snapshots:   1 passed, 1 total
Time:        147.273 s
Ran all test suites.
```

单独复跑仍红：`npx jest src/app/__tests__/delivery-gate-service.test.ts -t "超时杀整棵树"` 得到 `1 failed, 14 skipped`，同一 `:563` 断言，`alive` 仍为 `true`。该文件不在本单 diff 中，且问题不属于 atlas/项目块链路；未修改它，也未用排除测试的方式伪装 0 失败。

### 3. TypeScript

```text
$ npx tsc --noEmit
（无输出，退出码 0）
```

### 4. ESLint

```text
$ npx eslint src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts
0:0  warning  File ignored because of a matching ignore pattern. Use "--no-ignore" to override
✖ 1 problem (0 errors, 1 warning)
（退出码 0）
```

补充执行 `--no-ignore` 会因该测试文件未被 `tsconfig.eslint.json` / `plugins/dsh-bridge/tsconfig.json` 覆盖而得到 parsing error；这是仓库现有 lint 配置边界，不是测试源码 lint 通过。本单不越界修改 lint/tsconfig。

## 弱模型评估指标

当前基线工作树没有 `docs/WEAK-MODEL-EVAL.md` 与 `docs/UBIQUITOUS-LANGUAGE.md`；指标按仓库历史版本 `02de03d6` 的六项表记录，术语按历史版本 `f97f67a5` 使用「副本 / 角色 / 任务合同 / worktree」。

| 指标 | 本单记录 |
|---|---|
| 一次通过率 | 待父会话复核；worker 自验目标测试一次通过，全量验收因上述无关失败未全通过。 |
| 平均返修轮数 | R2 内质量返修 0 轮；任务级经历 R1→R2 一次返修，R1 中断原因为基建 429，非代码失败。 |
| 越界次数 | 0；最终 tracked diff 仅 allowed 的 atlas 测试与本报告。临时 `.stratix` 复现文件已清理。 |
| 真实测试通过 | 目标 1 suite / 5 tests 全绿；全量 646 suite 通过、1 失败、1 跳过，10998 tests 通过、1 失败、19 跳过；tsc 退出 0。 |
| 人工介入次数 | 0。 |
| 单任务耗时 | 本 R2 从 cherry-pick 时间 15:11:20 到初次交表记录 15:18:34 约 7 分钟；不含父会话复核/合并。 |
