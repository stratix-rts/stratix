/**
 * runBaselinePreflight · tmpfs inode 余量探测与清理路径（@since task_1798585993122_3 ·
 *   mission_1798580513017_12）。
 * 钉住：① 余量不足 ⇒ 建临时目录之前就结构化拒收（零副作用，/tmp 不多出任何 stratix-baseline-preflight-*）；
 *      ② 探测失败 ⇒ 不拦，照旧走原路径（不能把原来能过的派单拦下来）；
 *      ③ 原路径失败（base_ref 不可解析）⇒ 临时目录用完即清，.git/worktrees 不留半棵登记；
 *      ④ 检出半途 ENOSPC ⇒ 归类 baseline_preflight_enospc + inode 读数与清理指引，不伪装成基线不可用。
 * 真 git 仓：process.cwd() = 本 worktree（git worktree add 对不可解析 ref 快速失败，不落盘）。
 */
import childProcess from 'child_process';
import fs from 'fs';
import os from 'os';
import { McpToolError } from '../envelope';
import { runBaselinePreflight } from '../tools/task';

const PREFLIGHT_PREFIX = 'stratix-baseline-preflight-';
const BOGUS_REF = 'refs/heads/__stratix_preflight_test_no_such_ref__';

function listPreflightDirs(): string[] {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(PREFLIGHT_PREFIX)).sort();
}
function statfsOf(files: number, ffree: number): Awaited<ReturnType<typeof fs.promises.statfs>> {
  return {
    type: 0x1021994, bsize: 4096, blocks: 0, bfree: 0, bavail: 0, files, ffree,
  } as unknown as Awaited<ReturnType<typeof fs.promises.statfs>>;
}

async function expectMcpError(promise: Promise<unknown>): Promise<McpToolError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望 runBaselinePreflight 拒绝，却成功了');
}

/** 本测试进程 mkdtemp 出来的路径（只清自己建的；别人的 stratix-baseline-preflight-* 一棵不碰）。 */
let createdByThisTest: string[] = [];

describe('runBaselinePreflight · tmpfs inode 余量探测', () => {
  beforeEach(() => {
    createdByThisTest = [];
    const realMkdtemp = fs.promises.mkdtemp.bind(fs.promises);
    jest.spyOn(fs.promises, 'mkdtemp').mockImplementation(async (prefix: string) => {
      const directory = await realMkdtemp(prefix);
      createdByThisTest.push(directory);
      return directory;
    });
  });

  afterEach(() => {
    // 兜底：断言失败也不给 tmpdir 留垃圾 —— 仅限本测试进程建出来的那几棵。
    for (const directory of createdByThisTest.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    jest.restoreAllMocks();
  });

  it('余量不足（ffree=5,532 < 20,000）⇒ 零副作用拒收：reason=tmpfs_inode_short，带读数与清理指引', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsOf(1_048_576, 5_532));
    const before = listPreflightDirs();

    const error = await expectMcpError(runBaselinePreflight(['npm run typecheck'], 'HEAD', 60_000));

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toMatchObject({
      reason: 'tmpfs_inode_short',
      root: os.tmpdir(),
      freeInodes: 5_532,
      totalInodes: 1_048_576,
      minFreeInodes: 20_000,
    });
    expect(error.message).toContain('inode 余量不足');
    expect(error.message).toContain('5,532');
    expect(error.hint).toContain(`df -i ${os.tmpdir()}`);
    // 零副作用：探测在建 mkdtemp 之前，/tmp 一个新目录都不该多出来。
    expect(listPreflightDirs()).toEqual(before);
  });

  it('余量充足（ffree=242,297）⇒ 探测放行；随后 base_ref 不可解析按旧口径拒收，临时目录已清', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue(statfsOf(1_048_576, 242_297));
    const before = listPreflightDirs();

    const error = await expectMcpError(runBaselinePreflight(['npm run typecheck'], BOGUS_REF, 60_000));

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toEqual({ reason: 'baseline_preflight_unavailable' });
    expect(listPreflightDirs()).toEqual(before);
    // .git/worktrees 不留半棵登记（只注销自己那棵；不清别人的）。
    const registered = childProcess.execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    expect(registered).not.toContain(PREFLIGHT_PREFIX);
  });

  it('探测失败（statfs 抛错）⇒ unknown 不拦，照旧走原路径', async () => {
    jest.spyOn(fs.promises, 'statfs').mockRejectedValue(new Error('EACCES: permission denied'));
    const before = listPreflightDirs();

    const error = await expectMcpError(runBaselinePreflight(['npm run typecheck'], BOGUS_REF, 60_000));

    // 关键：不是 tmpfs_inode_short —— 探测失败绝不能成为拒绝派单的理由。
    expect(error.details).toEqual({ reason: 'baseline_preflight_unavailable' });
    expect(listPreflightDirs()).toEqual(before);
  });

  it('检出半途 ENOSPC ⇒ reason=baseline_preflight_enospc，hint 带 inode 读数与清理指引，临时目录已清', async () => {
    // 第一次读数（建目录前探测）充足放行；第二次读数（ENOSPC 后复核）不足 ⇒ 归因到 inode。
    jest.spyOn(fs.promises, 'statfs')
      .mockResolvedValueOnce(statfsOf(1_048_576, 242_297))
      .mockResolvedValueOnce(statfsOf(1_048_576, 3_000));
    const execFileSpy = jest.spyOn(childProcess, 'execFile');
    execFileSpy.mockImplementation(((...args: unknown[]) => {
      const argv = args[1] as string[];
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
      if (argv[0] === 'worktree' && argv[1] === 'add') {
        callback(new Error('fatal: unable to write file: ... ENOSPC: no space left on device'), '');
        return undefined as never;
      }
      callback(null, '');
      return undefined as never;
    }) as never);
    const before = listPreflightDirs();

    const error = await expectMcpError(runBaselinePreflight(['npm run typecheck'], 'HEAD', 60_000));

    expect(error.details).toMatchObject({
      reason: 'baseline_preflight_enospc',
      root: os.tmpdir(),
      freeInodes: 3_000,
      minFreeInodes: 20_000,
    });
    expect(error.hint).toContain('ENOSPC');
    expect(error.hint).toContain(`df -i ${os.tmpdir()}`);
    expect(error.hint).not.toContain('确认基线是可用 git 仓库');
    // 清理路径：worktree add 半途死 ⇒ 目录在就尝试注销自己这棵，注销失败不遮蔽主错误，目录照删。
    const removeCalls = execFileSpy.mock.calls.filter((call) => (call[1] as string[]).join(' ').startsWith('worktree remove --force'));
    // 只会注销自己这一棵（最多一次），绝不去 prune 别人的 worktree。
    expect(removeCalls.length).toBeLessThanOrEqual(1);
    expect(execFileSpy.mock.calls.some((call) => (call[1] as string[]).includes('prune'))).toBe(false);
    expect(listPreflightDirs()).toEqual(before);
  });
});
