/**
 * 测试辅助：**恒 ok 的 native 依赖预检桩** —— 让「验沙箱白名单接线」的用例
 *   **不被本机 mcode / npx 缓存的安装状态**左右（@since task_1797692444591_47）。
 *
 * ============ 为什么需要它（真机事故）============
 *   `runtime.ts` 在真正 spawn 之前先跑 `resolveSpawnEnv(..., { nativePreflight: … })`：
 *   探针判 `blocked`（本机 mcode 的 better-sqlite3 编于 NODE_MODULE_VERSION 137，
 *   运行时 node 要 147）⇒ 直接 yield `spawn_failed` 并 return，**不调工厂**。
 *   ⇒ 凡是「经 `createTransportFor` 走任务 spawn、目的只是验沙箱白名单接线」的用例，
 *   如果**不注入**这个桩，就会**耦合本机 mcode 的安装状态**：
 *   探针一拦 ⇒ 工厂没被调 ⇒ 白名单断言拿到 `undefined` ⇒ 假红。
 *   （这不是产品坏了，是**测试**把两件事耦在了一起。）
 *
 * ============ 口径（与产品侧预检层正交）============
 *   - 恒 `ok` ⇒ 零注入、零告警 ⇒ spawn 路径与今天逐字一致；
 *   - 「真实探针判 blocked ⇒ 不调工厂」另有专测覆盖：
 *     `src/app/services/cli-transport/__tests__/native-preflight.test.ts`
 *     （`③ blocked ⇒ 拉起前快速失败：不 spawn 子进程，失败码沿用 spawn_failed`）。
 *   ⇒ 本桩**不削弱**任何预检语义，只把「验白名单接线」与「验预检拦不拦」拆开。
 *
 * 禁止事项：
 *   1. 在这里塞业务逻辑 —— 这是纯桩；
 *   2. 拿它替代真机预检验证 —— 真机那道闸有专测（本文件头已指路）。
 */

import type { NativePreflightProbe } from '../../services/cli-transport/native-preflight';

/** 桩的 reason（恒 ok ⇒ 无告警 ⇒ spawn 照旧往下走）。 */
export const NATIVE_PREFLIGHT_STUB_REASON = 'stub: 本套只验沙箱白名单接线';

/** 恒 ok 的 native 依赖预检桩（注入 `deps.nativePreflightProbe`）。 */
export const okNativePreflightProbe: NativePreflightProbe = () => ({
  kind: 'ok',
  reason: NATIVE_PREFLIGHT_STUB_REASON,
});
