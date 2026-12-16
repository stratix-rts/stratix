/**
 * 文件职责：MCP 服务端版本发现的**纯判定**——构建指纹怎么取。
 * 输入：进程环境（NodeJS.ProcessEnv）+ 组合根已捕获的 git commit（可 null）。
 * 输出：buildId（string 或 null）—— 部署方注入的指纹优先，缺省 git commit，都拿不到 ⇒ null。
 * 禁止事项：
 *   1. 在这里读 process.env / 跑 git —— 环境与 commit 由调用方给（纯函数才可单测）；
 *   2. 兜假值 —— null 就是 null，「unknown」的兜底是工具层投影的事，判定层不编造。
 */

/** 部署方显式注入的构建指纹（systemd 凭据 / CI 注入的环境变量；只走环境，不落配置明文）。 */
export const STRATIX_BUILD_ID_ENV = 'STRATIX_BUILD_ID';

/**
 * 解析构建指纹：`STRATIX_BUILD_ID` 非空 ⇒ 逐字用注入值（部署指纹优先于 git 推断）；
 * 否则回组合根捕获的 git commit；两者都没有 ⇒ null（工具层投影时兜 'unknown'，
 * 与 /api/health 的 version 'unknown' 同口径 —— 不编造指纹）。
 */
export function resolveBuildId(env: NodeJS.ProcessEnv, commit: string | null): string | null {
  const injected = env[STRATIX_BUILD_ID_ENV]?.trim();
  if (injected) return injected;
  return commit;
}
