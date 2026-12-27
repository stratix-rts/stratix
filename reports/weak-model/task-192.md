# task_192 — @stratix-rts/task-engine 抽离验收记录

- 分支：`autopilot/task-192-task-engine`
- Model：`glm-5.3-flash`（按派单标识记录）
- 一次通过：否。首轮 G2 判定 `write_scope_violation`，唯一越界文件为根 `jest.config.js`；首轮 SPEC 错把允许路径写成 `jest.config.cjs`，R2 明确允许真实文件，但未取消写范围门禁。
- 首轮自返修轮数：3（测试自包名 TS 映射；core 类型本地作用域与过期架构豁免；CJS/ESM 生产双产物及 lint 顺序）。
- 父会话带差异返修轮数：R2 为第 1 轮，R3 为第 2 轮。
- 截至 R3 的 G2 越界次数：1（即上述首轮根 `jest.config.js`）。
- 人工介入：0。
- 耗时：约 15 分钟（2026-12-05 14:09:10–14:23:57，Asia/Shanghai）。
- 全量 Jest：未运行，按派单由父会话负责；以下均为明确列出的包级/定向/架构测试。

## 最终实现

- `packages/task-engine` 持有 task/mission 状态机、brief、依赖/副本隔离、优先级/WIP 队列、G1/G2、结果信封与计数解析的唯一纯实现。
- 原 core/app 文件为兼容出口；架构测试以函数引用相等验证真实复用。
- 根通过 `file:packages/task-engine` 接包。Jest/ts-jest 映射 public entry 源码；根构建和类型检查显式先构建包。
- 包同时产出 CJS 与 ESM，分别供 Node backend 和 Vite frontend；无第三方运行时依赖。
- 结果信封用 `TaskResultEnvelope<TEvaluation>` 避免包反向依赖 app；app 继续以既有 `TaskResultEvaluation` 实例化。
- 未新增状态、锁、store/SQLite/transport 或 LRA 运行时调用。旧 `TaskStatus` 重复定义消失后，按架构扫描要求移除过期 W-04 豁免。

## 最终命令与原始摘要

### 包独立验收

工作目录：`packages/task-engine`。

- `npm run build`：exit 0；CJS、ESM 与声明文件生成成功。
- `npm run typecheck`：exit 0；`tsconfig.json`、`tsconfig.esm.json`、`tsconfig.test.json` 均通过。
- `npm test`：exit 0。

```text
Test Suites: 5 passed, 5 total
Tests:       44 passed, 44 total
Snapshots:   0 total
Time:        0.783 s, estimated 1 s
Ran all test suites.
```

### 根类型与生产构建

均在仓库根目录运行。

- `npm run typecheck`：exit 0。
- `npm run typecheck:app`：exit 0。
- `npm run typecheck:tests`：exit 0。
- `npm run build`：exit 0；backend `tsc && tsc-alias` 成功，frontend Vite `313 modules transformed`，`✓ built in 4.64s`。仅有既有 chunk >500 kB 警告。
- 生产 Node smoke：exit 0。真实执行编译后 core 兼容出口的 `queued -> running -> completed`，断言 core 与包函数引用相同，G2 审计通过。

```text
production smoke: task queued -> running -> completed; core identity and G2 audit OK
```

### 根相关既有测试与架构防退化

命令：

```bash
npm test -- --runInBand \
  src/core/__tests__/task.test.ts \
  src/core/__tests__/mission.test.ts \
  src/core/__tests__/mission-model.test.ts \
  src/core/__tests__/mission-unlock.test.ts \
  src/core/__tests__/instance-scope-filter.test.ts \
  src/app/__tests__/task-delivery.test.ts \
  src/app/__tests__/task-result-envelope.test.ts \
  src/architecture/__tests__/task-engine-boundary.test.ts \
  src/architecture/__tests__/architecture-laws.test.ts
```

exit 0：

```text
Test Suites: 9 passed, 9 total
Tests:       213 passed, 213 total
Snapshots:   0 total
Time:        7.29 s
Ran all test suites matching ...
```

其中结果信封测试真实运行 SQLite、git worktree、G2 持久证据与 HTTP 列表/等待链路。

删除 `packages/task-engine/dist` 后运行：

```bash
npm test -- --runInBand \
  src/core/__tests__/task.test.ts \
  src/architecture/__tests__/task-engine-boundary.test.ts
```

exit 0，证明根测试不依赖已有构建产物：

```text
Test Suites: 2 passed, 2 total
Tests:       60 passed, 60 total
Snapshots:   0 total
Time:        3.212 s
Ran all test suites matching ...
```

`npm run test:arch -- --runInBand`：exit 0。

```text
Test Suites: 3 passed, 3 total
Tests:       21 passed, 21 total
Snapshots:   0 total
Time:        4.743 s, estimated 5 s
Ran all test suites matching /src\/architecture/i.
```

对改动的非测试产品文件运行 `npx eslint --max-warnings 0 ...`：exit 0，无输出。测试目录按仓库 ESLint 规则忽略，由上述 TypeScript/Jest 验收覆盖。

## 返修原始事实

1. 首轮包 `npm test`：exit 1，`5 failed, 5 total`，`Tests: 0 total`；原因是 ts-jest 不能解析自包名到尚未生成的 dist。补测试 tsconfig public-entry 映射后 5 suites / 44 tests 通过。
2. 首轮根类型检查：exit 2；`export type ... from` 未把类型名引入 `src/core/types.ts` 本地作用域。首轮相关根测试同时 exit 1（7 suites 编译失败，架构账本另报 W-04 过期）。补纯类型 import 并移除真实过期豁免后，根类型与 9 suites / 213 tests 通过。
3. 首轮根生产 build：backend 成功、frontend exit 1，Rollup 不能从单一 CJS 产物解析 `MAX_SELECTION_SIZE` 命名导出。改为 CJS/ESM 双产物后完整 build 通过。ESLint 首次调用因测试目录被仓规忽略而 exit 2；限定到实际产品文件后修复 import 顺序/未使用类型，最终 exit 0。

## 附加检查冲突（未隐瞒）

`npm run check:lockfile`：exit 1。现有 `scripts/check-lockfile.mjs` 将 npm 本地链接必需的标准锁项视为非法 URL：

```text
package-lock.json contains private or non-public package URLs:
- node_modules/@stratix-rts/task-engine: packages/task-engine
Regenerate the entry with the public https://registry.npmjs.org/ registry.
```

本任务明确要求 npm 本地 `file:` dependency 或等价方式；该脚本路径不在允许写范围内，因此未修改检查器、未伪造 registry URL。`npm install --ignore-scripts` 本身 exit 0，锁文件仅新增本地包链接及包元数据，共 15 行。

## 写范围

最终 git diff 仅包含派单允许的包目录、列出的 core/app/架构/根配置与锁文件，以及本报告。`git diff --check` 通过。构建产生的 `dist`、安装产生的 `node_modules` 均未进入 git diff。

## R2 差异返修与真实验收

R2 保留首轮提交 `cefb7dca43039ee67d292db8c844cb9a84ee2f71`，只修复锁文件检查器、增加针对性回归测试并修正本报告；未重设计任务状态机，未新增 LRA 功能，未修改 Electron/HUD/world/gateway 或门禁阈值。

- `scripts/check-lockfile.mjs` 仅接受 `link: true` 的 npm 本地相对路径锁项；普通非法相对路径仍判为 `invalid URL`，私有/非公开 HTTP(S) registry URL 即使带 `link: true` 也仍被拒绝。
- 新增 `scripts/__tests__/check-lockfile.test.mjs`，使用 Node 内置测试运行器覆盖上述放行与拒绝路径。
- 按 R2 指定的真实脚本 `build:task-engine` 和包级 `npm test` 验收，未为旧 SPEC 中不存在的命令重命名脚本。

以下命令均在任务 worktree 根目录真实执行：

- `npm run check:lockfile`：exit 0。
- `npm run build:task-engine`：exit 0。
- `npm --prefix packages/task-engine test`：exit 0；`5 passed` suites，`44 passed` tests。
- `npm run typecheck`：首次 exit 2，原因是当前环境没有 `node_modules/@stratix-rts/task-engine` 本地链接，并非源码类型错误；执行 `npm install --ignore-scripts` 补齐依赖后重跑 exit 0。安装未改动 tracked 锁文件。
- `npm run typecheck:app`：exit 0。
- `npm run typecheck:tests`：exit 0。
- 派单指定的 `npx jest src/core/__tests__/task.test.ts src/core/__tests__/mission.test.ts src/core/__tests__/mission-model.test.ts src/core/__tests__/mission-unlock.test.ts src/app/__tests__/task-delivery.test.ts src/app/__tests__/task-result-envelope.test.ts --runInBand`：exit 0；`6 passed` suites，`183 passed` tests。
- `node --test scripts/__tests__/check-lockfile.test.mjs`：exit 0；`3 passed`，`0 failed`。
- `git diff --check`：exit 0。

R2 全量 Jest、完整 `npm run build`、lint 和架构测试均未运行；按派单由父会话负责全量 Jest、最终改动范围审查及后续集成。本 worker 不自称父复核已完成。

## R3 差异返修与真实验收

R3 是父会话带差异返修第 2 轮。R2 父复核已通过 G2、包独立 5 suites / 44 tests、根三向 typecheck、生产 build、架构 3 suites / 21 tests、锁文件检查及 3 个 Node 回归测试；父会话追加完整 scoped ESLint 时发现 7 个 `packages/task-engine/src/*.ts` 文件均因未纳入 `tsconfig.eslint.json` 类型工程而报 parsing error。

本轮仅将 `packages/task-engine/src/**/*` 加入 ESLint 专用工程的 `include`，保留原有 src/e2e/bin/tools 覆盖、继承的 exclude 语义和构建 tsconfig 产物边界；未修改 ESLint 规则、豁免或门禁阈值。接线后首次 ESLint exit 1，揭示 `packages/task-engine/src/mission-queue.ts` 的 1 个真实 `import/order` 错误，以及本地包尚未构建导致兼容出口的 11 个 `import/no-unresolved` 错误。修复 import 排序，执行 `npm install --ignore-scripts` 补齐本地依赖链接并构建包后，完整 scoped ESLint 通过。

以下命令均在任务 worktree 根目录真实执行：

- `npx eslint --max-warnings 0 packages/task-engine/src src/core/types.ts src/core/task/machine.ts src/core/mission/machine.ts src/core/mission/queue.ts src/app/services/task-delivery.ts src/app/services/task-result.ts src/architecture/law-waivers.ts`：exit 0，无输出。
- `npm run build:task-engine`：exit 0。
- `npm --prefix packages/task-engine test`：exit 0；`5 passed` suites，`44 passed` tests。
- `npm run typecheck`：exit 0。
- `npm run typecheck:app`：exit 0。
- `npm run typecheck:tests`：exit 0。
- `npm run check:lockfile`：exit 0。
- `node --test scripts/__tests__/check-lockfile.test.mjs`：exit 0；`3 passed`，`0 failed`。
- `git diff --check`：exit 0。

R3 未运行全量 Jest，也未处理父会话单独对照的“全量 Jest 用例全过但进程 exit 1”问题；未触碰 gateway、Electron、HUD、world。全量 Jest 基线对照、最终改动范围审查及 PR/merge 仍由父会话负责。
