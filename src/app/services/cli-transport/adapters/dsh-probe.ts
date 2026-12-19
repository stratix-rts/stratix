/**
 * dsh 的 npm 包名、包探针参数与本地通道探针常量（#224；双通道 @since
 * task_1797712743974_1）—— **纯常量模块**（零 import）。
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
 * dsh 的本地二进制名（双通道探测的快路径通道，@since task_1797712743974_1 /
 * mission_1797708716575_2）：PATH 上有 dsh（如 mise 装的独立二进制）时直接探它。
 * why 与包探针并存：运行时 dsh adapter 早已为 PATH 上的 dsh 留了 local 快路径
 * （dsh.ts 的 DSH_LOCAL_BINARY / runner='local'），而探测侧此前只探 npx 包通道 ——
 * 探测与运行两张皮：本机明明装了 dsh 0.2.2-rc.5，探测却因包不可解析报 not-installed，
 * dsh 车道全瘫。常量收在本叶子模块，探测侧与运行时侧共引同一份，不再各写各的。
 */
export const DSH_LOCAL_PROBE_BINARY = 'dsh';

/**
 * 本地通道的版本探针参数：`dsh --version`（版本取 dsh 自报）。
 * why 独立常量：与包探针（DSH_VERSION_PROBE_ARGS）成对，探测侧按「先本地后包」双通道取用。
 */
export const DSH_LOCAL_PROBE_VERSION_ARGS = ['--version'] as const;

/**
 * dsh 安装探测的版本探针参数（#224）：`npx --no-install @deepseek-ai/dsh --version`。
 * why `--no-install`：只解析**本机已装**的 dsh 包，缺包当场 exit 非 0 —— npx 运行器
 *   在而 dsh 包不可解析时如实报 not-installed，不再把 npx 的版本谎报成 dsh 的版本
 *   （#224：whoami 误判「已安装」的根因）。
 * @since task_1797695811544_6
 */
export const DSH_VERSION_PROBE_ARGS = ['--no-install', DSH_PACKAGE_NAME, '--version'] as const;
