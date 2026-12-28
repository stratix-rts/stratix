/**
 * 文件职责：worker 面自举层 CLI（bin/stratix-worker.js）的单测 —— §4.4「help 即能力边界」与
 *   §4.5「version / help 双形态」的文本断言，五动词占位实现的能力边界（占位如实报未接线）。
 * 输入：模块导出的 HELP_TEXT / VERSION_TEXT / main（同 require 进程内断言）+ 真进程
 *   `node bin/stratix-worker.js --help|--version`（spawnSync，钉住「真实命令行为一致」）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不断言「没抛」—— 每类失败路径都要断言退出码与 stderr 文案；
 *   2. 不在本测试里给五动词写业务语义 —— S1 只交骨架，真接线在 S4；
 *   3. --help 的期望文本直接读模块导出（同一事实源），不另抄一份会漂移的文案。
 */

import { spawnSync } from 'child_process';
import path from 'path';

import packageJson from '../../../../package.json';
import { HELP_TEXT, VERSION, VERSION_TEXT, VERBS, main } from '../../../../bin/stratix-worker.js';

const BIN_PATH = path.join(__dirname, '..', '..', '..', '..', 'bin', 'stratix-worker.js');
const BOUNDARY_LINE = '--help 的输出即你的全部能力；没列出的命令不属于你。';

interface RunOutcome {
  readonly out: string;
  readonly err: string;
  readonly code: number | undefined;
}

/** 进程内跑一次 main：截获 stdout / stderr / exit 码（exit 以异常形式逃出 mock）。 */
function runMain(args: readonly string[]): RunOutcome {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    outChunks.push(String(chunk));
    return true;
  });
  const stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    errChunks.push(String(chunk));
    return true;
  });
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitRequestedError(code);
  }) as never);
  let code: number | undefined;
  try {
    main(['node', 'stratix-worker', ...args]);
  } catch (error) {
    if (error instanceof ExitRequestedError) code = error.code;
    else throw error;
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
  }
  return { out: outChunks.join(''), err: errChunks.join(''), code };
}

class ExitRequestedError extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('worker 面 · --help 即能力边界（§4.4）', () => {
  it('顶层 help：恰好五动词 + version + 能力边界声明，不见运维面命令', () => {
    for (const args of [['--help'], ['-h'], ['help'], []]) {
      const { out, err, code } = runMain(args);
      expect(code).toBeUndefined();
      expect(err).toBe('');
      expect(out).toBe(HELP_TEXT);
      // 能力边界声明，一字不差。
      expect(out).toContain(BOUNDARY_LINE);
      // version 入口在 help 里可发现（§4.5 冷启动第一跳）。
      expect(out).toContain('--version');
      // 五动词各出现一次（出现在「动词：」段），运维面命令（serve/doctor/board）不出现。
      const verbSection = out.slice(out.indexOf('动词：'), out.indexOf('版本：'));
      const listedVerbs = verbSection
        .split('\n')
        .filter((line) => /^ {2}\S/.test(line))
        .map((line) => line.trim().split(/\s+/)[0]);
      expect(listedVerbs).toEqual([...VERBS]);
      expect(VERBS).toEqual(['pull', 'progress', 'ask', 'done', 'fail']);
      for (const verb of VERBS as readonly string[]) {
        expect(out.match(new RegExp(`\\b${verb}\\b`, 'g'))).toHaveLength(1);
      }
      expect(out).not.toMatch(/\b(serve|doctor|board)\b/);
    }
  });

  it('真实进程 `node bin/stratix-worker.js --help`：stdout 与模块导出同一份文案', () => {
    const proc = spawnSync(process.execPath, [BIN_PATH, '--help'], { encoding: 'utf8' });
    expect(proc.status).toBe(0);
    expect(proc.stdout).toBe(HELP_TEXT);
    expect(proc.stdout).toContain(BOUNDARY_LINE);
  });
});

describe('worker 面 · version / help 双形态（§4.5）', () => {
  it('--version / -v / version 子命令三形态等价，输出包版本号', () => {
    const flagForm = runMain(['--version']);
    const shortForm = runMain(['-v']);
    const subcommandForm = runMain(['version']);
    expect(flagForm.out).toBe(VERSION_TEXT);
    expect(shortForm.out).toBe(VERSION_TEXT);
    expect(subcommandForm.out).toBe(VERSION_TEXT);
    expect(flagForm.out).toBe(shortForm.out);
    expect(shortForm.out).toBe(subcommandForm.out);
    expect(flagForm.out).toContain(`stratix-worker ${packageJson.version}`);
    expect(flagForm.out).toContain('(worker face)');
  });

  it('真实进程 `node bin/stratix-worker.js --version` / `-v`：双形态输出版本号', () => {
    const long = spawnSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' });
    const short = spawnSync(process.execPath, [BIN_PATH, '-v'], { encoding: 'utf8' });
    expect(long.status).toBe(0);
    expect(short.status).toBe(0);
    expect(long.stdout).toBe(short.stdout);
    expect(long.stdout).toContain(VERSION);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('worker 面 · 五动词占位实现的能力边界（S1 骨架，真接线在 S4）', () => {
  it.each([...VERBS])('%s：占位退出码 4，stderr 如实说明未接线', (verb) => {
    const { out, err, code } = runMain([verb]);
    expect(code).toBe(4);
    expect(out).toBe('');
    expect(err).toContain(verb);
    expect(err).toContain('S4');
  });

  it('未知命令：退出码 2，stderr 复述能力边界声明', () => {
    const { out, err, code } = runMain(['serve']);
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain('serve');
    expect(err).toContain(BOUNDARY_LINE);
  });
});
