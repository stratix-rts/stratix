/**
 * 文件职责：**参考图（referenceFiles）派单前校验**的 node 侧实现 —— 把调用方给的一批本地图片
 *   路径逐条验成「允许目录内的现存图片」，并归一成 realpath 后的绝对路径。
 * 输入：一批路径（调用方给的原样字符串）；宿主给的数据目录 dataDir 与两条体积上限。
 * 输出：`{ ok: true; resolved }`（归一后的绝对路径，逐条对得上入参顺序）或
 *   `{ ok: false; reason }`（一句人话原因 —— 由 MCP 工具层原样透出成 invalid_arguments）。
 * 禁止事项：
 *   1. 放行「不在允许目录内」的文件 —— 允许目录只有 dataDir 下的 task-artifacts/ 与 textures/
 *      两处（起步口径）；其它绝对路径一律拒（不开放任意绝对路径 = 不把宿主文件系统暴露给调用方）；
 *   2. 跟随软链后不做二次包含判断 —— 允许目录里的软链能指向 /etc/shadow
 *      （照 src/app/services/persistence/atlas-project-contract-node.ts 的 realpath + 二次包含先例）；
 *   3. 静默忽略非法项 —— 任一条不合法就整批拒（部分通过 = 调用方以为图都带上了）；
 *   4. 照抄 src/stratix-gateway/api/routes/texture.ts 的 `process.cwd()` 目录口径 ——
 *      素材目录以 dataDir 为准（两处不一致，路由那处是历史遗留）；
 *   5. 在这里派单或落库 —— 本模块只**校验**，零副作用（建单是 core 状态机的事）。
 */

import fs from 'fs';
import path from 'path';

import type { TaskReferenceFileProbe, TaskReferenceFileProbeResult } from '../../stratix-gateway/mcp/types';

/** 参考图的扩展名白名单（小写比较）；与纹理路由那套 png/jpeg/webp 同族，这里多收 jpg。 */
export const REFERENCE_FILE_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.webp'];

/** 允许目录相对 dataDir 的子目录名（起步口径：只有这两处）。 */
export const REFERENCE_FILE_ALLOWED_SUBDIRS: readonly string[] = ['task-artifacts', 'textures'];

export interface NodeTaskReferenceFileProbeOptions {
  /** 宿主数据目录（绝对路径）；允许目录从它派生。 */
  readonly dataDir: string;
  /** 单文件体积上限（字节）；超过即拒。 */
  readonly maxFileBytes: number;
  /** 一批参考图的合计体积上限（字节）；超过即拒。 */
  readonly maxTotalBytes: number;
}

/**
 * 判「candidate 在 parent 之内」（照 atlas-project-contract-node.ts 的 `inside`）。
 * why 用 path.relative 而不是 startsWith：后者会把 `/data/foo` 误判成在 `/data/fo` 之内。
 */
function inside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

/** 解析真实路径；解析不了（目录不存在等）就退回绝对化的原路径（届时不会有文件落进去）。 */
function realpathOrSelf(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/** 允许目录清单（realpath 之后）：dataDir 下的 task-artifacts/ 与 textures/。 */
function allowedDirs(dataDir: string): readonly string[] {
  const root = realpathOrSelf(dataDir);
  return REFERENCE_FILE_ALLOWED_SUBDIRS.map((name) => realpathOrSelf(path.join(root, name)));
}

/**
 * node 侧参考图校验器：一次探测把整批路径验完。
 *
 * why 一次一批（而不是逐条探测）：调用方给的是「一组参考图」——部分通过会让调用方以为
 *   图都带上了，而实际少了几张 ⇒ 后面生成结果时才发现，已经晚了。
 */
export function createNodeTaskReferenceFileProbe(
  options: NodeTaskReferenceFileProbeOptions,
): TaskReferenceFileProbe {
  const dirs = allowedDirs(options.dataDir);

  const probe = (files: readonly string[]): TaskReferenceFileProbeResult => {
    if (!Array.isArray(files) || files.length === 0) {
      return { ok: false, reason: 'referenceFiles 不能为空数组' };
    }
    const resolved: string[] = [];
    let totalBytes = 0;

    for (let index = 0; index < files.length; index += 1) {
      const raw = files[index];
      const at = `referenceFiles[${index}]`;
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        return { ok: false, reason: `${at} 必须是非空字符串` };
      }
      const candidate = raw.trim();
      // 绝对路径是唯一安全的口径：相对路径在不同 agent 种类下基准不同（mcode 的 --file 相对
      //   --cwd、codex 的 -i 相对进程 cwd），而工作区路径每次重建都带 taskId。
      if (!path.isAbsolute(candidate)) {
        return { ok: false, reason: `${at} 必须是绝对路径` };
      }
      // 软链判定用 lstat（不跟随）：允许目录里的软链能指向目录外 —— 拒绝而不是跟着走。
      let linkStat: fs.Stats;
      try {
        linkStat = fs.lstatSync(candidate);
      } catch {
        return { ok: false, reason: `${at} 不存在` };
      }
      if (linkStat.isSymbolicLink()) {
        return { ok: false, reason: `${at} 是符号链接，不接受` };
      }
      // realpath 之后**再**判一次包含：父目录可能是软链，解析后才知道真实落点。
      let real: string;
      try {
        real = fs.realpathSync(candidate);
      } catch {
        return { ok: false, reason: `${at} 不存在` };
      }
      if (!dirs.some((dir) => inside(dir, real))) {
        return {
          ok: false,
          reason: `${at} 不在允许目录内（只接受数据目录下的 task-artifacts/ 与 textures/）`,
        };
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(real);
      } catch {
        return { ok: false, reason: `${at} 不存在` };
      }
      if (!stat.isFile()) {
        return { ok: false, reason: `${at} 不是普通文件` };
      }
      const extension = path.extname(real).toLowerCase();
      if (!REFERENCE_FILE_EXTENSIONS.includes(extension)) {
        return {
          ok: false,
          reason: `${at} 不是支持的图片格式（${REFERENCE_FILE_EXTENSIONS.join(' / ')}）`,
        };
      }
      if (stat.size > options.maxFileBytes) {
        return { ok: false, reason: `${at} 超过单文件体积上限` };
      }
      totalBytes += stat.size;
      if (totalBytes > options.maxTotalBytes) {
        return { ok: false, reason: 'referenceFiles 合计体积超过上限' };
      }
      resolved.push(real);
    }

    return { ok: true, resolved };
  };

  return { probe };
}
