/**
 * 测试侧转发：**PNG 解码器**住在 `scripts/lib/png-decode.ts`（工具侧）。
 *
 * why 在这里留一层转发：解码器同时被两条链用 ——
 *   ① fx 双路由一致性测试（`decodePng`，严格 RGBA8）；
 *   ② LPC 真素材验证（`decodePngRgba`，认调色板/灰度等格式）与探针脚本
 *      （`scripts/probe-lpc-composition.ts`）。
 *   工具侧一份实现，测试侧不必各抄一份（抄一份 = 两份真相必漂移）。
 *
 * 本文件只做转发，**不要在这里写实现**。
 */

export { decodePng, decodePngRgba, type DecodedPng } from '../../scripts/lib/png-decode';
