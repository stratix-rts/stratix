/**
 * 文件职责：**dsh 第二层沙箱的 policy 接线覆盖层**（@since task_1797973256428_18）——
 *   纯渲染（本文件上半部）+ 落盘 IO（下半部，与 dsh-endpoint-patch-node.ts 同一套语义）。
 *
 * ============ 为什么要它（R3 真机续作）============
 * R1（task_1797964724440_7）已把 `SpawnOptions.extraWritableDirs` 渲染成 N 对 `--add-dir <dir>`，
 *   但真机探针（task_1797969177253_1）同一目标路径**仍** EROFS + `FS_SANDBOX_DENIED`：
 *   dsh headless 的 `--add-dir` 要求 sandbox-policy 行把 `headlessStartup.additionalWritableRoots`
 *   接进 policy config（dsh-headless 0.3.0-rc.4 `lib/index.js:294-297` 的硬校验），生产 profile
 *   链上该接线不成立 ⇒ 附加根进不了第二层 policy ⇒ bwrap 二层照旧只读。
 *
 * ============ 修法：`--patch` 覆盖层，不复制 DSH_HOME（@since task_1797973256428_18）============
 * dsh 的官方入口是启动器旗标 `--patch <path>`（可重复）：在 profile 层**之后**叠加一层 YAML，
 *   同 id 的行**整体替换**前层 config（headless bundle 自己就是这么组成 sandbox-policy 行的，
 *   upgrade-guide「headless-policy-composition」把这一机制文档化）。本模块渲染的那行
 *   **逐字镜像** dsh-headless 0.3.0-rc.4 bundle 的 sandbox-policy 行
 *   （fixture：adapters/__fixtures__/task_1797973256428_18/）：
 *     - id: sandbox-policy
 *       inject: [headlessStartup]
 *       config:
 *         mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
 *         workspaceRoot: !!js process.cwd()
 *         additionalWritableRoots: !!js ctx.headlessStartup.additionalWritableRoots
 *   ⇒ 不管 `~/.dsh/profiles/<profile>` 的用户层有没有该行，覆盖层都把接线补回 policy。
 *
 * why 不按「复制一份有效 DSH_HOME」走（mission 原思路，考据后放弃）：
 *   dsh 把**全部**用户数据（sessions / storages / profiles）收在 DSH_HOME 单根下
 *   （dsh-home-paths `resolveDshHome()`：`$DSH_HOME` 优先、缺省 `~/.dsh`）——真机
 *   `~/.dsh/sessions` 228MB。换 DSH_HOME = 会话存储分裂 ⇒ `--session-id` 恢复链断；
 *   而只复制 profiles/ 子树又等于原样（缺的接线不在用户层，在 bundle 层——补它本来就该走
 *   覆盖层）。`--patch` 是 dsh 自己文档化的组合机制，且本 adapter 已经用它渲染端点 / MCP 层
 *   （dsh-endpoint.ts / dsh-mcp-client.ts）——同一面旗标，零新概念。
 *
 * ============ 不变式（硬约束）============
 * 覆盖层里的 `additionalWritableRoots` 读的是 **headlessStartup 服务**解析出的 roots，
 *   而那个服务的 roots 来自 **`--add-dir` 旗标** ⇒ 本覆盖层**必须与 --add-dir 成对出现**：
 *   adapter 只在过滤后的 `extraWritableDirs` 非空时落盘本层（prepare）并推 `--patch`（buildArgs）。
 *   不带 `extraWritableDirs` ⇒ 本层完全不出现（argv / 磁盘零增量）。
 *
 * 禁止事项：
 *   1. 在这里把 roots **字面量**写进 YAML —— 接线行读 ctx（与 bundle 行逐字同构才是版本语义）；
 *   2. 在这里碰 `~/.dsh/**` —— 机器配置是 ops 状态，本模块只写 patchDir 里的覆盖层文件；
 *   3. 在纯渲染函数里做 IO —— 落盘走本文件的 ensure 函数（原子 / 幂等 / 0o644）。
 *
 * @since task_1797973256428_18
 */

/** 覆盖层文件名（落在覆盖层目录里；`--patch` 指向它）。 */
export const DSH_SANDBOX_PATCH_FILE = 'sandbox-roots.patch.yml';

/**
 * 渲染 dsh 第二层沙箱的 policy 接线覆盖层（纯函数，零 IO）。
 *
 * 内容是**常量**：roots 不字面量进文件，行内 `additionalWritableRoots` 读
 * `ctx.headlessStartup.additionalWritableRoots`（startup 服务从 `--add-dir` 解析），与
 * dsh-headless 0.3.0-rc.4 bundle 的 sandbox-policy 行逐字同构（版本化 fixture 断言见测试）。
 */
export function renderDshSandboxPatch(): string {
  return [
    '# Stratix dsh 第二层沙箱 policy 接线（task_1797973256428_18）。',
    '# 逐字镜像 dsh-headless 0.3.0-rc.4 bundle 的 sandbox-policy 行（inject headlessStartup',
    '# + additionalWritableRoots 接线）：--patch 覆盖层按 id 替换前层 config ⇒ 无论 profile',
    '# 用户层是否缺该行，附加可写根都进得了第二层 policy。',
    '# 与 --add-dir 成对出现：additionalWritableRoots 读 startup 服务解析出的 --add-dir。',
    '- id: sandbox-policy',
    '  inject: [headlessStartup]',
    '  config:',
    "    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
    '    workspaceRoot: !!js process.cwd()',
    '    additionalWritableRoots: !!js ctx.headlessStartup.additionalWritableRoots',
    '',
  ].join('\n');
}

/** 落盘参数。 */
export interface EnsureDshSandboxPatchOptions {
  /** 覆盖层目录（不存在会被创建）。 */
  readonly patchDir: string;
}

/**
 * 确保第二层沙箱接线覆盖层存在，返回它的**绝对路径**。
 *
 * 写入语义与 dsh-endpoint-patch-node.ts 完全同一套（幂等 / 原子替换 / 0o644 / 失败就抛）：
 *   - 目录不存在 ⇒ 先 `mkdir -p`；
 *   - 目标文件已存在且内容相同 ⇒ **不写**（每次 spawn 都动磁盘 = 无谓 IO + 改 mtime）；
 *   - 否则写同目录临时文件再 `rename` 覆盖（同一文件系统内原子）。
 *
 * @returns 覆盖层文件的绝对路径（可直接喂给 `dsh --patch <path>`）。
 */
export async function ensureDshSandboxPatch(options: EnsureDshSandboxPatchOptions): Promise<string> {
  const { patchDir } = options;
  const { promises: fs } = await import('fs');
  const path = await import('path');
  const target = path.join(patchDir, DSH_SANDBOX_PATCH_FILE);
  const content = renderDshSandboxPatch();

  await fs.mkdir(patchDir, { recursive: true });

  // —— 幂等：内容相同就不动磁盘 ——
  const existing = await fs.readFile(target, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (existing === content) return target;

  // —— 原子替换：同目录临时文件 + rename ——
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode: 0o644 });
  try {
    await fs.rename(tmp, target);
  } catch (error) {
    // 临时文件留着会污染目录 —— 尽力清掉，但**不掩盖**真正的失败。
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  return target;
}
