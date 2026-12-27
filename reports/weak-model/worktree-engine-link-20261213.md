# worktree 引擎解析软链：prepare 标准步骤化

## 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797114713601_67/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797114713601_67
```

## 软链设计

`prepareWorktreeIgnoredFiles` 在根级 `node_modules` 整链处理之后、`.worktreeinclude` 复制之前，为当前 worktree 创建：

```text
<worktree>/src/node_modules/@stratix-rts/task-engine
  -> ../../../packages/task-engine
```

- **为什么是 `src/node_modules` 层级**：Node 与 TypeScript 从导入文件所在目录逐级向上查找 `node_modules`。`src/` 下的导入会先命中 `<worktree>/src/node_modules/@stratix-rts/task-engine`，因此局部链接优先于指向 sourceRoot 依赖目录的根级整链，不再落到旧检出的引擎声明或 JavaScript。
- **为什么是相对路径**：链接文本不包含 sourceRoot 或 worktree 的绝对路径，worktree 整体搬移后仍指向其内部的 `packages/task-engine`。软链目标以其父目录 `<worktree>/src/node_modules/@stratix/` 为基准，三级 `..` 才到 `<worktree>/`。
- **路径文字校正**：SPEC 示例中的 `../../packages/task-engine` 若直接作为此位置的软链文本，会解析到 `<worktree>/src/packages/task-engine`，与“realpath 指向本 worktree 的 packages/task-engine”的验收要求冲突。因此实现采用 `../../../packages/task-engine`；测试同时锁定链接文本和 realpath，没有额外制造 `src/packages` 中转链。
- **跳过与幂等**：`<worktree>/packages/task-engine` 不存在时不建链、不抛错；目标已存在（包括既有软链）时不覆盖。根级 `node_modules` 整链逻辑、sourceRoot 无 `node_modules` 的行为以及 `.worktreeinclude` 复制流程均未改动。
- **构建职责不变**：此步骤只改变模块解析位置；`npm run typecheck` 仍先执行 `build:task-engine` 构建当前 worktree 的引擎 dist。

## diff 映射

- `src/app/services/task-workspace-lifecycle-node.ts:141-142`：定义本 worktree 的引擎包目录与局部覆盖链路径。
- `src/app/services/task-workspace-lifecycle-node.ts:143-146`：缺包跳过、已存在跳过，递归创建 `@stratix/` 父目录并创建相对软链。
- `src/app/__tests__/task-workspace-engine-link.test.ts:44-60`：断言相对链接文本、realpath、本 worktree 包内容以及既有根级依赖整链。
- `src/app/__tests__/task-workspace-engine-link.test.ts:62-69`：无 `packages/task-engine` 时不建链、不报错。
- `src/app/__tests__/task-workspace-engine-link.test.ts:71-86`：连续 prepare 两次保留同一 inode、同一链接文本且无重复目录项，同时验证 `.worktreeinclude` 文件复制。
- `src/app/__tests__/task-workspace-engine-link.test.ts:88-100`：sourceRoot 无 `node_modules` 时仍无根级整链，嵌套 `.worktreeinclude` 文件照常复制。
- `.gitignore:5` 的既有 `node_modules/` 已由 `git check-ignore -v src/node_modules/@stratix-rts/task-engine` 实测覆盖，无需增加重复规则，`.gitignore` 无 diff。
- `src/app/services/task-workspace-lifecycle.ts` 的 `TaskWorkspaceLifecycle.prepare` 端口契约无需变化。

## 用例与验收数字

新增测试不 mock `fs`，全部使用 `fs.mkdtemp` 创建真实临时目录与真实软链：

```text
npx jest src/app/__tests__/task-workspace-engine-link.test.ts --silent
Test Suites: 1 passed, 1 total
Tests:       4 passed, 4 total
Snapshots:   0 total
```

SPEC 验收命令结果：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过；先完成 task-engine CJS/ESM dist 构建，再完成根 `tsc --noEmit` |
| `npx jest src/app/__tests__/task-workspace-gc.test.ts src/app/__tests__/task-workspace-failure-hold.test.ts --silent` | 2 套通过；14 例通过；0 快照 |
| `npx jest src/app/__tests__ --silent --testPathPatterns "workspace"` | **原命令未执行测试**：仓库的 Jest 29.7.0 报 `Unrecognized option "testPathPatterns"`，提示单数 `testPathPattern` |
| `npx jest src/app/__tests__ --silent --testPathPattern "workspace"` | 使用 Jest 29 支持的单数参数完成等效实跑：696 套通过、1 套跳过；11502 例通过、19 例跳过；1 个快照通过 |
| `git diff --check` | 通过，无输出 |

既有 `src/app/__tests__/task-workspace-lifecycle.test.ts` 未改动，并包含在上述 app 测试实跑中；其 `.worktreeinclude` 与完整生命周期用例保持全绿。

## 父会话后续命令

以下命令由父会话在**集成 worktree 根目录**执行，本任务未对集成 worktree 做任何写入：

```bash
cd /绝对路径/集成-worktree
test "$(pwd)" = "$(git rev-parse --show-toplevel)"
test -d packages/task-engine
mkdir -p src/node_modules/@stratix
link=src/node_modules/@stratix-rts/task-engine
if [ -e "$link" ] || [ -L "$link" ]; then
  test -L "$link"
  test "$(readlink "$link")" = "../../../packages/task-engine"
else
  ln -s ../../../packages/task-engine "$link"
fi
test "$(realpath "$link")" = "$(realpath packages/task-engine)"
git check-ignore -v "$link"
```

若集成 worktree 已有指向其他位置的链接，上述命令会如实失败，不会静默覆盖；父会话应先审查该既有链接。

换版并重启实际运行实例后，通过正常派单入口派一条“改引擎类型”的任务，任务指令使用以下验收约束：

```text
在 packages/task-engine 增加一个临时导出类型，并在 src/app 的一个现有 TypeScript 文件中增加 type-only import 和类型别名作为解析探针。
禁止创建、修改或删除任何 node_modules 软链。
先执行：
  test "$(readlink src/node_modules/@stratix-rts/task-engine)" = "../../../packages/task-engine"
  test "$(realpath src/node_modules/@stratix-rts/task-engine)" = "$(realpath packages/task-engine)"
再执行 npm run typecheck，报告实际输出；只有 prepare 自动建链且 typecheck 通过才算成功。
```

该真机派单验证不在本单执行范围内，本报告不冒充已完成。

## 写范围自查

实际代码改动仅有：

1. `src/app/services/task-workspace-lifecycle-node.ts`（允许）；
2. 新增 `src/app/__tests__/task-workspace-engine-link.test.ts`（允许的本单新增测试文件）；
3. 新增 `reports/weak-model/worktree-engine-link-20261213.md`（允许的报告）。

`.gitignore` 核查后无需修改。未修改 `task-service.ts`、main 入口、交付/持久化模块、`src/core/`、`packages/task-engine/` 源码、gateway/HUD/world/docs；未 push、未开 PR、未 merge，未写主检出、其他 worktree 或 `/tmp/master-ops`，未触碰运行实例或调用 MCP。
