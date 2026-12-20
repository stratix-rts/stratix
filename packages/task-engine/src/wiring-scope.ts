/**
 * 文件职责：**组合根接线「常客」清单**（缺省写范围白名单条目）—— 纯数据、零 IO。
 *
 * @since task-engine-extract-s2：自 core/dispatch/delivery-contract.ts 原样迁入本包
 *   （缺省写域白名单是**任务域**数据：派单面与交付面（G2 审计）必须用同一份清单，
 *   两处各写一份必然漂移，而漂移的后果是「派单面放行、G2 面判死」）。
 *   core 侧（core/dispatch/delivery-contract.ts）改为再导出本常量，语义逐字不变。
 *
 * 收窄口径：**精确文件**，不是目录 —— 目录级缺省会把整片源码面变成默认可写，
 * 那不是「补上接线常客」，是撤掉写范围门禁的一半。
 */
export const DEFAULT_WIRING_SCOPE_PATHS: readonly string[] = [
  'src/app/main/main-entry.ts',            // 渲染进程组合根
  // （原 'src/electron/main.ts' · Electron 组合根 已删）2026-12-21 拆仓后 src/electron/
  //   整目录随 Electron 壳物理出树（归 stratix-world 仓，根 .gitignore 整目录忽略），
  //   缺省可写它只会让派单预检报 entry_ignored 幽灵冲突 —— 主仓派单不再缺省可写。
  'src/stratix-gateway/index.ts',         // 网关组合根
  'src/stratix-gateway/service/boot.ts',  // 服务启动接线
  'src/stratix-gateway/service/task-execution.ts', // 任务执行接线
  'src/stratix-gateway/mcp/registry.ts',  // MCP 工具注册
  'src/stratix-gateway/mcp/copilot.ts',   // 副驾工具白名单
  'src/stratix-gateway/mcp/types.ts',     // MCP 端口类型
  'src/stratix-gateway/mcp/tools/atlas.ts', // 副驾工具实现
];
