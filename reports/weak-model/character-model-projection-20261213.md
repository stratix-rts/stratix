```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797111527318_43/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797111527318_43
```

# 角色 model 读口投影交付报告

- 任务：`mission_1796752549680_3` / `task_1797111527318_43`
- 执行角色：绘岚
- 日期：2026-12-13
- 结果：`stratix_registry` 与 `stratix_world_snapshot` 的 characters 条目均新增显式 `model` 键；已绑定返回模型串，字段缺省或值为 `null` 时统一返回 `null`。

## 数据流追踪

| 环节 | 代码位置 | 结论 |
|---|---|---|
| SQLite 库行 → 持久化记录 | `src/app/services/persistence/game-save-dao.ts:369-372` | schema v18 已读取 `characters.model`；NULL 或空值不生成 `model` 键。此次无需修改。 |
| 持久化记录 → 角色视图 | `src/app/services/persistence/character-record.ts:98-101` | `recordToCharacterView` 已把非空 `record.model` 投影到 `CharacterView.model`；缺省与 null 均表示未绑定。此次无需修改。 |
| 角色视图契约 | `src/core/types.ts:949-987` | `CharacterView.model?: string \| null` 已存在，并明确「字段缺省 ≡ null ≡ 未绑定」。此次未改 core 契约。 |
| 角色视图 → registry | `src/stratix-gateway/mcp/tools/registry.ts:66-73` | 新增 `model: character.model ?? null`，与 `agent_kind` 的 null 归一写法同构。 |
| 角色视图 → world_snapshot | `src/stratix-gateway/mcp/tools/world.ts:305-320` | characters 精简条目新增同一个 `model: character.model ?? null` 投影。 |

`stratix_character_edit` 原有改档链直接更新同一份 `WorldState.characters`，两个读口每次调用现读现算，因此改绑、解绑后无需缓存失效或额外同步步骤。

## Diff 映射表

| 文件 | 改动 | 对应要求 |
|---|---|---|
| `src/stratix-gateway/mcp/tools/registry.ts` | characters 条目补 `model`；description 写明 `model=null 表示未绑定`。 | registry 投影与工具说明 |
| `src/stratix-gateway/mcp/tools/world.ts` | characters 条目补 `model`；description 写明 `null = 未绑定`。 | world_snapshot 投影与工具说明 |
| `src/stratix-gateway/mcp/__tests__/registry-tool.test.ts` | 更新角色条目精确形状；覆盖绑定值、未绑定显式 null 与 description。 | registry 合同测试 |
| `src/stratix-gateway/mcp/__tests__/world.test.ts` | 更新角色条目精确形状；覆盖绑定值、未绑定显式 null 与 description。 | world_snapshot 合同测试 |
| `src/stratix-gateway/mcp/__tests__/character.test.ts` | 新增真实 core 建档／改档闭环，联动调用两个读口。 | 改绑、解绑即时一致性验收 |
| `reports/weak-model/character-model-projection-20261213.md` | 记录数据流、差异、验证数字与写范围。 | 交付报告 |

未修改 `src/core/types.ts`、`src/app/services/persistence/character-record.ts`、`src/app/services/persistence/roster-materializer.ts`、`src/stratix-gateway/mcp/tools/character.ts`：这些文件中的既有契约、恢复映射和写面已满足本次数据流要求。

## 既有条目形状断言更新清单

1. `src/stratix-gateway/mcp/__tests__/registry-tool.test.ts:120-134`
   - 原精确 `toEqual` 条目形状增加 `model`。
   - 原因：registry characters 的合同从六键增为七键；绑定角色必须读回模型串。
   - 同用例追加未绑定角色的 `model === null` 与自有键断言，排除空串和缺键。
2. `src/stratix-gateway/mcp/__tests__/world.test.ts:128-139`
   - 原精确 `toEqual` 条目形状增加 `model`。
   - 原因：world_snapshot characters 的合同同步增加模型字段。
   - 同用例追加第二个未绑定角色的 `toHaveProperty('model', null)`，排除空串和缺键。

其它既有精确条目形状断言未改动；units、missions、tasks 与 registry 顶层键集均保持原合同。

## 新增测试清单

- `src/stratix-gateway/mcp/__tests__/character.test.ts:497-520`
  - 通过真实 `characterCreateTool` 创建绑定角色「负暄」和未绑定角色。
  - 直接调用 `registryTool.handler` 与 `worldSnapshotTool.handler`，确认两处模型值一致。
  - 通过真实 `characterEditTool` 改绑为另一模型串，立即确认两个读口同步更新。
  - 再以 `model: null` 解绑，立即确认两个读口均返回显式 null。
- `src/stratix-gateway/mcp/__tests__/registry-tool.test.ts:173-175`：registry description 的 null 语义。
- `src/stratix-gateway/mcp/__tests__/world.test.ts:205-208`：world_snapshot description 的 null 语义。

## 验证命令与数字

| 命令 | 最终结果 |
|---|---|
| `npm run typecheck` | 通过，0 错；根脚本完成 task-engine 构建（CommonJS + ESM）及根 `tsc --noEmit`。 |
| `npx jest src/stratix-gateway/mcp/__tests__/registry-tool.test.ts src/stratix-gateway/mcp/__tests__/world.test.ts src/stratix-gateway/mcp/__tests__/character.test.ts --silent` | 3 suites passed；45 tests passed；0 snapshots。 |
| `npx jest src/stratix-gateway/mcp/__tests__ --silent` | 41 suites passed；835 tests passed；0 snapshots。 |
| `git diff --check` | 通过，无 whitespace 错误。 |

## 写范围自查

- 实际代码与测试写入仅限 `src/stratix-gateway/mcp/tools/registry.ts`、`src/stratix-gateway/mcp/tools/world.ts`、`src/stratix-gateway/mcp/__tests__/character.test.ts`、`src/stratix-gateway/mcp/__tests__/registry-tool.test.ts`、`src/stratix-gateway/mcp/__tests__/world.test.ts`。
- 报告写入仅限 `reports/weak-model/character-model-projection-20261213.md`。
- 未写入 `src/hud/`、`src/world/`、`packages/task-engine/` 的源文件、`docs/` 或任何禁止的 task service 文件。
- 未 push、未开 PR、未 merge；未写主检出或其它 worktree；未调用 MCP；未触碰运行中的服务。

## 留待父会话核对

「专用实例真机核对负暄绑定」未执行，也不在本报告中伪称通过。按 SPEC，需父会话合并换版后在专用实例核对；本 worker 的验证仅覆盖隔离工作区内的真实 core 内存运行时与工具 handler 闭环。
