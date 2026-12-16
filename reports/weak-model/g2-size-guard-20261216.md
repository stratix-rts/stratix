# G2 交付体积守卫与显式豁免 · 交付报告

任务：task_1797390045006_1 · 试锋（DSH 通道）
模型/通道自报：glm-5.3-flash / DSH
日期：2026-12-16

---

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797390045006_1/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797390045006_1

$ git log --oneline -1
1a52e42a fix(delivery): 修复 M0 快照交付静默回退 m111/m4new 增量的回归…
```

快照交付纪律：未 commit / 未 push / 未开 PR；改动只落合同内文件，收尾由 Stratix 自动生成 WIP 快照。

---

## 1. 事故背景（GH001 转述）

2026-12-16 09:15，某轮交付把运行时目录整体倾倒进交付树，其中单个文件 **180.34MB**。
GitHub pre-receive 钩子以 **GH001**（"File exceeds 100 MB hard limit"）拒推；通道被迫
squash 重建历史后二次 push 才恢复。事故形态：本地门禁全绿（既有 G2 只查写范围与
依赖目录），体积问题直到推远端才暴露。

⇒ 结论：体积守卫必须落在**交付复核（G2 门禁）**这一层，在 git 快照/推远端之前拒收，
而不是留给远端 pre-receive 兜底。

---

## 2. 阈值裁决

| 阈值 | 值 | 依据 |
|---|---|---|
| 单文件硬墙 | 100MB | GitHub GH001 硬限（pre-receive 拒推的那条线，事故实测） |
| 单文件守卫 | **50MB**（`DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES`） | 硬墙的半墙：留出告警余量，在本地就拒，不等推远端才炸 |
| 交付总量 | **200MB**（`DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES`） | 防多文件合计倾倒（每个文件都小、总量超硬墙数倍仍推不动） |

两常量落在 `packages/task-engine/src/delivery-gates.ts`（带 why 注释引 GH001）；
reviewer 入参 `fileSizeLimitBytes` / `totalSizeLimitBytes` 可注入覆盖（测试用 10 bytes
小阈值，不必造真 50MB 文件）；不注入即取常量缺省。

---

## 3. 豁免键裁决

**落在交付合同上**：`TaskDeliveryContract.allowLargeFiles?: boolean`
（`packages/task-engine/src/types.ts`，中文 why 注释仿 `nodeModulesDependency`）。

- 同 `allowEmptyDelivery` 模式：合同是「谁派、派什么、允许什么」的唯一载体，派单方
  一句话登记豁免；`normalizeTaskDeliveryContract` 条件透传（不传不出键，既有全形状
  `toEqual` 断言不破）。
- **豁免不静默**：`allowLargeFiles: true` 放行的同时，审计必须留
  `sizeGuard.exempted: true` + 完整超限清单（逐文件 + 字节数 + 阈值）。
- **MCP 透传留后续单子**：派单工具 `src/stratix-gateway/service/task.ts` 不在本单合同
  写范围（`src/stratix-gateway/**` 清单外），合同键→派单入参的透传另立单子。

---

## 4. 调用点核对（reviewer 单点）

全库 `createNodeTaskDeliveryReviewer` 生产调用恰两处，同一工厂：

1. `src/app/services/task-workspace-lifecycle-node.ts:1065` — G2 交付复核 / 验尸门禁共用；
2. `src/stratix-gateway/service/task-path-authorization.ts:112` — 派单路径预检。

守卫逻辑加在工厂内部（node 层枚举 changes 后逐文件 stat ⇒ 包内纯函数
`auditDeliverySize` 判定），⇒ **验尸（post-mortem）走同一 reviewer，自动同待遇**，
无需第二份实现。

---

## 5. 改动清单（恰 7 文件，全部合同内）

| 文件 | 改动 |
|---|---|
| `packages/task-engine/src/delivery-gates.ts` | `size_limit_exceeded` 码、50MB/200MB 缺省常量、`DELIVERY_SIZE_FAILURE_PREFIX`、`TaskDeliverySizeViolation/SizeAudit/SizeGuardAudit` 类型、纯函数 `auditDeliverySize`（violation 按 bytes 降序+path 升序；总量超限 failed 且 violations 空）、`taskDeliveryFailureText` size 分支（`交付体积超限：<path> (N bytes > T bytes 阈值)…；审计：<path>`） |
| `packages/task-engine/src/types.ts` | 合同键 `allowLargeFiles?: boolean`（只加） |
| `packages/task-engine/src/result.ts` | 前缀表加 `[DELIVERY_SIZE_FAILURE_PREFIX, 'size_limit_exceeded']`（新前缀与既有互不为前缀，最左匹配安全） |
| `packages/task-engine/tests/delivery-gates.test.ts` | 追加 5 例：判类/排序/totalBytes、仅总量超限、全小 passed、合同往返（带键/缺键）、前缀映射+回执人话 |
| `src/app/services/task-delivery-node.ts` | Options 加 `fileSizeLimitBytes?/totalSizeLimitBytes?`；枚举后逐文件 stat（stat 失败跳过：交付树里已不存在的文件推不到远端，宁可少判不误伤）；`allowLargeFiles === true` 豁免 ⇒ `status:'exempted'`；failed 且未豁免 ⇒ 终态 failed + `size_limit_exceeded`；审计条件键 `...(sizeGuard ? { sizeGuard } : {})` |
| `src/app/services/task-delivery.ts` | 门面 re-export 补 4 值 + 4 类型（只加行，boundary 同一性钉死不破） |
| `src/app/__tests__/task-delivery-size-guard.test.ts` | 新套件 4 例：超限拒收（sizeGuard/violations/回执逐字）、豁免留痕（exempted + 完整清单）、全小无 sizeGuard 键、缺省常量=50MB/200MB |

**审计形状不变纪律**：`sizeGuard` 键只在「确有超限判定」时写出（failed / exempted）；
全小 passed 不写键 —— `task-delivery-scope-failure.test.ts` 钉死的通过审计 13 键形状零变更
（该套件在回归清单内实测过）。

**写范围自检**：`git status --porcelain` 恰上表 7 文件；`src/stratix-gateway/**`、
`src/core/types.ts`（`export *` 自动带过新键）、`task-result*.ts`（投影不加 sizeGuard）
均未触碰；**越界 0 次**。`packages/task-engine/dist` 被 `.gitignore:9` 覆盖，不进交付。

---

## 6. 验证记录（严格串行，CPU 纪律）

```
npm run typecheck         → 0 错（含 task-engine 双 tsconfig build）
npm run typecheck:tests   → 0 错
npx jest <6 定向套件> --maxWorkers=1 → 6 suites / 142 tests 全过
  （retained-workspace-reclaim / dispatch-pump-service / task-delivery-node /
    task-delivery-scope-failure / delivery-gates / result）
npx eslint --cache <5 改动 src 文件>  → 0 error（exit 0）
npx jest src/architecture/__tests__/task-engine-boundary.test.ts → 3 过
```

未跑全量 jest（合同要求）。注：`packages/task-engine` 的 src/tests 在 eslint
`ignorePatterns`（`tests`、包内独立 tsconfig 工程）之外，包内改动由
`typecheck`/`typecheck:tests` 双工程覆盖，故 eslint 只覆盖 `src/app/services` 两文件 +
包 src 三文件（实测 exit 0）。

---

## 7. 工时与遗留

- 工时：约 45 分钟（勘察复用 G1 结论 + 实现 + 两轮验证链）。
- 遗留（另立单子，不属本单合同）：① 派单工具 task.ts 的 `allowLargeFiles` MCP 透传；
  ② 验尸报告侧如需把 sizeGuard 违例单列成节，属投影层增强，语义已就绪。
