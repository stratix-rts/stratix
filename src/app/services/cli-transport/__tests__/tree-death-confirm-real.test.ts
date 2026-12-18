/**
 * 集成测试：判死返回后「无新写盘、无存活子进程」（@since task_1797469483209_38 · mission_63）。
 *
 * 复刻 G2 canary 场景：CLI 主进程 TERM 后多活 2s、detached 孙进程完全无视 TERM
 *   持续写盘 —— 旧口径在这里漏收（判死回执已交，执行体还在写）。本测试钉住：
 *   ① error{aborted} 到达（terminate 路径的树死确认门 await settleReap 已过）⇒
 *      之后无新写盘、无存活子进程；
 *   ② TERM-ignoring 的执行体照样被 KILL 升级收掉（收割器有牙）。
 *
 * 全真进程（无 mock、无假时钟）—— 生产工厂 + 真信号 + 真 /proc。
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
  createCliTransport,
  createCustomAdapter,
  createNodeProcessFactory,
} from '../index';
import { reapProcessTree, type ReapReport } from '../proc-reaper';
import { isProcessAlive, PROC_ROOT } from '../proc-fs';
import type { TransportEvent } from '../transport';

jest.setTimeout(30_000);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Meta {
  readonly rootPid: number;
  readonly grandchildPid: number;
}

/** cli-sim 主进程：无视 TERM 多活 2s；拉起 detached 孙进程；持续写盘留证据。 */
const CLI_SIM_SOURCE = [
  "'use strict';",
  "const { spawn } = require('child_process');",
  "const fs = require('fs');",
  "const path = require('path');",
  'const dataDir = process.argv[2];',
  'const writeEvidence = (tag) => {',
  '  try {',
  "    fs.writeFileSync(path.join(dataDir, 'ev-' + tag + '.txt'), String(Date.now()), 'utf-8');",
  '  } catch { /* 写盘失败不碍事 */ }',
  '};',
  'process.on("SIGTERM", () => {',
  '  // 主进程：无视 TERM 多活 2s —— 驱动收割器的 KILL 升级路径。',
  '  setTimeout(() => process.exit(0), 2000);',
  '});',
  'const grandchild = spawn(',
  '  process.execPath,',
  "  [path.join(__dirname, 'cli-sim-grandchild.js'), dataDir],",
  '  { detached: true, stdio: "ignore" },',
  ');',
  "fs.writeFileSync(path.join(dataDir, 'meta.json'), JSON.stringify({",
  '  rootPid: process.pid,',
  '  grandchildPid: grandchild.pid,',
  "}), 'utf-8');",
  "writeEvidence('main-0');",
  'let n = 0;',
  'const timer = setInterval(() => {',
  '  n += 1;',
  "  writeEvidence('main-' + n);",
  '}, 50);',
  "process.on('exit', () => { clearInterval(timer); });",
  "console.log('sim started');",
].join('\n');

/** cli-sim 孙进程：完全无视 TERM，持续写盘（旧口径漏收的「幸存者」）。 */
const GRANDCHILD_SOURCE = [
  "'use strict';",
  "const fs = require('fs');",
  "const path = require('path');",
  'const dataDir = process.argv[2];',
  'process.on("SIGTERM", () => { /* 完全无视 TERM */ });',
  'const writeEvidence = (tag) => {',
  '  try {',
  "    fs.writeFileSync(path.join(dataDir, 'ev-' + tag + '.txt'), String(Date.now()), 'utf-8');",
  '  } catch { /* 写盘失败不碍事 */ }',
  '};',
  "writeEvidence('g-0');",
  'let n = 0;',
  'const timer = setInterval(() => {',
  '  n += 1;',
  "  writeEvidence('g-' + n);",
  '}, 50);',
  "process.on('exit', () => { clearInterval(timer); });",
  'setInterval(() => {}, 1000); // 保活（最终会被 KILL 收掉）',
].join('\n');

describe('判死返回后的树死确认（真进程集成）', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'stratix-treedeath-'));
    writeFileSync(path.join(workDir, 'cli-sim.js'), CLI_SIM_SOURCE, 'utf-8');
    writeFileSync(path.join(workDir, 'cli-sim-grandchild.js'), GRANDCHILD_SOURCE, 'utf-8');
  });

  afterEach(async () => {
    // 失败路径的兜底清理：树可能还活着 —— 按 /proc 点名收割，绝不留后台写盘者。
    try {
      const metaPath = path.join(workDir, 'meta.json');
      if (existsSync(metaPath)) {
        const meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as Meta;
        await reapProcessTree(meta.rootPid, {
          termGraceMs: 300,
          killGraceMs: 300,
          pollIntervalMs: 20,
        });
      }
    } catch {
      // 清理失败不掩盖断言失败。
    }
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // 删除失败不碍事（tmpdir 会由系统回收）。
    }
  });

  // 全真进程 + 真 /proc 探测：仅 Linux 本机部署口径，非 Linux 跳过。
  (process.platform === 'linux' ? test : test.skip)('判死返回后：无新写盘、无存活子进程', async () => {
    let lastReapReport: ReapReport | undefined;
    const transport = createCliTransport(
      createCustomAdapter({
        id: 'cli-sim',
        runCmdTemplate: `node ${path.join(workDir, 'cli-sim.js')} ${workDir} {prompt}`,
        outputParser: 'plain',
      }),
      {
        factory: createNodeProcessFactory(),
        cwdProvider: () => workDir,
      }
    );

    const events: TransportEvent[] = [];
    for await (const event of transport.spawn('写盘 60s 然后自杀', {
      timeoutMs: 300,
      onProcessReaped: (report) => {
        lastReapReport = report;
      },
    })) {
      events.push(event);
    }

    // 前置：error{timeout} 到了（timeoutMs ⇒ terminate('timeout')；失败码词表里超时
    //   终局落 'timeout'，'aborted' 只属 AbortSignal 取消路 —— 同一个 terminate 收尾段，
    //   树死确认门 await settleReap 已过）。
    const terminated = events.find((event) => event.type === 'error' && event.code === 'timeout');
    expect(terminated).toBeDefined();

    // 收割回执到过钩子（settleReap 在 yield error 之前跑完）。
    expect(lastReapReport).toBeDefined();
    expect(lastReapReport?.zeroResidue).toBe(true);

    const meta = JSON.parse(readFileSync(path.join(workDir, 'meta.json'), 'utf-8')) as Meta;
    const killTime = Date.now();

    // 断言①：无存活子进程（root + grandchild 都得死；僵尸不算活）。
    expect(isProcessAlive(PROC_ROOT, meta.rootPid)).toBe(false);
    expect(isProcessAlive(PROC_ROOT, meta.grandchildPid)).toBe(false);

    // 断言②：无新写盘 —— 判死返回后再等 500ms（远超 50ms 写盘节奏），无新文件。
    await sleep(500);
    const after = readdirSync(workDir).filter((name) => name.startsWith('ev-'));
    const newWrites = after.filter(
      (name) => statSync(path.join(workDir, name)).mtimeMs > killTime
    );
    expect(newWrites).toEqual([]);
  });
});
