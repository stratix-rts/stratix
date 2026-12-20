/**
 * task-engine 包目录定位器（#226，@since task_1797695811544_6）。
 *
 * ## 背景（#226）
 * #226 的装包形态：父包 tarball 的 `packages/task-engine/` 只发 `dist/cjs` + `dist/esm` +
 * `package.json`（0 个 node_modules 文件、无 src），而编译面里唯一的裸 `@stratix/*` require
 * 是 helper 的默认定位器 —— 装包后 helper 的 require.resolve ②③候选全挂 ⇒ /api/health
 * 报 `package-unresolved`。正确终态：装包环境报 `source-missing`（定位到包目录、无 src
 * 无法核实新鲜度 ⇒ fresh=null，不冒充 fresh）。
 *
 * ## 为什么由 index.ts 注入 resolver，而不是改 helper 的默认定位器
 * 编译后 `dist/stratix-gateway/index.js`（源码 `src/stratix-gateway/index.ts`）与装包布局
 * `node_modules/stratix/dist/stratix-gateway/index.js` 在**同一相对层级**上背靠 `packages/`：
 *
 *   仓内 dist 布局：   <repoRoot>/dist/stratix-… ↔ <repoRoot>/packages/task-engine
 *   装包布局：          <pkg>/dist/stratix-…    ↔ <pkg>/packages/task-engine
 *
 * 即 `__dirname` 上溯两层就是背靠 `packages/` 的那一层。而 helper 文件本身编译在
 * `dist/stratix-gateway/service/` —— 在 helper 内做这件事需要**两种布局不同层级**的深度。
 * 因此默认定位器（helper）不动、保持 require.resolve 语义；由 index.ts（唯一知道自身
 * 层级的编译入口）注入模块目录定位器。
 *
 * 深度选择：`../../packages/task-engine`（index.js 上溯 2 层）。两种布局同深度成立；
 * 上溯 3 层只在装包布局成立、仓内 dist 布局会越出 dist 的父目录（`<repo>/` 下无
 * `packages/`）⇒ 不选。仓内 `npm run dev`（tsx 直跑 src）与 tsx 直跑 dist 布局不背靠
 * `packages/`，返回 null ⇒ 默认定位器兜底语义不变（task_242 契约：显式 null = 未定位，
 * index.ts 不做二级回落）。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { TASK_ENGINE_PACKAGE_NAME } from './task-engine-build-evidence';

/**
 * 从模块目录（编译后 index.js 的 `__dirname`）上溯找 task-engine 包目录。
 *
 * @param moduleDir - 调用模块的 `__dirname`（编译后应指向 `…/dist/stratix-gateway`）。
 * @returns 包目录绝对路径；未定位（含存在但 name 不符）返回 **null**，不抛错。
 *   定位契约（task_242）：null = 未定位，捕获方**不得**回落默认定位器。
 */
export function resolveTaskEnginePackageDirFromModuleDir(moduleDir: string): string | null {
  if (typeof moduleDir !== 'string' || moduleDir.length === 0) return null;
  // 上溯 2 层：dist/stratix-gateway → dist → 背靠 packages/ 的那一层（仓根或装包包根）。
  const packagesRoot = path.resolve(moduleDir, '..', '..');
  const packageDir = path.join(packagesRoot, 'packages', 'task-engine');
  const packageJsonPath = path.join(packageDir, 'package.json');
  if (!existsSync(packageJsonPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: unknown };
    if (parsed?.name === TASK_ENGINE_PACKAGE_NAME) return packageDir;
  } catch {
    // package.json 读不出合法 JSON：不可信，按未定位处理（如实报 null）。
  }
  return null;
}
