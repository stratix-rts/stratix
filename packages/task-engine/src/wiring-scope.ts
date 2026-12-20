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
 *
 * @since task_1797781905615_36（R6 返修）：**本仓（server 仓）不再列 `src/electron/main.ts`**。
 *   why（拆仓后的事实，不是偏好）：`src/electron/**` 已随拆仓物理迁到 `stratix-world` 仓
 *   （主仓 `git ls-files src/electron` = 0 命中；gitlink `stratix-world` 指向该仓），
 *   且主仓 `.gitignore` 已把 `/src/electron/` **整目录豁免**（防 dev 回退物化副本被 WIP 快照收进提交）。
 *   ⇒ 这条路径在本仓里**既不存在、也写不进 git**，却仍留在缺省写域清单里 ⇒ 后果是
 *   **每一次派单**都被派单面「写范围 × .gitignore 冲突」非阻断预检（`stratix_task_assign` 的
 *   `findGitignoreConflicts`）判成 `entry_ignored` ⇒ 回执恒带一条**与派单方无关**的假冲突警告。
 *   那条警告的存在意义是让**真风险**看得见（事故 task_1797561107765_5：交付落点落在整目录忽略内
 *   ⇒ worker 写完无法提交 ⇒ 任务 idle 判死、连坐编组取消）；天天误报 ⇒ 警告等于没有。
 *   ⇒ 缺省写域只列**本仓拥有的**接线文件。
 *   World 仓自己那份清单（`stratix-world/packages/task-engine/src/wiring-scope.ts`）**仍保留这条**
 *   —— 那边它是被跟踪的真文件；两仓各管各的接线面，本仓这份管本仓。
 */
export const DEFAULT_WIRING_SCOPE_PATHS: readonly string[] = [
  'src/app/main/main-entry.ts',            // 渲染进程组合根
  'src/stratix-gateway/index.ts',         // 网关组合根
  'src/stratix-gateway/service/boot.ts',  // 服务启动接线
  'src/stratix-gateway/service/task-execution.ts', // 任务执行接线
  'src/stratix-gateway/mcp/registry.ts',  // MCP 工具注册
  'src/stratix-gateway/mcp/copilot.ts',   // 副驾工具白名单
  'src/stratix-gateway/mcp/types.ts',     // MCP 端口类型
  'src/stratix-gateway/mcp/tools/atlas.ts', // 副驾工具实现
];
