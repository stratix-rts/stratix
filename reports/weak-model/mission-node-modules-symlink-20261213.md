# mission_1797125817165_9 · 工作区 node_modules 软链闸与 G2 豁免

## 0. 开工工作区与分支

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142659710_6/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797142659710_6
```

角色：衡镜（kimi-code / k3.1-pro）。未 push、未开 PR、未 merge，未写主检出或其他 worktree。

## 1. 软链闸判定落点

- `src/app/services/task-workspace-lifecycle-node.ts:192-214`：`packageLockfilesMatch` 分别读取 sourceRoot 与刚由 `baseCommit` 检出的工作区里的 `package-lock.json`，用 `Buffer.equals` 做字节比较，不做语义化 diff。
- `src/app/services/task-workspace-lifecycle-node.ts:199-212`：任一侧 `ENOENT` 都返回一致，保持旧软链行为；其他读取错误按不一致处理，写日志并返回，不抛异常打断工作区创建。缺失时无法证明锁文件相同，本单按 SPEC 明确选择兼容旧行为，而不是为缺失发明拒绝语义。
- `src/app/services/task-workspace-lifecycle-node.ts:217-237`：闸放在 `prepareWorktreeIgnoredFiles` 内。不一致时跳过根级 `node_modules` 软链并报告 `exempt_real`；一致或缺失时沿用原来的“sourceRoot 有且目标无即链”。目标已存在时不替换；只有目标确为 symlink 才报告 `symlink`，不会给既有实目录伪造豁免。
- 主工作区准备调用点为 `src/app/services/task-workspace-lifecycle-node.ts:832-838`，集成管线调用点为 `src/app/services/integration-pipeline-node.ts:294`。两处共享函数内同一闸，无集成管线差异行为。
- 源码核查还发现基线预检调用点 `src/stratix-gateway/mcp/tools/task.ts:977`。它同样自动获得共享函数内的软链闸；该文件属于禁止写范围，未改。预检与集成管线没有任务工作区登记项，因此只取跳过软链行为，不伪造登记。

## 2. 豁免登记字段与接线

- `src/app/services/task-workspace-lifecycle-node.ts:52-63`：新增 `TaskWorkspaceNodeModulesDependency = 'symlink' | 'exempt_real'`，登记项新增可选 `nodeModulesDependency`。旧登记没有该字段，保持兼容。
- `src/app/services/task-workspace-lifecycle-node.ts:217-222`：准备函数保留 `Promise<void>` 与前三参数旧签名，新增可选回调报告依赖口径，旧调用方返回值与调用形状不变。
- `src/app/services/task-workspace-lifecycle-node.ts:832-855`：主 prepare 收集回调值并写入 registry entry；lockfile 不一致时值为 `exempt_real`，正常软链时为 `symlink`。
- `src/app/services/task-workspace-lifecycle-node.ts:914-934`：G2 `reviewDelivery` 从当前登记项透传 `nodeModulesDependency`；`src/app/services/task-workspace-lifecycle-node.ts:946-963` 的验尸门禁走同一接线。
- `src/app/services/task-delivery-node.ts:54-62`：读口落在每次 review 的 input，而不是 reviewer 全局 options，保证并行任务各自使用自己的登记值。
- `src/app/services/task-delivery-node.ts:228-237`、`src/app/services/task-delivery-node.ts:291-297`：实目录且登记值为 `exempt_real` 时放行；审计增加 `nodeModules: { status: 'real_directory', path, exemption: 'exempt_real' }`，无豁免时 `exemption: null`。回执复用同一 `TaskDeliveryAudit`，可直接看到绝对路径与豁免依据。

## 3. G2 失败码与优先级

词表 diff：

```diff
 export type TaskDeliveryFailureCode =
   | 'verification_failed'
   | 'write_scope_violation'
+  | 'node_modules_real_directory'
   | 'delivery_evidence_incomplete';
```

- 权威落点：`packages/task-engine/src/delivery-gates.ts:3-7`。
- 审计形状与中文失败文本：`packages/task-engine/src/delivery-gates.ts:28-46`、`packages/task-engine/src/delivery-gates.ts:148-162`。
- 采集与判定：`src/app/services/task-delivery-node.ts:135-151`、`src/app/services/task-delivery-node.ts:205-237`。`lstat` 存在且非 symlink 才属于本单实目录口径；symlink 与 `ENOENT` 不触发新失败码。
- 判定链顺序为 `write_scope_violation` → `node_modules_real_directory` → `verification_failed` → `delivery_evidence_incomplete`。新码放在写范围之后，保证既有越界仍是最高优先；放在验证之前，避免验证失败掩盖本单新增的依赖目录拒收原因。没有删除或放宽任何既有分支。

### 穷尽消费点自查

- `packages/task-engine/src/delivery-gates.ts:148-162`：`taskDeliveryFailureText` 已显式新增分支，不会落入“交付证据不完整”的默认文本。
- `packages/task-engine/src/result.ts:83-90`：`TaskResultG2.failureCode` 直接引用 `TaskDeliveryFailureCode`，新码可原样进入 G2 回执，无需额外 switch。
- `packages/task-engine/src/result.ts:174-200`：`taskFailureCode` 是从任务人话 output 推导**顶层任务分类码**的字符串前缀表，不消费 `TaskDeliveryFailureCode`，也不是联合类型的穷尽 switch。该文件被本单明确禁止修改，故未添加“依赖实目录未登记豁免”前缀；若任务因此被拒，G2 回执仍是 `node_modules_real_directory`，顶层 output 分类按既有未识别前缀回退为 `task_failed`，未伪装成其他既有 G2 失败码。
- `packages/task-engine/src/mission-machine.ts:99-121`：消费顶层 `taskFailureCode` 的结果，不直接消费 G2 联合类型；本单未改其处置语义。
- 全仓检索 `TaskDeliveryFailureCode` / `taskDeliveryFailureText` / 三个既有 G2 字面值后，其余命中为字段透传、测试夹具或文档，没有遗漏的穷尽 switch / Record 映射。

## 4. GC 口径

- `src/app/services/task-workspace-lifecycle-node.ts:289-292`：`readTaskWorkspaceRegistry` 直接返回完整 entry，GC 与其他排障读口可读取 `nodeModulesDependency`，无需新持久化表。
- `src/app/services/task-workspace-lifecycle-node.ts:405-412`：现有 `workspaceDirectorySize` 对实目录递归计量、对 symlink 只计链接自身；豁免实目录因此可被现有容量 GC 识别和计量。
- `src/app/services/task-workspace-lifecycle-node.ts:432-449`：GC 从同一 `readRegistry` 取得 entry。按合同不改 GC 回收决策，本轮无 GC 行为改动。

## 5. 用例证据

- `src/app/__tests__/task-workspace-engine-link.test.ts:43-99`：旧路径钉——两侧 lockfile 均缺失、sourceRoot 无 node_modules、重复准备目标软链已存在、`.worktreeinclude` 与 engine link 行为不变。
- `src/app/__tests__/task-workspace-engine-link.test.ts:102-172`：新增磁盘断言——字节一致后 `lstat(node_modules).isSymbolicLink() === true`；字节不同后 node_modules 不存在且回调为 `exempt_real`；sourceRoot 缺 lockfile 仍软链；既有实目录对象不被替换且不伪造登记；读取失败留日志、不抛出并走豁免。
- `src/app/__tests__/task-workspace-lifecycle.test.ts:191-232`：真实 git worktree 中，sourceRoot lockfile 相对 baseCommit 改变后，prepare 不建 node_modules，registry 为 `exempt_real`；本地创建实目录后 G2 passed，持久审计与 registry deliveryAudit 均带路径和 `exempt_real`。
- `src/app/__tests__/task-delivery-node.test.ts:274-334`：实目录无豁免拒收并点名路径；与越界同时存在时 `write_scope_violation` 优先；node_modules 不存在仍 passed。既有套件中的 symlink 用例继续 passed。
- `packages/task-engine/tests/delivery-gates.test.ts:109-138`：新失败码中文文本包含审计实目录路径。

相关套件最终复跑：

```text
PASS src/app/__tests__/task-delivery-node.test.ts
Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
Snapshots:   0 total
```

同一轮相关套件中的其余原始通过行：

```text
PASS src/app/__tests__/task-workspace-lifecycle.test.ts
PASS src/app/__tests__/task-workspace-engine-link.test.ts
PASS packages/task-engine/tests/delivery-gates.test.ts
```

## 6. 合同验证原始输出

### `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142659710_6/worktree/packages/task-engine/dist/build-manifest.json fingerprint=31f08eaee391f8f6db7a3ebeb8092ac76e31bb73f79589d02fb2b774a8b13fbb files=9
```

退出码 0。

### `npx jest --silent`

```text
Test Suites: 1 skipped, 708 passed, 708 of 709 total
Tests:       19 skipped, 11628 passed, 11647 total
Snapshots:   1 passed, 1 total
Time:        201.187 s
```

退出码 0。完整输出同时包含本单四套相关套件及以下新用例通过行：

```text
PASS src/app/__tests__/task-delivery-node.test.ts (7.565 s)
PASS src/app/__tests__/task-workspace-engine-link.test.ts
PASS packages/task-engine/tests/delivery-gates.test.ts
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (15.614 s)
  ✓ lockfile 不一致时登记本地实装豁免，G2 放行实目录并留下豁免依据 (620 ms)
  ✓ 两侧 lockfile 字节一致时建立软链并报告 symlink (4 ms)
  ✓ lockfile 字节不一致时不建 node_modules，报告 exempt_real (1 ms)
  ✓ sourceRoot 缺 lockfile 时维持旧软链行为 (1 ms)
  ✓ 目标 node_modules 已存在时保持原对象且不伪造软链登记 (1 ms)
  ✓ lockfile 读取失败按不一致处理、留日志且不中断准备 (1 ms)
  ✓ 实目录且无豁免 ⇒ failed / node_modules_real_directory，审计点名路径 (244 ms)
  ✓ 实目录与写范围越界同时存在时，既有 write_scope_violation 优先 (259 ms)
  ✓ node_modules 不存在时维持 passed (253 ms)
  ✓ formats the new failure with the audited real directory path (1 ms)
```

### `git diff --check`

```text
（无输出）
```

退出码 0。

## 7. 写范围自查

实际源码/测试改动仅：

- `packages/task-engine/src/delivery-gates.ts`
- `packages/task-engine/tests/delivery-gates.test.ts`
- `src/app/services/task-workspace-lifecycle-node.ts`
- `src/app/services/task-delivery-node.ts`
- `src/app/__tests__/task-workspace-engine-link.test.ts`
- `src/app/__tests__/task-workspace-lifecycle.test.ts`
- `src/app/__tests__/task-delivery-node.test.ts`
- `reports/weak-model/mission-node-modules-symlink-20261213.md`

未改 `packages/task-engine/src/result.ts` 或其他禁止文件；未改 `task-service.ts`、persistence、gateway、HUD、world、scripts、docs。`npm run typecheck` 生成的 task-engine dist 为忽略构建产物，未进入 git diff。

## 8. R2 收口记录

任务：`task_1797144186903_21` / `mission_1797144174220_23`。开工实际目录与分支：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144186903_21/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797144186903_21
```

冤案经过一句话：R1 的 8 文件交付与三道验证本就完整全绿，G1 误判仅因派单合同把 `**` 通配符交给 `packages/task-engine/src/delivery-gates.ts:124-126` 的纯前缀匹配器，且运行中补授权无法改写首收尾租约的旧合同；本轮只做收口确认，不重做实现。

### 交付物完整性

开工时 `HEAD = 136a7ee0a78ad7e801082c6a32087e5b71b04779`，工作区干净；`git diff --name-status 136a7ee0...HEAD` 与 `git diff --stat 136a7ee0...HEAD` 均无输出。`origin/master...136a7ee0` 恰为 R1 清单中的 8 个文件，合计 445 行新增、3 行删除。

- 软链闸在场：`src/app/services/task-workspace-lifecycle-node.ts:192-237` 比较 lockfile，不一致时跳过软链并报告 `exempt_real`。
- G2 实目录失败码在场：`packages/task-engine/src/delivery-gates.ts:3-7` 定义 `node_modules_real_directory`，`src/app/services/task-delivery-node.ts:228-237` 对无豁免实目录判失败。
- 豁免登记在场：`src/app/services/task-workspace-lifecycle-node.ts:52-63`、`:832-855` 登记并持久化依赖口径，`:914-963` 透传到 G2 与验尸门禁；`src/app/services/task-delivery-node.ts:291-297` 在交付审计中留下 `exempt_real` 依据。
- 对应测试与本报告均在场；未发现残缺或真实缺陷，源码/测试零改动。

### `npm run typecheck` 原始输出

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144186903_21/worktree/packages/task-engine/dist/build-manifest.json fingerprint=31f08eaee391f8f6db7a3ebeb8092ac76e31bb73f79589d02fb2b774a8b13fbb files=9
```

退出码 0。

### `npx jest --silent` 原始汇总输出

```text
Test Suites: 1 skipped, 708 passed, 708 of 709 total
Tests:       19 skipped, 11628 passed, 11647 total
Snapshots:   1 passed, 1 total
Time:        170.83 s
```

退出码 0。本单相关原始通过行：

```text
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (7.972 s)
  ✓ lockfile 不一致时登记本地实装豁免，G2 放行实目录并留下豁免依据 (250 ms)
PASS src/app/__tests__/task-delivery-node.test.ts (5.626 s)
    ✓ 实目录且无豁免 ⇒ failed / node_modules_real_directory，审计点名路径 (189 ms)
    ✓ 实目录与写范围越界同时存在时，既有 write_scope_violation 优先 (164 ms)
    ✓ node_modules 不存在时维持 passed (179 ms)
PASS src/app/__tests__/task-workspace-engine-link.test.ts
    ✓ 两侧 lockfile 字节一致时建立软链并报告 symlink
    ✓ lockfile 字节不一致时不建 node_modules，报告 exempt_real (1 ms)
    ✓ sourceRoot 缺 lockfile 时维持旧软链行为 (1 ms)
    ✓ 目标 node_modules 已存在时保持原对象且不伪造软链登记
    ✓ lockfile 读取失败按不一致处理、留日志且不中断准备 (1 ms)
PASS packages/task-engine/tests/delivery-gates.test.ts
    ✓ formats the new failure with the audited real directory path
```

### `git diff --check` 原始输出

```text
（无输出）
```

退出码 0。

### 相对 R1 头的最终 diff 状态

本段是 R2 唯一改动；`git diff --name-only 136a7ee0` 仅列出 `reports/weak-model/mission-node-modules-symlink-20261213.md`，源码与测试相对 R1 头零改动。未 push、未开 PR、未 merge，未写主检出或其他 worktree。
