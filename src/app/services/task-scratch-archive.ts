/**
 * 脚手架临时目录（`.stratix-scratch/`）的**归档读口**（@since task_1798292085197_5 · 结算管线缺陷二修面）。
 *
 * why 要归档（实证：mission_1798291092021_169 的现场）：
 *   收尾（settle）会清空 `.stratix-scratch/` —— 那份目录约定是「允许产生、不入交付、
 *   收尾清理」。但 worker 往里放的**非 git 交付物**（world-side.patch /
 *   WORLD-HANDOFF.md / world-mirror/）既不进 git、也不进 WIP 快照 ⇒ 直接删就是
 *   **丢证据**：下游拿不到补丁与交接件，只能被迫 R3 重做一遍。
 *
 * 口径：
 *   - **先归档再清理**：归档不成功 ⇒ 抛错（走既有收尾失败路径：工作区转保留、
 *     失败原因如实留痕），**scratch 不删**（证据还在盘上）；绝不吞掉原始错误
 *     静默继续（与既有「删除失败如实抛出」同一把尺）。
 *   - **归档落 `<dataDir>/task-artifacts/<taskId>/scratch-archive/`**：与交付审计
 *     （delivery.json）、补授权账（path-authorizations.jsonl）同目录同族 ——
 *     「这条任务结算时现场上还有什么」一处看全。
 *   - **全量副本**：目录结构逐层复制；符号链接**按链接原样复制**（不跟随 ——
 *     跟随可能把工作区外的大树拖进来）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/**
 * 脚手架临时目录名（与 `task-delivery-node.ts` 的 `STRATIX_SCRATCH_DIR` 同一份约定）。
 *
 * why 不直接 import 那份常量：那份模块带 child_process（验尸/复核执行器），
 *   归档读口不需要它 —— 与 `dispatch-contract-question.ts` 的 `CONTRACT_SCRATCH_DIR`
 *   同一处置法（就地定义一份同源常量，注释写明同源）。
 */
export const STRATIX_SCRATCH_DIR_NAME = '.stratix-scratch';

/** 归档子目录名（落在 `<dataDir>/task-artifacts/<taskId>/` 下）。 */
export const SCRATCH_ARCHIVE_DIR_NAME = 'scratch-archive';

/** 一次归档的结果。 */
export interface TaskScratchArchiveResult {
  /** 是否真的归档了（scratch 目录压根没产生 ⇒ false，属期望终态，不是失败）。 */
  readonly archived: boolean;
  /** 归档落点（绝对路径）。 */
  readonly directory: string;
  /** 归档进去的文件数（不含目录本身）。 */
  readonly fileCount: number;
}

/**
 * 把任务工作区里的 `.stratix-scratch/` 全量副本归档进
 * `<dataDir>/task-artifacts/<taskId>/scratch-archive/`。
 *
 * scratch 目录不存在 ⇒ 零写返回（archived=false）。
 * 归档失败 ⇒ **抛错**（调用方按既有收尾失败惯例处理，不静默吞）。
 */
export async function archiveTaskScratchDirectory(options: {
  readonly dataDir: string;
  readonly taskId: string;
  readonly workspaceDirectory: string;
  readonly logger?: (line: string) => void;
}): Promise<TaskScratchArchiveResult> {
  if (!/^[A-Za-z0-9_-]+$/.test(options.taskId)) {
    throw new Error(`非法 taskId，拒绝作为归档目录名：${options.taskId}`);
  }
  const source = path.join(options.workspaceDirectory, STRATIX_SCRATCH_DIR_NAME);
  const directory = path.join(
    options.dataDir,
    'task-artifacts',
    options.taskId,
    SCRATCH_ARCHIVE_DIR_NAME,
  );
  let sourceEntries;
  try {
    sourceEntries = await fs.readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // scratch 压根没产生 ⇒ 已是期望终态，零写返回（不是失败）。
      return { archived: false, directory, fileCount: 0 };
    }
    throw error;
  }

  await fs.mkdir(directory, { recursive: true });
  const fileCount = await copyDirectoryContents(source, directory);
  options.logger?.(
    `[task-scratch-archive] 脚手架临时目录已归档（${options.taskId}）：${fileCount} 个文件 → ${directory}`,
  );
  return { archived: true, directory, fileCount };
}

/**
 * 逐层复制目录内容（目录 → 建目录递归；文件 → 复制；符号链接 → 按链接原样复制）。
 *
 * why 符号链接不跟随：scratch 里可能挂着一个指向工作区外的大树的链接 ——
 *   跟随复制会把无关的大体积数据拖进归档面（性能与磁盘双风险）。
 */
async function copyDirectoryContents(source: string, target: string): Promise<number> {
  const entries = await fs.readdir(source, { withFileTypes: true });
  let fileCount = 0;
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await fs.mkdir(to, { recursive: true });
      fileCount += await copyDirectoryContents(from, to);
      continue;
    }
    if (entry.isSymbolicLink()) {
      const link = await fs.readlink(from);
      await fs.symlink(link, to);
      fileCount += 1;
      continue;
    }
    if (!entry.isFile()) continue; // 设备/管道等非常规条目：跳过（不是交付物）
    await fs.copyFile(from, to);
    fileCount += 1;
  }
  return fileCount;
}
