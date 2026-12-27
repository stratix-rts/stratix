/**
 * 文件职责：eval-optimize-agent（调用方/装配层）的 **responseSchema 临时文件生命周期** helper ——
 *   把调用方手里的内联 schema 对象落成 codex `--output-schema <FILE>` 吃的那份文件
 *   （真机复核 @since task_1797916649390_17：codex 0.179.0 的旗标只吃文件路径，不吃内联 JSON）。
 *
 * 落点纪律：本文件是**调用方/装配层**的落盘点（adapter/transport 仍是零 IO ——
 *   runtime 门禁与 adapter `buildArgs` 只见文件路径字面量，不碰文件系统）。
 *
 * 生命周期契约（本单 mission_1798353012567_32 的核心口径）：
 *   - **spawn 前写入**：`writeEvalReviewSchemaFile` 返回时文件已同步写完（transport.spawn
 *     拿到路径就该立即可读）；
 *   - **settle 后删除**：`dispose()` 删整个临时目录（幂等，可安全重复调用）；
 *   - **异常与拒收路径也要清**：调用方（eval-optimize-agent 的 runAgent）按
 *     try/finally 口径包住整条 spawn 链 —— spawn 抛错、门禁拒收（transport 直接抛错面）、
 *     事件流中途 error / 非零退出，只要离开 spawn 链就清。
 *
 * why 0600：schema 是派单合同的一部分（reviewer 的最终结果形状），不给同机其它用户读；
 *   与仓内既有 0600 先例（task-claim-credential / copilot-credential-store /
 *   backend-preferences-node）同一口径。
 * why 唯一临时目录：一次装配一棵 `os.tmpdir()` 下前缀隔离的 mkdtemp 树，删树即清盘 ——
 *   不复用全局共享目录，也不许调用方自己挑路径（路径管理权收在本 helper）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

/** 临时目录前缀（mkdtemp 随机后缀保证多轮 / 并发轮互不串台）。 */
const TEMP_DIR_PREFIX = 'stratix-eval-review-schema-';

/** schema 文件的固定文件名（目录已唯一，文件名不需要再随机）。 */
const SCHEMA_FILE_NAME = 'review-response.schema.json';

/** 落盘后的 schema 文件句柄（唯一临时目录里的一棵树）。 */
export interface ReviewSchemaFile {
  /** schema 文件的绝对路径（进 `SpawnOptions.responseSchemaPath`，adapter 原样拼进 argv）。 */
  readonly path: string;
  /** **必须调用**：删除整个临时目录（幂等；多次调用安全、绝不抛）。 */
  dispose(): void;
}

/**
 * 把内联 schema 对象落成临时文件（spawn 前调用）。
 *
 * 口径：
 *   - **唯一临时目录**：`os.tmpdir()` 下 mkdtemp（进程内每次调用一棵新树）；
 *   - **权限**：目录 0700（其它用户连路径都进不来）+ 文件 0600（写时就带权，不是事后 chmod）；
 *   - **同步写入**：`flag: 'wx'`（已存在 = bug，立刻失败而不是静默覆盖）；
 *   - 写失败 ⇒ 先清掉已建的树再抛原始错误（不留半截目录）。
 */
export function writeEvalReviewSchemaFile(schema: Record<string, unknown>): ReviewSchemaFile {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
  const file = path.join(directory, SCHEMA_FILE_NAME);
  try {
    try {
      fs.chmodSync(directory, 0o700);
    } catch {
      // 权限收紧失败（如 Windows 类 FS）不该把落盘整条打断 —— 文件本身仍是 0600 写出。
    }
    fs.writeFileSync(file, `${JSON.stringify(schema, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    // 写失败 ⇒ 清掉已建的树再抛（不留半截目录）；清理失败也不吞原始死因。
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      /* 原始错误优先 */
    }
    throw error;
  }
  return {
    path: file,
    dispose(): void {
      try {
        fs.rmSync(directory, { recursive: true, force: true });
      } catch {
        // 幂等收尾：目录已不在（重复 dispose）⇒ 静默吞掉，dispose 绝不抛；
        // 存在性异常（如权限漂移）同样吞掉 —— 临时文件清理失败不该把业务链带崩。
      }
    },
  };
}
