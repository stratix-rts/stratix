/**
 * 文件职责：**dsh MCP client 覆盖层文件的落盘**（@since task_1797613062251_3）——
 *   把纯函数模块（dsh-mcp-client.ts）渲染好的 YAML 写成 dsh 第二段 `--patch` 要吃的那个文件。
 *
 * ============ 为什么单独成文件（IO 边界）============
 * cli-transport 的 adapter 契约是**纯函数**（拼参 / 解析一行都不许碰文件系统），
 *   唯一的 IO 口子是 `prepare` 钩子与「失败后诊断」钩子（见 transport.ts 的 IO 边界注）。
 * dsh 的 MCP 覆盖层必须**在 spawn 之前**落到磁盘 ⇒ 走 `prepare`。
 * why 不把 IO 写进 adapter：adapter 的纯性是既有架构铁律（单测不用造文件就能测拼参）。
 *   切法逐字照端点层的先例（dsh-endpoint-patch-node.ts）：**纯解析在 adapter / 纯函数模块，
 *   文件 IO 单独成文件**。
 *
 * ============ 写入语义（与端点层同一套）============
 *   - **幂等**：目标文件已存在且内容相同 ⇒ **不写**（每次 spawn 都动磁盘 = 无谓的 IO + 改 mtime）；
 *   - **原子替换**：先写同目录下的临时文件，再 `rename` 覆盖（同一文件系统内 rename 是原子的）；
 *   - **权限 0o644**：文件里**没有秘密**（env 的值由调用方决定，本模块只按常规可读文件落盘；
 *     解析层的规则是错误文案不回显值）；
 *   - **写失败就抛**：让 runtime 报 `spawn_failed`（准备阶段失败）——**绝不吞错、绝不假成功**。
 *
 * 禁止事项：
 *   1. 在这里读别的文件 —— 本模块只写自己那一个覆盖层文件；
 *   2. 记日志 —— 日志归调用方（adapter / runtime）。
 *
 * @since task_1797613062251_3
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  DSH_MCP_CLIENT_PATCH_FILE,
  renderDshMcpClientPatch,
  type DshMcpClientConfig,
} from './dsh-mcp-client';

/** 落盘参数。 */
export interface EnsureDshMcpClientPatchOptions {
  /** 覆盖层目录（不存在会被创建）。 */
  readonly patchDir: string;
  /** MCP client 配置（渲染成覆盖层 YAML）。 */
  readonly config: DshMcpClientConfig;
}

/** 临时文件后缀（rename 前落在目标同目录 ⇒ 同一文件系统 ⇒ rename 是原子的）。 */
const TMP_SUFFIX = '.tmp';

/**
 * 确保覆盖层文件存在且内容最新，返回它的**绝对路径**。
 *
 * - 目录不存在 ⇒ 先 `mkdir -p`；
 * - 目标文件已存在且内容相同 ⇒ **不写**，直接返回路径（幂等）；
 * - 否则写临时文件再 `rename` 覆盖（原子替换）。
 *
 * @returns 覆盖层文件的绝对路径（可直接喂给 `dsh --patch <path>`）。
 */
export async function ensureDshMcpClientPatch(options: EnsureDshMcpClientPatchOptions): Promise<string> {
  const { patchDir, config } = options;
  const target = path.join(patchDir, DSH_MCP_CLIENT_PATCH_FILE);
  const content = renderDshMcpClientPatch(config);

  await fs.mkdir(patchDir, { recursive: true });

  // —— 幂等：内容相同就不动磁盘（每次 spawn 都改 mtime 是无谓的 IO，也干扰排查）——
  const existing = await readIfExists(target);
  if (existing === content) return target;

  // —— 原子替换：同目录临时文件 + rename（并发写不会读到半截文件）——
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 10)}${TMP_SUFFIX}`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode: 0o644 });
  try {
    await fs.rename(tmp, target);
  } catch (error) {
    // 临时文件留着会污染目录 —— 尽力清掉，但**不掩盖**真正的失败（写失败必须抛出去）。
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  return target;
}

/** 读文件；不存在 ⇒ undefined（其余错误照抛 —— 读不动不是「没有」）。 */
async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** 判断错误是不是「文件不存在」。 */
function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
}
