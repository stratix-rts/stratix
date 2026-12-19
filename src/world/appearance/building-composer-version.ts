/**
 * 文件职责：**兼容 shim**（G2 拆仓下沉，task_1797695801906_4）。
 *   本模块的本体已迁入 `@stratix/contracts`
 *   （packages/contracts/src/world/building-composer-version.ts，服务端入口闭包跨到它
 *   —— 见 reports/design/split-m2/build-face.md §3.4 的 G3 裁决）。
 *   这里原样再导出，appearance 内部（building-bake-cache-key 等）与两份单测的
 *   既有 import 路径零改动。
 * 禁止事项：常量值在此不得另立副本 —— 版本号事实源只有 contracts 一份。
 */

export {
  BUILDING_COMPOSER_VERSION,
  BUILDING_COMPOSER_VERSION_SOURCE_FILES,
} from '@stratix/contracts';
