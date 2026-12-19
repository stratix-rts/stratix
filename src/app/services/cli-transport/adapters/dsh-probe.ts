/**
 * dsh 的 npm 包名与安装探针参数（#224）—— **纯常量模块**（零 import）。
 *
 * why 独立成文件（#224 R2，task_1797701905391_10）：这两个常量有两类消费者——
 *   ① agent-detector.ts（health-monitor → main-entry 的 **client 可达图**）拿探针参数
 *      做安装探测；② dsh adapter（dsh.ts）拿包名拼启动 argv。dsh.ts 本体拖着 node 侧
 *      依赖（dsh-node-runtime / rate-limit-breaker / transport），被 ① 静态引入会把
 *      client 图连坐进 node 图（vite build 在 `__vite-browser-external` 处挂、
 *      client-import-graph / browser-node-build-gate 两门禁红）。
 *   故常量落本模块：零 import ⇒ 两类消费者共引同一份，client 图里它是叶子。
 * 探测口径的完整注释见 agent-detector.ts 的 dsh 名单项；本文件只放常量与出处。
 */

/** dsh 的 npm 包名（默认；adapter 允许覆盖，便于指向内网镜像的同包）。 */
export const DSH_PACKAGE_NAME = '@deepseek-ai/dsh';

/**
 * dsh 安装探测的版本探针参数（#224）：`npx --no-install @deepseek-ai/dsh --version`。
 * why `--no-install`：只解析**本机已装**的 dsh 包，缺包当场 exit 非 0 —— npx 运行器
 *   在而 dsh 包不可解析时如实报 not-installed，不再把 npx 的版本谎报成 dsh 的版本
 *   （#224：whoami 误判「已安装」的根因）。
 * @since task_1797695811544_6
 */
export const DSH_VERSION_PROBE_ARGS = ['--no-install', DSH_PACKAGE_NAME, '--version'] as const;
