# 项目解析 cwd 回退修复（mission_1797381399101_16，砚青/CC）

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797381429050_17/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797381429050_17
```

- 执行者：砚青（Stratix worker）；通道：Claude Code（claude-code）；自报模型：**MiniMax-M3.1-Flash**（本会话 harness 自报，未从上游响应体独立回读校验）。
- 基线：`67950efa`（= 开工时 `origin/master` 最新，工作树干净）。
- 对应 SPEC：`mission_1797381399101_16`；任务工作区：`task_1797381429050_17`。
- 未 push / 未开 PR / 未 merge；**未写主检出**（只读核对过 `/home/hotjp/Work/stratix` 的 HEAD 与 `.stratix`，未在其内落任何文件）。

## 一、结论

**产品缺陷（残留回落），已修。** 任务**项目身份**的解析链在「解析不到显式目标」时会**回退进程 cwd**，
把「服务进程恰好启动在哪个检出」变成任务的项目身份 ⇒ 派单 prompt 里注入出
`<stratix-project>` 块（含「根目录 <进程 cwd 所在检出>」）。修复口径：**项目身份只认显式登记**，
查不到就没有项目身份（不猜）；**执行位置**（任务在哪个目录跑）的进程 cwd 回落**逐字保留**。

## 二、回退点（file:line，均指基线 `67950efa`）

| # | 位置 | 形态 |
|---|---|---|
| ① | `src/stratix-gateway/service/boot.ts:570` | `return (target ? resolveInstanceRoot(target) : undefined) ?? nodeProcessCwd();` —— **派单根的进程 cwd 回落**（执行位置口径，本单**保留**） |
| ② | `src/stratix-gateway/service/boot.ts:576` | 项目契约块的 root 直接取 `resolveDispatchRoot(characterId)` ⇒ ① 的 cwd 回落**扩大成项目身份回退** —— 这是 12-12 事故形态的直接成因 |
| ③ | `src/app/services/persistence/project-archive-node.ts:187,191` | `const fallbackRoot = options.fallbackRoot ?? process.cwd();` / `if (instanceId === DEFAULT_INSTANCE_ID) return fallbackRoot;` —— **实例根解析**在查不到实例时回落进程 cwd |
| ④ | `src/stratix-gateway/service/boot.ts:539` | `character.instanceId === undefined ? state.activeInstanceId : character.instanceId` —— 角色**没有显式归属**时归活跃副本（老档案口径） |
| ⑤ | `src/app/services/persistence/character-record.ts:92` | `...(record.instanceId ? { instanceId: record.instanceId } : {})` —— 库里 `instance_id = NULL`（显式待分配）与老档案在读侧**不可分** ⇒ 待分配角色从库里读回来会变成「老档案 undefined」⇒ 落进 ④ 的活跃副本回落 |

链条（修复前）：

```
角色档案无显式归属 / 归属查不到
  → ④ 归活跃副本
    → ③ 实例根解析查不到 ⇒ 回落进程 cwd
      → ② 项目契约块 loader 拿这个 cwd 当项目根
        → 读出 <cwd>/.stratix ⇒ prompt 注入「根目录 <进程 cwd 所在检出>」
```

**12-12 事故的实证**（`/tmp/base-jest-service.log`，主检出 cwd = `/home/hotjp/Work/stratix`，同一 commit 的旧行为）：

```
● 移动只改当前归属并留日志；后续任务 cwd、任务归属与项目块都来自目标项目
  expect(received).not.toContain(expected)
  Expected substring: not "<stratix-project>"
  Received string: ... <stratix-project> ... # 项目
    Stratix（wsp_sandbox）
    根目录 /home/hotjp/Work/stratix ...
```

即：**进程 cwd 所在检出被当成了任务的目标项目**（块里的项目名/项目 id 就是主检出 `.stratix/project.json` 的
`Stratix` / `wsp_sandbox`）。这条 12-12 的形态由 2026-12-13 的 `95e30410`（待分配任务不注入宿主检出项目契约块）
挡掉一半（待分配分支已不注入），**但 ③↔④↔⑤ 这条「无显式归属 ⇒ 活跃副本 ⇒ 实例根回落 cwd」的链仍敞开** ——
本单修的就是它。

**12-16 那次没复现**：本单开工后在本 worktree 与「主检出同形目录」各跑过多次全量 jest，该用例**未再红**
（首跑那次的环境性红条与本单改动面零交集，见 §六）。因此本单不把 12-16 的具体触发时序写成结论，
只把**仍敞着的那条回落**修掉，并把守卫钉在它上面（§四）。

## 三、修复

### 3.1 生产代码（1 处，`src/stratix-gateway/service/boot.ts`）

新增**项目身份解析口** `resolveProjectRoot`（`boot.ts:593-601`），并把项目契约块的 root 切到它
（`boot.ts:606-609`）：

```ts
const resolveProjectRoot = (characterId?: string): string | undefined => {
  const target = resolveDispatchInstanceId(characterId);
  if (!target) return undefined;                      // 没有显式目标 ⇒ 没有项目身份
  const registered = options.projectRegistry?.get(canonicalProjectId(target));
  if (registered && registered.status === 'active' && registered.checkoutPath) {
    return registered.checkoutPath;                   // ① 项目注册表（显式登记）
  }
  return instanceRegistry.get(target)?.path;          // ② 实例清单（显式登记）；查不到 ⇒ 不猜
};
```

口径要点：

- **与 `resolveDispatchRoot` 分家**：前者是**执行位置**（cwd 回落保留，任务照跑）；本口是**项目身份**（不回落）。
- **只认显式登记**：项目注册表的检出路径 / 实例清单登记的 path。查不到 ⇒ `undefined` ⇒ provider 不注入块。
- **默认沙盒仍能拿到本机项目的契约块**：默认沙盒在实例清单里**恒有一条登记**
  （`createInstanceRegistryWithDefaultSandbox`，§2.4 R1-04：沙盒 path = 进程 cwd 快照）
  ⇒ 走「显式登记」这条路，而不是「解析不到就回落 cwd」那条猜出来的路。
- `branch` 供给口不动（分支是运行态事实，不构成项目身份）。

### 3.2 守卫（1 例，加在受影响套件里）

`src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts:423` 新增
「解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目」：

- 夹具新增两个可调项（`HarnessOptions`）：`characterWithoutAttribution`（角色档案不带归属 = 老档案口径）
  与 `activeInstanceId`（指向实例清单里**查不到**的副本）；
- 夹具在进程 cwd（临时目录）放一份外来 `.stratix/project.json`（模拟「进程 cwd 所在检出是个 Stratix 项目」）；
- 断言两条：① `calls[0].options.cwd === process.cwd()`（**执行位置口径不变**，不收紧）；
  ② prompt **不含** `<stratix-project>`、不含外来项目名（**项目身份不猜**）。

**既有断言语义一字未改**（原 5 例的期望值、顺序、夹具全部原样；第 4 例的
`not.toContain('<stratix-project>')` 仍按原样断言）。

### 3.3 顺带修的两处「测试自身依赖运行目录」（范围外但同一缺陷类）

SPEC 验收要求「两个目录全量 jest 都 0 失败」；下面两套件在**中性目录**下因**自身把仓根/夹具路径
取成 `process.cwd()` 相对路径**而假红（与本单改动零交集，但属于同一缺陷类「测试结果依赖运行目录」）：

| 套件 | 原写法 | 改成 |
|---|---|---|
| `src/app/__tests__/project-context-loader.test.ts:376` | `const repoRoot = process.cwd();` | `path.join(__dirname, '..', '..', '..')`（仓根从**本文件位置**推） |
| `tests/runtime/demo-mode.test.ts:37` | `path.resolve('e2e-tests/demo-flow/fake-claude.mjs')` | `path.resolve(__dirname, '..', '..', 'e2e-tests/demo-flow/fake-claude.mjs')` |

两处都是**同口径等值改写**（在 cwd == 仓根时解析出同一条绝对路径），与仓内既有写法一致
（如 `src/app/__tests__/cli-transport-manifest.test.ts:48`）。**不改任何断言的期望值**。

## 四、验证（真实数字）

### 4.1 守卫能抓住缺陷（先复现，后修）

修复前（只加守卫、生产代码未改）：

```text
$ npx jest src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts --maxWorkers=1
FAIL src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts
  ● 解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目
    expect(received).not.toContain(expected)
    Expected substring: not "<stratix-project>"
    Received string: ... # 项目
      宿主检出外来项目（spx_cwd_host）
      根目录 /tmp/stratix-atlas-move-ogo6pw
    > 454 |  expect(calls[0]?.prompt).not.toContain('<stratix-project>');
Tests: 1 failed, 5 passed, 6 total
```

（注入块里的「根目录 /tmp/stratix-atlas-move-ogo6pw」= **进程 cwd 所在检出**，正是事故形态；
同一例里的 `expect(calls[0]?.options.cwd).toBe(process.cwd())` **通过** ⇒ 执行位置口径没被动。）

在「主检出同形目录」（见 §四.3 的目录 B）用**基线 boot.ts**（未修）跑同一条：

```text
✕ 解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目
  Expected substring: not "<stratix-project>"
  根目录 /tmp/stratix-atlas-move-YhktHN
Tests: 1 failed, 5 passed, 6 total
```

⇒ 守卫不只在「cwd 里没有 `.stratix`」的环境下恒绿，它真的咬住了这条回落。

### 4.2 定向守卫（修复后）

```text
$ npx jest src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts --maxWorkers=1
PASS src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts
  ✓ task_183：外部接管后内置不能重复派单，任务/审计同源且切回后历史不变
  ✓ task_175：副驾拿到真实契约/信箱通道，投递只产生目标项目任务与消息回执
  ✓ 全局副驾从持久化名册路由非活跃项目，经真实执行环汇总且不改项目文件
  ✓ 移动只改当前归属并留日志；后续任务 cwd、任务归属与项目块都来自目标项目
  ✓ 解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目
  ✓ 执行中移动先拦截；确认后停止当前任务、保留旧任务归属，再移动并记强制停止日志
Tests: 6 passed, 6 total
```

### 4.3 三个目录的全量 jest（标准门禁命令）

门禁命令（`--testPathIgnorePatterns` 五条，含恒假红的 character-edit / sandbox-whitelist）：

```text
npx jest --silent --maxWorkers=4 --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" "mcp/__tests__/character-edit" "sandbox-whitelist"
```

| 目录 | 角色 | 套件 | 用例 | 失败 | 耗时 |
|---|---|---|---|---|---|
| A：本 worktree（`…/task_1797381429050_17/worktree`） | 被测检出 | 833 passed / 834（含 1 skipped） | 13034 passed（19 skipped） | **0** | 86.657 s |
| B：主检出同形目录（`…/worktree/.repro-cwd`，含主检出的 `.stratix/project.json` + `.stratix/roster/*`） | 「cwd 所在检出就是项目」 | 833 passed / 834（1 skipped） | 13034 passed（19 skipped） | **0** | 88.490 s |
| C：中性目录（`/tmp/neutral-cwd-1797381429050`，空目录，无 `.stratix`、非检出） | 「cwd 不是项目」 | 833 passed / 834（1 skipped） | 13034 passed（19 skipped） | **0** | 87.997 s |

目录 B / C 的跑法（不写仓库、不改仓库配置）：

- B = 本 worktree 的一份同形拷贝（源码同一份、`node_modules` 软链共用），只把**主检出的 `.stratix/`
  （`project.json` + `roster/*.json`）**放进仓根 ⇒ cwd 所在检出确实带项目契约；跑完即删。
- C = `/tmp` 下一个空目录，用一份**放在 /tmp 的临时 jest 配置**跑本 worktree 的代码
  （只把 ts-jest 的 `tsconfig` 改成绝对路径 —— 否则 ts-jest 按 **cwd** 找 `tsconfig.test.json` 会报
  `File not found: tsconfig.test.json`；该配置在 /tmp，**不在仓库内**）。

同一测试文件在三处的定向结果：目录 B 6/6 通过、目录 C 6/6 通过、目录 A 6/6 通过。

### 4.4 其余门禁

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 退出码 0（`tsc --noEmit` 无输出） |
| `npm run typecheck:tests` | 退出码 0（覆盖 `__tests__`，含本次改动的两个测试文件） |
| `npx eslint src --max-warnings 200` | 31 errors / 6 warnings **全部落在本单未改文件**（`src/world/objects/*`、`src/app/services/task-service.ts` 等既有 import/order 与 unused-vars）；本单改动的 `src/stratix-gateway/service/boot.ts` **0 problem**（定向 `npx eslint src/stratix-gateway/service/boot.ts --max-warnings 200` 退出码 0）。测试文件按仓内 `ignorePatterns` 排除在 eslint 命令外（见仓内既有惯例） |
| `git diff --check` | 无输出，退出码 0 |

## 五、改动清单

```text
$ git show --stat --format= 2fcb0db3
 reports/weak-model/cwd-fallback-20261216.md        | 228 +++++++++++++++++++++
 src/app/__tests__/project-context-loader.test.ts   |   5 +-
 .../service/__tests__/atlas-agent-move.test.ts     |  58 +++++-
 src/stratix-gateway/service/boot.ts                |  39 +++-
 tests/runtime/demo-mode.test.ts                    |   4 +-
 5 files changed, 328 insertions(+), 6 deletions(-)
```

- `boot.ts`：项目身份解析口 `resolveProjectRoot` + 把项目契约块的 root 切到它。
- `atlas-agent-move.test.ts`：新守卫 1 例 + 夹具可调项 2 个（`HarnessOptions`）。
- `project-context-loader.test.ts` / `demo-mode.test.ts`：仓根 / 夹具路径不再取 `process.cwd()`。

未改：任务状态机、MCP 工具面、`resolveDispatchRoot`（执行根）、`resolveDispatchInstanceId`（归属口径）、
`character-record.ts` / `instance-scope.ts` 的读写口径、schema 与任何既有断言的期望值。

## 六、范围外发现（如实记录，未处置）

1. **12-16 那次红条在本单三处复跑均不复现**（A/B/C 全量皆 0 失败）；本单未把它的具体触发时序写成结论。
   仍敞着的「无显式归属 ⇒ 活跃副本 ⇒ 实例根回落 cwd」这条链已由 §三 修掉并被守卫钉住。
2. **⑤（`character-record.ts:92`）的读写不对称仍在**：库里 `instance_id = NULL` 的行读出来**不带**
   `instanceId` 键 ⇒ 「显式待分配（null）」与「老档案 undefined」在读侧不可分。本单按 SPEC 的
   「最小变更」边界**未改**这一层（改了会牵动 `characters` 表读侧全链与多处既有口径）；当前项目身份链
   对两种情况的处理已经一致（都没有显式登记 ⇒ 不注入）。
3. **`npx eslint src` 有 31 个既有 error**（本单未改文件），按写范围纪律未动。
4. **主检出未写**：本单只在 `/home/hotjp/Work/stratix` 做过只读核对（HEAD、`.stratix/` 内容），
   并在其目录下**跑过两次 jest**（一次单文件、一次全量，cwd = 主检出、代码取自本 worktree，
   目的是复现「结果依赖运行目录」）。这两次运行**未在主检出内写入任何文件**
   （`find /home/hotjp/Work/stratix -newermt '-90 minutes' -not -path '*/node_modules/*' -not -path '*/.git/*'` 无输出）。

## 七、steer

**本单全程未收到 steer 指令**（开工到交付无 steer/追问）。
