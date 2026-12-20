/**
 * 文件职责：**Claude Code 车道的 MCP client 覆盖层文件落盘**（@since task_1797781999698_38）——
 *   把纯函数模块（claude-mcp-client.ts）渲染好的 JSON 写成 `--mcp-config` 要吃的那个文件。
 *
 * ============ 写入语义（与 dsh 那层同一套）============
 *   - **幂等**：目标文件已存在且内容相同 ⇒ **不写**（每次 spawn 都动磁盘 = 无谓的 IO）；
 *   - **原子替换**：先写同目录下的临时文件，再 `rename` 覆盖（同一文件系统内 rename 是原子的）；
 *   - **权限 0o644**：文件里没有秘密（env 的值由调用方决定）；
 *   - **写失败就抛**：让 runtime 报 `spawn_failed` —— **绝不吞错、绝不假成功**。
 *
 * 禁止事项：
 *   1. 在这里读别的文件 —— 本模块只写自己那一个覆盖层文件；
 *   2. 记日志 —— 日志归调用方（adapter / runtime）。
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  CLAUDE_MCP_CONFIG_FILE,
  renderClaudeMcpConfig,
  type ClaudeMcpClientConfig,
} from './claude-mcp-client';

/** 落盘参数。 */
export interface EnsureClaudeMcpConfigOptions {
  /** 覆盖层目录（不存在会被创建）。 */
  readonly configDir: string;
  /** MCP client 配置（渲染成覆盖层 JSON）。 */
  readonly config: ClaudeMcpClientConfig;
}

/** 临时文件后缀（rename 前落在目标同目录 ⇒ 同一文件系统 ⇒ rename 是原子的）。 */
const TMP_SUFFIX = '.tmp';

/**
 * 确保覆盖层文件存在且内容最新，返回它的**绝对路径**（可直接喂给 `claude --mcp-config <path>`）。
 */
export async function ensureClaudeMcpConfig(options: EnsureClaudeMcpConfigOptions): Promise<string> {
  const { configDir, config } = options;
  const target = path.join(configDir, CLAUDE_MCP_CONFIG_FILE);
  const content = renderClaudeMcpConfig(config);

  await fs.mkdir(configDir, { recursive: true });

  // —— 幂等：内容相同就不动磁盘 ——
  const existing = await readIfExists(target);
  if (existing === content) return target;

  // —— 原子替换：同目录临时文件 + rename（并发写不会读到半截文件）——
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 10)}${TMP_SUFFIX}`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode: 0o644 });
  try {
    await fs.rename(tmp, target);
  } catch (error) {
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
