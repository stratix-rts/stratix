```text
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797103935420_8/worktree
stratix/task_1797103935420_8
```

# 对等矩阵 K1 R2：两处过滤夹具 + 三处拒绝静默用例

- 任务：`task_1797103935420_8` / `mission_1797103927881_10`
- 日期：2026-12-13
- 实现范围：仅 `src/architecture/__tests__/command-parity.test.ts` 与本报告；铁律判据、`UI_ONLY` 登记表、产品源码均未改。

## 一、file:line 对应关系

| 目标 | 铁律实现 | 测试 / 夹具 |
|---|---|---|
| `__tests__/` 目录过滤 | `src/architecture/command-parity.ts:136-138` | `src/architecture/__tests__/command-parity.test.ts:130` 新增 `__tests__/b.ts`；`:135-136` 断言只收 `tools/a.ts` |
| `.test.` / `.spec.` 文件名过滤 | `src/architecture/command-parity.ts:66-69` | `src/architecture/__tests__/command-parity.test.ts:131` 新增 `tools/c.test.ts`；`:135-136` 断言只收 `tools/a.ts` |
| 联合成员不是对象字面量类型时抛错 | `src/architecture/command-parity.ts:81-86` | `src/architecture/__tests__/command-parity.test.ts:146-151` |
| 成员的 `type` 不是字符串字面量时抛错 | `src/architecture/command-parity.ts:50-64` | `src/architecture/__tests__/command-parity.test.ts:153-158` |
| `HudCommand` 存在但不是联合类型时抛错 | `src/architecture/command-parity.ts:95-100` | `src/architecture/__tests__/command-parity.test.ts:160-165` |

规范入口为 `docs/COMMAND-PARITY.md:17-20`（账本 / 取数器 / 测试职责）与 `:99`（不对等必须让测试变红）。既有 `__tests__/a.test.ts` 同时命中两条过滤，不能分别杀死两个过滤变异；新增的两个夹具各自只依赖其中一条过滤。

## 二、红 / 绿对照

临时变异均在当前工作区完成，跑完后立即恢复；恢复后 `git diff --exit-code -- src/architecture/command-parity.ts` 为 0，确认无残留。

| 轮次 | 临时变异 | 结果 | 关键证据 |
|---|---|---|---|
| 红：目录过滤 | 只把 `if (entry.name !== '__tests__') walk(absolute)` 改为无条件 `walk(absolute)` | 1 失败 / 8 通过，退出码 1 | `__tests__/b.ts` 被遍历，`found.keys()` 在 `a.one` 前误收 `a.two`；失败断言在测试 `:135` |
| 红：文件名过滤 | 只把 `isMcpSourceFile` 改为 `return fileName.endsWith('.ts')` | 1 失败 / 8 通过，退出码 1 | `tools/c.test.ts` 被收集，`found.keys()` 在 `a.one` 后误收 `a.two`；失败断言在测试 `:135` |
| 绿：恢复两处过滤 | 恢复原实现，运行 `npx jest src/architecture/__tests__/command-parity.test.ts --runInBand --silent` | 1 套 / 9 条全部通过，退出码 0 | 两个新增夹具均被排除，只收 `src/stratix-gateway/mcp/tools/a.ts` |

## 三、新增测试清单

1. `HudCommand 联合成员不是对象字面量类型时拒绝静默跳过`：以接口类型引用 `Extra` 作为联合成员，断言抛出带 `src/core/types.ts:2` 的“不是对象字面量类型”错误。
2. `HudCommand 成员的 type 不是字符串字面量时拒绝静默跳过`：以 `{ type: string }` 作为联合成员，断言抛出带 `src/core/types.ts:1` 的“不是字符串字面量形状”错误。
3. `HudCommand 在但不是联合类型时拒绝在空名单上通过`：以单个对象字面量类型定义 `HudCommand`，断言抛出“已不是联合类型”错误。
4. 过滤自测仍由既有用例 `取数器只认真源码…` 承载，新增 `__tests__/b.ts` 与 `tools/c.test.ts` 两个反例夹具，不新增无条件豁免。

三条拒绝静默用例共用 `expectHudCommandFailure`（测试 `:39-49`）：每条使用独立临时仓库，并在 `finally` 中清理。

## 四、验收结果

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `npm run typecheck` | 0 | TypeScript 0 错 |
| `npx jest src/architecture --silent` | 0 | 5 套通过；34 条通过；0 失败 |
| `npx jest --silent`（首轮） | 0 | 688 套通过、1 套跳过（共 689）；11336 条通过、19 条跳过（共 11355）；1 个快照通过；0 失败；154.65 s |
| `npx jest --silent`（复跑） | 0 | 688 套通过、1 套跳过（共 689）；11336 条通过、19 条跳过（共 11355）；1 个快照通过；0 失败；106.594 s |
| `git diff --check` | 0 | 无空白符错误 |

## 五、边界核对

- 永久改动只有 `src/architecture/__tests__/command-parity.test.ts` 和 `reports/weak-model/parity-k1-fixtures-20261213.md`。
- `src/architecture/command-parity.ts` 的临时红测变异已全部恢复；`command-parity-ledger.ts`、`docs/COMMAND-PARITY.md` 与所有 forbidden 目录均无差异。
- 未 push、未开 PR、未 merge。
