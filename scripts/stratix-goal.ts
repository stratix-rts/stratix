#!/usr/bin/env tsx
/**
 * 脚本职责：**goal 爬山循环（SAC E15）内置命令**的命令行入口 —— 逻辑体在
 *   src/app/services/goal-cli.ts（可测），本文件只做 argv 解析 / 开库 / 打印 / 退出码。
 *
 * 用法：
 *   npx tsx scripts/stratix-goal.ts set <taskId> --text "..." [--max-rounds 5] [--data-dir stratix-data]
 *   npx tsx scripts/stratix-goal.ts show <taskId> [--data-dir stratix-data]
 *   npx tsx scripts/stratix-goal.ts abort <taskId> [--data-dir stratix-data]
 *
 * 输入：子命令 set | show | abort + 任务 id + 命令参数 + --data-dir（库目录，默认 stratix-data）
 *   + --filename（库文件名，默认 stratix.db —— 与 StratixDatabase / migrate-n7 同口径）。
 * 输出：stdout 的人读结论（set / abort 一行；show 带 goal 快照各字段与轨迹尾部）。
 * 退出码：0 = 成功；1 = 业务失败（任务不存在 / goal 缺失 / 已在爬 / 文本不合法 / 库文件不存在）；
 *   2 = 用法错误（未知子命令、缺任务 id、set 缺 --text）。
 *
 * ⚠️ 可见性边界：本命令**直接写 SQLite**；运行中的网关要到下一次启动装载（WorldState 开机
 *   读库）才会看见挂上的 goal —— 挂完即想进泵视野需重启网关（upsert 的
 *   `goal = COALESCE(excluded.goal, …)` 已保证网关快照不会抹掉这里的值）。
 *
 * 禁止事项：
 *   1. 在这里做业务判断 —— set/abort 的守门（已在爬 / 没有 goal）全在 goal-cli.ts；
 *   2. 直写 SQL —— 走 DAO（loadTaskById / upsertTask）；
 *   3. 没改库也落盘 —— show 与失败路径关库时跳过保存（sql.js 落盘 = 整库 export，没必要重写）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  ensureCharacterTasksTable,
} from '../src/app/services/persistence/task-record-dao';
import { Database } from '../src/stratix-database/sqlite-adapter';
import {
  emitGoalAbortedEvent,
  goalDefaultTrailPath,
  runGoalCli,
  type GoalCliInput,
} from '../src/app/services/goal-cli';

/** 库文件路径（与 StratixDatabase 的口径一致：`<dataDir>/<filename>.sqlite`）。 */
function resolveDatabasePath(options: { dataDir: string; filename?: string }): string {
  return path.join(options.dataDir, `${options.filename ?? 'stratix.db'}.sqlite`);
}

interface ParsedArgs {
  readonly command: 'set' | 'show' | 'abort';
  readonly taskId: string;
  readonly text?: string;
  readonly maxRounds?: number;
  readonly dataDir: string;
  readonly filename?: string;
}

/** argv → 参数（用法错 = 退出码 2）。 */
function parseArgs(argv: readonly string[]): { args?: ParsedArgs; usageError?: string } {
  const command = argv[0];
  if (command !== 'set' && command !== 'show' && command !== 'abort') {
    return { usageError: `未知子命令「${String(command)}」（支持 set / show / abort）` };
  }
  const rest = [...argv.slice(1)];
  let taskId: string | undefined;
  let text: string | undefined;
  let maxRounds: number | undefined;
  let dataDir = 'stratix-data';
  let filename: string | undefined;
  while (rest.length > 0) {
    const flag = rest.shift();
    switch (flag) {
      case '--text':
        text = rest.shift();
        break;
      case '--max-rounds': {
        const raw = rest.shift();
        const parsed = raw === undefined ? Number.NaN : Number(raw);
        maxRounds = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
        break;
      }
      case '--data-dir':
        dataDir = rest.shift() ?? dataDir;
        break;
      case '--filename':
        filename = rest.shift();
        break;
      default:
        if (taskId === undefined && flag !== undefined && !flag.startsWith('--')) {
          taskId = flag;
        } else {
          return { usageError: `无法识别的参数「${String(flag)}」` };
        }
    }
  }
  if (taskId === undefined || taskId.length === 0) {
    return { usageError: '缺任务 id：stratix goal <set|show|abort> <taskId> …' };
  }
  if (command === 'set' && (text === undefined || text.length === 0)) {
    return { usageError: 'set 需要 --text "…"（goal 文本）' };
  }
  return {
    args: {
      command,
      taskId,
      ...(text !== undefined ? { text } : {}),
      ...(maxRounds !== undefined ? { maxRounds } : {}),
      dataDir,
      ...(filename !== undefined ? { filename } : {}),
    },
  };
}

/** 退出码（0 成功 / 1 业务失败 / 2 用法错误 —— 脚本头注释的口径）。 */
const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

const USAGE = `用法：
  npx tsx scripts/stratix-goal.ts set <taskId> --text "..." [--max-rounds 5] [--data-dir stratix-data]
  npx tsx scripts/stratix-goal.ts show <taskId> [--data-dir stratix-data]
  npx tsx scripts/stratix-goal.ts abort <taskId> [--data-dir stratix-data]
选项：--filename（库文件名，默认 stratix.db）`;

function printGoal(out: {
  readonly goal: Record<string, unknown>;
  readonly trailLines?: readonly string[];
}): void {
  const goal = out.goal;
  console.log(`  text: ${String(goal.text)}`);
  console.log(`  version=${String(goal.version)} phase=${String(goal.phase)}`);
  console.log(`  round=${String(goal.round)}/${String(goal.maxRounds)} bestScore=${String(goal.bestScore)}`);
  if (typeof goal.trailFile === 'string' && goal.trailFile.length > 0) {
    console.log(`  trailFile: ${goal.trailFile}`);
  }
  if (out.trailLines !== undefined && out.trailLines.length > 0) {
    console.log(`  轨迹尾部（${out.trailLines.length} 行）：`);
    for (const line of out.trailLines) console.log(`    ${line}`);
  } else {
    console.log('  轨迹：（还没有任何一轮 —— 泵推进后会出现在这里）');
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.usageError !== undefined || parsed.args === undefined) {
    console.error(`用法错误：${parsed.usageError ?? '未知'}`);
    console.error(USAGE);
    return EXIT_USAGE;
  }
  const { command, taskId, text, maxRounds, dataDir, filename } = parsed.args;
  const dbPath = resolveDatabasePath({ dataDir, filename });
  if (!fs.existsSync(dbPath)) {
    console.error(`库文件不存在：${dbPath}（先启动一次网关建库，或用 --data-dir 指到数据目录）`);
    return EXIT_FAILURE;
  }

  const input: GoalCliInput =
    command === 'set'
      ? { command: 'set', taskId, text: text as string, ...(maxRounds !== undefined ? { maxRounds } : {}) }
      : { command, taskId };

  const db = new Database(dbPath);
  await db.initialize();
  // show 恒只读；写命令只有 ok 且真的 upsert 过才落盘（失败路径一个字节都不写）。
  let mutated = false;
  try {
    // ensure 兜底：老库缺 goal 列时补上（幂等；CLI 不起 StratixDatabase 的迁移链，
    // 缺列会让 SELECT / INSERT 直接炸，故先兜一次 —— 与 ensurePullTaskColumns 同一先例）。
    ensureCharacterTasksTable(db);
    const outcome = runGoalCli(db, input, { dataDir });
    if (!outcome.ok) {
      console.error(`失败（${outcome.code}）：${outcome.message}`);
      return EXIT_FAILURE;
    }
    mutated = command !== 'show';
    console.log(outcome.message);
    if (command === 'abort' && outcome.transitioned === true) {
      // D11 衔接（SAC E15）：goal_aborted 是 goal 的状态变化之一 —— 真迁移才发（幂等 no-op 不重复广播）。
      const emitted = await emitGoalAbortedEvent({ dataDir, taskId, goal: outcome.goal });
      if (!emitted) console.warn('（事件包追加失败：goal_aborted 未进共享档案 —— abort 本身已落库）');
    }
    if (command === 'show') {
      printGoal(outcome);
      if (
        outcome.goal.trailFile === undefined &&
        outcome.trailLines !== undefined &&
        outcome.trailLines.length === 0
      ) {
        console.log(`  （缺省轨迹路径：${goalDefaultTrailPath(dataDir, taskId)}）`);
      }
    }
    return EXIT_OK;
  } finally {
    db.close(!mutated);
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(`执行失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      process.exit(EXIT_FAILURE);
    });
}
