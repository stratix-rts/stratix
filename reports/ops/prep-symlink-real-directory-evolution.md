# prep 软链到实目录的形态演变收口方案

- 任务：`task_1797739718357_6`
- 关联：`mission_1797737728228_27`
- 方案：A+B，同时补演变豁免与形态分支告知。

## 1. 问题与选择

prep 在锁文件一致时建立 `node_modules` 软链并登记 `symlink`，但任务中途执行本地 npm 操作后，同一路径会由软链变成 `real_directory`。旧复核逻辑只自动豁免 `overlay`，因此这条合法演变最终仍以 `node_modules_real_directory` 拒收。

只做 A 能救已经开始的任务，却不能阻止新任务继续误操作共享依赖；只做 B 能减少后续误操作，却无法收口已经发生的形态演变。因此两者都做：

- A：复核前重新取证。仅当登记处已有 prep 写入的 `symlink`，且当前同一路径为 `real_directory` 时，转记 `exempt_real`。日志记录“prep 软链→real_directory”，登记处和交付审计均留下 `exempt_real`。
- B：锁文件一致的软链分支新增告知，明确禁止在 worktree 内运行 `npm ci` / `npm install`，需要本地实装时复制到隔离副本验证。锁文件不一致的缺席分支继续推荐 `npm ci`，原文案与 `exempt_real` 行为不变。

## 2. 实现位置

- `src/app/services/task-workspace-lifecycle-node.ts:63`：新增 `WORKTREE_NODE_MODULES_SYMLINK_NOTICE`。
- `src/app/services/task-workspace-lifecycle-node.ts:400`：`resolveNodeModulesDependency` 增加 `symlink → real_directory` 的窄条件豁免；其他实目录来源不进入该分支。
- `src/app/services/task-workspace-lifecycle-node.ts:431`：新建或复用 prep 软链时，同时登记 `symlink` 与软链告知。
- `src/app/services/task-service.ts:500`：沿用既有 `nodeModulesDependencyNotice` 装配，不新增第二套 prompt 通道；仅同步文件头行为说明。
- `docs/TASK-WORKSPACE-LIFECYCLE.md:21`：记录两种告知及演变规则。

`task-delivery-node.ts` 未改：裁决顺序、失败码与审计形状均沿用既有实现。

## 3. 行为矩阵

| 场景 | 结果 |
| --- | --- |
| 锁文件一致，prep 建立软链 | 登记 `symlink`，prompt 告知禁止 worktree 内实装、验证走隔离副本 |
| 上述软链中途被 npm 操作替换为实目录 | 复核转记 `exempt_real`；其他门禁通过时 G2 passed，审计记录路径与豁免 |
| 锁文件不一致，prep 保持 absent | 既有 `exempt_real` 与 `npm ci` 告知不变 |
| 实目录但没有 prep 软链或其他豁免登记 | 既有 `node_modules_real_directory` 拒收不变 |
| 本地 overlay | 既有自动豁免不变 |
| 实目录与写范围越界同时存在 | `write_scope_violation` 仍优先，真越界照旧拒收 |

## 4. 回归与验证

新增或调整的断言覆盖：

- 一致锁文件 + prep 软链 + 测试内删链建实目录 ⇒ G2 绿，登记处与持久审计留 `exempt_real`，日志留演变事实。
- 不一致锁文件 ⇒ 既有缺席告知、登记与实目录放行不变。
- 软链与缺席两种 prompt 各归各位，互不串文案。
- 无豁免实目录拒收、写范围优先级与正常软链行为由既有交付审计用例继续钉死。

Node 钉版 `v23.11.1`，所有重命令以 HEARTBEAT 包裹：

- `npm run build:task-engine && npm run build:contracts`：退出 0。
- `npx jest src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-workspace-engine-link.test.ts src/app/__tests__/task-delivery-node.test.ts --runInBand`：3 suites / 65 tests 全部通过。
- `npx tsc -p tsconfig.build-backend.json --noEmit`：退出 0，零类型错误。
