/**
 * 文件职责：真唤醒 adapter（app/services/wake-adapter.ts，SAC B05b）的单测 ——
 *   argv 契约（B06a 嵌入式 exec 形态：`agent exec` / `--cwd` 钉 worktree / `--model` / `--config-override`
 *   / `--` 后接 prompt）、prompt 合同（票 id + 密钥、任务 id 与标题、worktree 路径、交付协议、≤4000 字）、
 *   TMPDIR 钉数据目录、目录先建出来、重试一次（第二次成功 / 两次都败）、channel_not_supported、
 *   任务缺失、同一计划不重复唤醒、启动确认（窗口内退出非 0 失败 / 退出 0 或仍在跑成功）、
 *   会话复用开关与池级决策（E14）、工作链衔接四形态（E16：continue 降级明说 / reapproach 关链
 *   + 结算开新链 / RETAINED 池 TTL 过期销毁 / 开关 off 全冷启动逐字节快照）。
 * 输入：注入的假进程工厂（记录 spawn 并回可结算的句柄）+ 系统 /tmp 下的临时数据目录 + 任务夹具。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 起真进程 —— 工厂是假的；本文件里没有任何 openclaw 二进制被调用；
 *   2. 把票的 secret 断言进日志 —— prompt 里可以有（那是凭据投递），logger 收到的行里不许有；
 *   3. 等整份任务跑完 —— adapter 的合同就是「启动确认后立即返回」。
 */

import fs from 'fs';
import path from 'path';

import { parseCapabilityKey } from '../../core/capability';
import type { WakePlan } from '../../core/dispatch';
import { approachFingerprintOf } from '../../core/link';
import type { IssuedWakeTicket } from '../../core/task';
import type { CharacterTask, TaskLinkRecord } from '../../core/types';
import { buildOpenclawExecArgs } from '../services/cli-transport/adapters/openclaw';
import { PID_NAMESPACE_GUARD_ARGV0 } from '../services/cli-transport/pid-namespace-command';
import type { CliProcessHandle } from '../services/cli-transport/transport';
import {
  WAKE_CHANNEL_NOT_SUPPORTED,
  WAKE_PROMPT_MAX_CHARS,
  buildWakePrompt,
  createWakeAdapter,
  parseSessionReuseSwitch,
  taskWorktreePath,
  titleFromTask,
  type WakeProcessExitInfo,
} from '../services/wake-adapter';

/** 临时根落在真正的系统 `/tmp`（同 dispatch-pump-service.test.ts：os.tmpdir() 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 启动确认窗口（测试用的小窗口；成功路径等满一个窗口，太大会拖慢整个文件）。 */
const WINDOW_MS = 150;

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-wake-adapter-'));
}

/** 任务夹具：spec.text 用落库格式 `# <标题>\n\n正文`。 */
function task(id: string, title = `标题 ${id}`): CharacterTask {
  return {
    id,
    characterId: 'ch_unassigned',
    prompt: `# ${title}\n\n正文`,
    status: 'queued',
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    spec: { text: `# ${title}\n\n正文`, version: 1 },
  } as unknown as CharacterTask;
}

const TICKET: IssuedWakeTicket = {
  id: 'wake_abc123',
  secret: 'deadbeef'.repeat(8),
  expiresAt: 9_000_000_000,
};

function plan(taskId: string, capabilityKey = 'openclaw+mini'): WakePlan {
  return {
    taskId,
    alternatives: [],
    hints: [taskId],
    worker: { id: `${capabilityKey}#0`, capabilityKey, pool: 'mini' },
    probe: false,
    requireReview: false,
    score: 1,
  };
}

/** 可结算的假句柄：exit 由测试手动结算；stderr / stdout 各自收集行。 */
interface FakeHandle extends CliProcessHandle {
  readonly exitWith: (code: number) => void;
  readonly writeErr: (line: string) => void;
  readonly writeOut: (line: string) => void;
}

interface SpawnRecord {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly handle: FakeHandle;
}

/** 假工厂：每次 spawn 记一条，句柄按脚本出（不给脚本 = 永不退出的句柄）。 */
function fakeFactory(): {
  readonly spawns: SpawnRecord[];
  readonly factory: Parameters<typeof createWakeAdapter>[0]['factory'];
} {
  const spawns: SpawnRecord[] = [];
  const factory: Parameters<typeof createWakeAdapter>[0]['factory'] = (command, args, options) => {
    let exitWith!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      exitWith = resolve;
    });
    const errLines: string[] = [];
    const outLines: string[] = [];
    let exitSettled = false;
    const handle: FakeHandle = {
      stdout: (async function* () {
        // 退出前排队的行即时吐出（unref 的短睡等新行，不挂 jest）；退出后排干剩余行再关流。
        while (!exitSettled || outLines.length > 0) {
          if (outLines.length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 2).unref?.());
            continue;
          }
          yield outLines.shift() as string;
        }
      })(),
      stderr: (async function* () {
        for (const line of errLines) yield line;
      })(),
      exit,
      killTree: () => {
        /* 测试里不用 */
      },
      exitWith: (code) => {
        exitSettled = true;
        exitWith(code);
      },
      writeErr: (line) => errLines.push(line),
      writeOut: (line) => outLines.push(line),
    };
    spawns.push({ command, args, cwd: options.cwd, env: options.env, handle });
    return handle;
  };
  return { spawns, factory };
}

interface Rig {
  readonly dataDir: string;
  readonly spawns: SpawnRecord[];
  readonly wake: (p: WakePlan, t: IssuedWakeTicket) => Promise<{ readonly channel: string }>;
  readonly logLines: string[];
  readonly tasks: Map<string, CharacterTask>;
}

/** 本文件造过的临时根（afterEach 统一清）。 */
const rigRoots: string[] = [];

function rig(
  patch: {
    readonly onProcessExit?: (info: WakeProcessExitInfo) => void | Promise<void>;
    readonly env?: Readonly<Record<string, string | undefined>>;
    /** 时钟注入（E16 TTL 用例拨时钟用）。 */
    readonly now?: () => number;
    /** RETAIN_TTL_MS 覆盖（E16 TTL 用例）。 */
    readonly retainTtlMs?: number;
    readonly platform?: NodeJS.Platform;
  } = {}
): Rig {
  const dataDir = tempDir();
  rigRoots.push(dataDir);
  const { spawns, factory } = fakeFactory();
  const tasks = new Map<string, CharacterTask>([['task_a', task('task_a', '给网关补错误码')]]);
  const logLines: string[] = [];
  const wake = createWakeAdapter({
    dataDir,
    factory,
    getTask: (taskId) => tasks.get(taskId),
    startupConfirmMs: WINDOW_MS,
    logger: (line) => logLines.push(line),
    // 本文件既有断言盯的是**旧形态 argv** ⇒ 默认把沙箱开关钉在关（STRATIX_SANDBOX_RO=0）；
    // 沙箱形态（缺省开）另有专门的一组用例，见文件末尾的 describe（SAC B06b）。
    // cgroup 限额开关钉在关（STRATIX_WORKER_CGROUP_LIMIT=0）—— @since task_1797563324201_20：
    //   真唤醒这一路现在会开 worker cgroup 隔离作用域；单测里开着它会**在宿主上真建组**
    //   （副作用 + 白名单 argv 随宿主形态漂移 ⇒ 本文件的 argv 断言不再确定）。
    //   隔离路径本身由 cli-transport/__tests__/openclaw-worker-cgroup-guard.test.ts 单独钉。
    env: { STRATIX_WORKER_CGROUP_LIMIT: '0', ...(patch.env ?? { STRATIX_SANDBOX_RO: '0' }) },
    ...(patch.onProcessExit !== undefined ? { onProcessExit: patch.onProcessExit } : {}),
    ...(patch.now !== undefined ? { now: patch.now } : {}),
    ...(patch.retainTtlMs !== undefined ? { retainTtlMs: patch.retainTtlMs } : {}),
    ...(patch.platform !== undefined ? { platform: patch.platform } : {}),
  });
  return { dataDir, spawns, wake, logLines, tasks };
}

/** 等 spawn 发生（spawn 前有两步 await mkdir，不是同步的）。 */
async function untilSpawns(spawns: readonly SpawnRecord[], count: number): Promise<void> {
  const start = Date.now();
  while (spawns.length < count) {
    if (Date.now() - start > 2_000) throw new Error(`等待 spawn 超时（期望第 ${count} 次）`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** 真睡一小段（退出上报是 fire-and-forget：先让 stdout 缓冲落定再结算退出）。 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等条件成立（退出回调是 fire-and-forget，要轮询）。 */
async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 2_000) throw new Error(`等待超时：${what}`);
    await sleep(2);
  }
}

describe('真唤醒 adapter（SAC B05b）', () => {
  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('argv 契约：exec 形态 + --cwd 钉 worktree + --model + --config-override + prompt 是最后一个位置参数', async () => {
    const rigA = rig();
    const receipt = await rigA.wake(plan('task_a'), TICKET);
    // 回执现在还带 `isolation`（worker 的 cgroup 隔离结论 —— @since task_1797563324201_20）：
    //   限额没建起来时必须**看得见**（不许静默降级）⇒ 这里用 toMatchObject 而不是 toEqual。
    //   isolation 字段本身的断言见 cli-transport/__tests__/openclaw-worker-cgroup-guard.test.ts。
    expect(receipt).toMatchObject({ channel: 'openclaw' });
    expect(rigA.spawns).toHaveLength(1);
    const spawn = rigA.spawns[0];
    expect(spawn.command).toBe('openclaw');
    // argv 与 buildOpenclawExecArgs 的纯函数输出逐字一致（exec 形态的唯一拼法）。
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigA.dataDir, 'task_a'), model: 'mini' })
    );
    expect(spawn.args[0]).toBe('agent');
    expect(spawn.args[1]).toBe('exec');
    // --cwd 钉任务的确定性 worktree；--model 来自能力键的模型段。
    const cwdIndex = spawn.args.indexOf('--cwd');
    expect(spawn.args[cwdIndex + 1]).toBe(taskWorktreePath(rigA.dataDir, 'task_a'));
    const modelIndex = spawn.args.indexOf('--model');
    expect(spawn.args[modelIndex + 1]).toBe('mini');
    // --config-override 按次收窄工具面（B06a 的 deny 清单）。
    const overrideIndex = spawn.args.indexOf('--config-override');
    expect(JSON.parse(spawn.args[overrideIndex + 1])).toMatchObject({ tools: { profile: 'coding' } });
    // `--` 之后是 prompt（位置参数）；进程 cwd 与 env 与 --cwd 同源。
    expect(spawn.args[spawn.args.length - 2]).toBe('--');
    expect(spawn.cwd).toBe(taskWorktreePath(rigA.dataDir, 'task_a'));
    expect(spawn.env).toEqual({ TMPDIR: path.join(rigA.dataDir, 'tmp') });
    // 目录先建出来（git worktree add 允许进已存在的空目录；TMPDIR 上游要 mkdtemp）。
    expect(fs.existsSync(taskWorktreePath(rigA.dataDir, 'task_a'))).toBe(true);
    expect(fs.existsSync(path.join(rigA.dataDir, 'tmp'))).toBe(true);
    // 日志只记元数据，不带票密钥。
    for (const line of rigA.logLines) expect(line).not.toContain(TICKET.secret);
  });

  test('prompt 合同：票 id + 密钥、任务 id 与标题、worktree 路径、交付协议（claim / scopeToken / 只带令牌收尾 / complete / fail / question）', async () => {
    const rigP = rig();
    await rigP.wake(plan('task_a'), TICKET);
    const prompt = rigP.spawns[0].args[rigP.spawns[0].args.length - 1];
    expect(prompt).toContain(TICKET.id);
    expect(prompt).toContain(TICKET.secret);
    expect(prompt).toContain('task_a');
    expect(prompt).toContain('给网关补错误码');
    expect(prompt).toContain(taskWorktreePath(rigP.dataDir, 'task_a'));
    expect(prompt).toContain('stratix_task_claim');
    expect(prompt).toContain('scopeToken');
    // 令牌投递闭环（FIX4b · R3-03）：结局三件只带 scopeToken 就能收尾，不必再带票 / workerId。
    expect(prompt).toContain('报结局只带 scopeToken 就能收尾');
    expect(prompt).toContain('不必再带 wakeTicket / workerId');
    expect(prompt).toContain('stratix_task_complete');
    expect(prompt).toContain('stratix_task_fail');
    expect(prompt).toContain('stratix_task_question');
    expect(prompt.length).toBeLessThanOrEqual(WAKE_PROMPT_MAX_CHARS);
  });

  test('prompt 超长截断到 4000 字以内（标题再长也不超限）', () => {
    const longTitle = '长'.repeat(5_000);
    const prompt = buildWakePrompt({
      ticket: TICKET,
      taskId: 'task_a',
      title: longTitle,
      worktreePath: '/tmp/x',
    });
    expect(prompt.length).toBe(WAKE_PROMPT_MAX_CHARS);
    // 凭据段在最前面：截断也不丢票密钥。
    expect(prompt).toContain(TICKET.id);
    expect(prompt).toContain(TICKET.secret);
  });

  test('启动即退出非 0 ⇒ 重试一次；第二次在跑 ⇒ 成功（工厂恰被调两次、argv 一致）', async () => {
    const rigR = rig();
    const pending = rigR.wake(plan('task_a'), TICKET);
    await untilSpawns(rigR.spawns, 1);
    // 第一次 spawn 在窗口内以非 0 退出（带一条 stderr）。
    rigR.spawns[0].handle.writeErr('spawn 前置失败：缺少凭据');
    rigR.spawns[0].handle.exitWith(1);
    await untilSpawns(rigR.spawns, 2);
    await pending;
    expect(rigR.spawns).toHaveLength(2);
    // 两次的 argv 与 env 一致（重试不是换一种拼法再试）。
    expect(rigR.spawns[1].args).toEqual(rigR.spawns[0].args);
    expect(rigR.spawns[1].env).toEqual(rigR.spawns[0].env);
    // 重试的日志说明了失败原因与重试意图；所有日志都不带票密钥。
    expect(rigR.logLines.some((line) => line.includes('重试一次') && line.includes('缺少凭据'))).toBe(true);
    for (const line of rigR.logLines) expect(line).not.toContain(TICKET.secret);
  });

  test('两次都在窗口内退出非 0 ⇒ 抛错（重试一次后放弃，不无限重试）', async () => {
    const rigF = rig();
    const pending = rigF.wake(plan('task_a'), TICKET);
    await untilSpawns(rigF.spawns, 1);
    rigF.spawns[0].handle.exitWith(1);
    await untilSpawns(rigF.spawns, 2);
    rigF.spawns[1].handle.exitWith(1);
    await expect(pending).rejects.toThrow('启动即退出');
    expect(rigF.spawns).toHaveLength(2);
  });

  test('窗口内退出 0 ⇒ 成功（worker 跑完即走也是一次成功唤醒）', async () => {
    const rigZ = rig();
    const pending = rigZ.wake(plan('task_a'), TICKET);
    await untilSpawns(rigZ.spawns, 1);
    rigZ.spawns[0].handle.exitWith(0);
    await expect(pending).resolves.toMatchObject({ channel: 'openclaw' });
    expect(rigZ.spawns).toHaveLength(1);
  });

  test('进程退出有人管（R3-02）：跑过启动窗口的进程退出 ⇒ onProcessExit 上报一次（退出码 + stdout 尾巴）', async () => {
    const exits: WakeProcessExitInfo[] = [];
    const rigE = rig({ onProcessExit: (info) => void exits.push(info) });
    await rigE.wake(plan('task_a'), TICKET);
    // wake 返回 = 窗口已过。写两行 stdout，缓冲落定后让进程以 3 退出（模拟被杀 / 崩掉）。
    rigE.spawns[0].handle.writeOut('改了 src/main.ts');
    rigE.spawns[0].handle.writeOut('跑测试ing…');
    await sleep(20);
    rigE.spawns[0].handle.exitWith(3);
    await until(() => exits.length > 0, '等退出上报');
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({
      taskId: 'task_a',
      workerId: 'openclaw+mini#0',
      wakeTicketId: TICKET.id,
      channel: 'openclaw',
      exitCode: 3,
    });
    expect(exits[0].outputTail).toContain('改了 src/main.ts');
    expect(exits[0].outputTail).toContain('跑测试ing…');
    // R4-03：secret 随上报走（泵召回认领 epoch 的键），但日志里没有。
    expect(exits[0].wakeTicketSecret).toBe(TICKET.secret);
    for (const line of rigE.logLines) expect(line).not.toContain(TICKET.secret);
  });

  test('启动确认窗口内退出非 0 ⇒ 不上报退出（那条路归泵的重试 / wake_failed 合同管，不该收 failed）', async () => {
    const exits: WakeProcessExitInfo[] = [];
    const rigW = rig({ onProcessExit: (info) => void exits.push(info) });
    const pending = rigW.wake(plan('task_a'), TICKET);
    await untilSpawns(rigW.spawns, 1);
    rigW.spawns[0].handle.exitWith(1);
    await untilSpawns(rigW.spawns, 2);
    rigW.spawns[1].handle.exitWith(1);
    await expect(pending).rejects.toThrow('启动即退出');
    // 重试那口进程也窗内死了 —— 两次都不该触发退出上报。
    await sleep(30);
    expect(exits).toEqual([]);
  });

  test('窗口内干净退出（0）⇒ 唤醒成功且立刻上报 exit=0（worker 已死，得有人代它收尾）', async () => {
    const exits: WakeProcessExitInfo[] = [];
    const rigC0 = rig({ onProcessExit: (info) => void exits.push(info) });
    const pending = rigC0.wake(plan('task_a'), TICKET);
    await untilSpawns(rigC0.spawns, 1);
    rigC0.spawns[0].handle.exitWith(0);
    await expect(pending).resolves.toMatchObject({ channel: 'openclaw' });
    await until(() => exits.length > 0, '等退出上报');
    expect(exits[0]).toMatchObject({ taskId: 'task_a', exitCode: 0 });
  });

  test('退出上报口抛错 ⇒ 只进日志，唤醒照常成功（上报口坏不能拖死唤醒）', async () => {
    const rigB = rig({
      onProcessExit: () => {
        throw new Error('裁决口坏了');
      },
    });
    await expect(rigB.wake(plan('task_a'), TICKET)).resolves.toMatchObject({ channel: 'openclaw' });
    rigB.spawns[0].handle.exitWith(2);
    await until(() => rigB.logLines.some((line) => line.includes('进程退出上报失败')), '等上报失败的日志');
    expect(rigB.logLines.some((line) => line.includes('裁决口坏了'))).toBe(true);
  });

  test('channel_not_supported：通道不是 openclaw / 能力键解析不出 ⇒ 抛错且一个进程都不起', async () => {
    const rigC = rig();
    await expect(rigC.wake(plan('task_a', 'claude+opus'), TICKET)).rejects.toThrow(WAKE_CHANNEL_NOT_SUPPORTED);
    await expect(rigC.wake(plan('task_a', '没有加号的键'), TICKET)).rejects.toThrow(WAKE_CHANNEL_NOT_SUPPORTED);
    expect(rigC.spawns).toHaveLength(0);
    // parseCapabilityKey 对照组：前一个键确实解析得出（通道段是 claude），只是通道不支持。
    expect(parseCapabilityKey('claude+opus')?.runtime).toBe('claude');
  });

  test('首选任务不存在 ⇒ 抛错（不拼空 prompt 假装能开工）', async () => {
    const rigM = rig();
    await expect(rigM.wake(plan('task_ghost'), TICKET)).rejects.toThrow('任务不存在');
    expect(rigM.spawns).toHaveLength(0);
  });

  test('同一 taskId|workerId 不重复唤醒；进程退出后登记释放、可再叫', async () => {
    const rigD = rig();
    await rigD.wake(plan('task_a'), TICKET);
    // 同一计划再叫 ⇒ 拒（泵会撤票下一拍重排）。
    await expect(rigD.wake(plan('task_a'), TICKET)).rejects.toThrow('不重复唤醒');
    expect(rigD.spawns).toHaveLength(1);
    // 进程退出后登记释放：同一计划可以再叫。
    rigD.spawns[0].handle.exitWith(0);
    await rigD.wake(plan('task_a'), TICKET);
    expect(rigD.spawns).toHaveLength(2);
  });
});

describe('真唤醒 adapter：纯函数', () => {
  test('taskWorktreePath：确定性落点 <dataDir>/task-workspaces/<taskId>/worktree', () => {
    expect(taskWorktreePath('/data', 'task_1')).toBe(path.join('/data', 'task-workspaces', 'task_1', 'worktree'));
  });

  test('titleFromTask：spec.text 首行剥 # ；无 spec 退 prompt 首行；都没有退任务 id', () => {
    expect(titleFromTask(task('task_x', '真标题'))).toBe('真标题');
    expect(
      titleFromTask({
        id: 'task_y',
        prompt: '# 派单式标题\n\n正文',
        spec: undefined,
      } as unknown as CharacterTask)
    ).toBe('派单式标题');
    expect(titleFromTask({ id: 'task_z', prompt: '', spec: undefined } as unknown as CharacterTask)).toBe('task_z');
  });
});

// ============================================================================
// 沙箱收紧（SAC B06b）：只读根 + 最小可写集
// ============================================================================

describe('真唤醒 adapter：沙箱收紧（SAC B06b · STRATIX_SANDBOX_RO）', () => {
  // 真实宿主 namespace 只存在于 Linux；darwin 非包裹路径在下面单独断言。
  const linuxTest = process.platform === 'linux' ? test : test.skip;
  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** 从包裹后的 argv 里把「内层原命令 + 原 argv」摘出来（形状同 pid-namespace-command.test.ts）。 */
  function innerInvocation(args: readonly string[]): { command: string; args: string[] } {
    const guardIndex = args.indexOf(PID_NAMESPACE_GUARD_ARGV0);
    if (guardIndex === -1) throw new Error('包裹后的 argv 里找不到守卫标记');
    const commandIndex = guardIndex + 2;
    return { command: args[commandIndex] as string, args: [...args.slice(commandIndex + 1)] };
  }

  linuxTest('缺省开（没设 STRATIX_SANDBOX_RO）：整个 exec 形态进 bwrap，根是只读的', async () => {
    const rigS = rig({ env: {} });
    await rigS.wake(plan('task_a'), TICKET);

    expect(rigS.spawns).toHaveLength(1);
    const spawn = rigS.spawns[0];
    expect(spawn.command).toBe('bwrap');
    expect(spawn.args).toContain('--ro-bind');
    // 根是只读的：'--ro-bind' 后面紧跟 '/' '/'；不存在「把整根挂成可写」的那条 '--bind / /'。
    const roIndex = spawn.args.indexOf('--ro-bind');
    expect(spawn.args[roIndex + 1]).toBe('/');
    expect(spawn.args[roIndex + 2]).toBe('/');
    expect(spawn.args.some((arg, index) => arg === '--bind' && spawn.args[index + 1] === '/')).toBe(false);
    // 内层还是 B06a 的 exec 形态（一个字节都不丢不改）。
    const inner = innerInvocation(spawn.args);
    expect(inner.command).toBe('openclaw');
    const prompt = inner.args[inner.args.length - 1];
    expect(inner.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigS.dataDir, 'task_a'), model: 'mini' })
    );
  });

  linuxTest('可写白名单逐项：任务 worktree + <dataDir>/tmp + /tmp（git 目录没有就不给）', async () => {
    const rigS = rig({ env: {} });
    await rigS.wake(plan('task_a'), TICKET);

    const spawn = rigS.spawns[0];
    const worktree = taskWorktreePath(rigS.dataDir, 'task_a');
    const tmpDir = path.join(rigS.dataDir, 'tmp');
    const binds: string[] = [];
    spawn.args.forEach((arg, index) => {
      if (arg === '--bind') binds.push(spawn.args[index + 1] as string);
    });
    // 夹具里的 worktree 不是 git 仓 ⇒ 没有 .git 目录可给。
    expect(binds).toEqual([worktree, tmpDir, '/tmp']);
    // 每个白名单目录都是成对的 '--bind <dir> <dir>'（源与目标同路径）。
    binds.forEach((dir) => {
      const index = spawn.args.indexOf('--bind');
      expect(spawn.args[spawn.args.indexOf(dir) - 1]).toBe('--bind');
      expect(spawn.args[spawn.args.indexOf(dir) + 1]).toBe(dir);
      expect(index).toBeGreaterThanOrEqual(0);
    });
  });

  test('darwin 沙箱不可用：直接唤醒原 CLI，并留下可见降级说明', async () => {
    const rigS = rig({ env: {}, platform: 'darwin' });
    await rigS.wake(plan('task_a'), TICKET);

    const spawn = rigS.spawns[0];
    expect(spawn.command).toBe('openclaw');
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigS.dataDir, 'task_a'), model: 'mini' })
    );
    expect(rigS.logLines.join('\n')).toContain('已降级');
  });

  test('开关关（STRATIX_SANDBOX_RO=0）：argv 与旧形态逐字一致（不裹 bwrap）', async () => {
    const rigS = rig({ env: { STRATIX_SANDBOX_RO: '0' } });
    await rigS.wake(plan('task_a'), TICKET);

    const spawn = rigS.spawns[0];
    expect(spawn.command).toBe('openclaw');
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigS.dataDir, 'task_a'), model: 'mini' })
    );
  });

  test('取值不合法 ⇒ 告警一行 + 按关处理（不裹 bwrap）', async () => {
    const rigS = rig({ env: { STRATIX_SANDBOX_RO: 'yes' } });
    await rigS.wake(plan('task_a'), TICKET);

    expect(rigS.spawns[0].command).toBe('openclaw');
    expect(rigS.logLines.some((line) => line.includes('STRATIX_SANDBOX_RO'))).toBe(true);
  });
});

// ============================================================================
// 会话复用（SAC E14 池级 + E16 链级 · STRATIX_SESSION_REUSE，E16 起缺省 on）
// ============================================================================

/**
 * exec 信封（pretty JSON、缩进 2、每键一行）的夹具行：writeOut 逐行喂给假句柄。
 * 键序照上游 `writeRuntimeJson` 的拼装次序（payloads → sessionId），sessionId 在尾部 ——
 * adapter 的「最后一次匹配」规则靠这个键序认顶层键。
 */
function envelopeLines(sessionId: string, final = '做完了'): readonly string[] {
  return [
    '{',
    '  "ok": true,',
    '  "status": "ok",',
    `  "final": ${JSON.stringify(final)},`,
    '  "payloads": [],',
    `  "sessionId": ${JSON.stringify(sessionId)}`,
    '}',
  ];
}

describe('真唤醒 adapter：会话复用开关解析（SAC E14/E16 · parseSessionReuseSwitch）', () => {
  // E16 合同：缺省从 off 翻转为 on（语义升级为「池级 + 链级」完整口径）；显式 `=0` 仍是全链路冷启动。
  test('没设 / 空串 ⇒ 开（E16 起缺省 on，无告警）；`1` ⇒ 开；`0` ⇒ 关', () => {
    expect(parseSessionReuseSwitch(undefined)).toEqual({ enabled: true });
    expect(parseSessionReuseSwitch('')).toEqual({ enabled: true });
    expect(parseSessionReuseSwitch('   ')).toEqual({ enabled: true });
    expect(parseSessionReuseSwitch('0')).toEqual({ enabled: false });
    expect(parseSessionReuseSwitch('1')).toEqual({ enabled: true });
    expect(parseSessionReuseSwitch(' 1 ')).toEqual({ enabled: true });
  });

  test('写歪值 ⇒ 关 + 告警文案带环境变量名（同 SandboxRoSwitch 口径）', () => {
    const parsed = parseSessionReuseSwitch('yes');
    expect(parsed.enabled).toBe(false);
    expect(parsed.error).toContain('STRATIX_SESSION_REUSE');
  });
});

describe('真唤醒 adapter：会话复用接线（SAC E14）', () => {
  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** 开关 on 的 rig（沙箱照旧钉关，盯的是 exec 形态 argv）。 */
  function reuseRig(
    patch: { readonly onProcessExit?: (info: WakeProcessExitInfo) => void | Promise<void> } = {}
  ): Rig {
    return rig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '1' }, ...patch });
  }

  const DECISION_LOG_PREFIX = '[wake-adapter] 会话复用决策';
  const decisionLogs = (lines: readonly string[]): string[] =>
    lines.filter((line) => line.startsWith(DECISION_LOG_PREFIX));

  test('开关 off（显式 =0）⇒ 快照：argv 与 E16 之前的 exec 形态逐字节一致，且一条决策日志都没有', async () => {
    const rigO = rig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '0' } });
    await rigO.wake(plan('task_a'), TICKET);
    const spawn = rigO.spawns[0];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigO.dataDir, 'task_a'), model: 'mini' })
    );
    expect(decisionLogs(rigO.logLines)).toEqual([]);
  });

  test('缺省 on（没设 STRATIX_SESSION_REUSE）⇒ 池级决策照跑：无登记判 cold（E14 行为成为缺省）', async () => {
    const rigD = rig({ env: { STRATIX_SANDBOX_RO: '0' } });
    await rigD.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigD.logLines)).toHaveLength(1);
    expect(decisionLogs(rigD.logLines)[0]).toContain('= cold');
  });

  test('开关取值写歪 ⇒ 告警一行 + 按关处理（无决策日志）', async () => {
    const rigW = rig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: 'on' } });
    await rigW.wake(plan('task_a'), TICKET);
    expect(rigW.logLines.some((line) => line.includes('STRATIX_SESSION_REUSE'))).toBe(true);
    expect(decisionLogs(rigW.logLines)).toEqual([]);
  });

  test('开关 on + 无登记 ⇒ 判 cold、冷启动形态起（argv 不带任何会话旗标）', async () => {
    const rigC = reuseRig();
    await rigC.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigC.logLines)).toHaveLength(1);
    expect(decisionLogs(rigC.logLines)[0]).toContain('= cold');
    const spawn = rigC.spawns[0];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigC.dataDir, 'task_a'), model: 'mini' })
    );
    expect(spawn.args.some((arg) => arg.includes('--session-id') || arg.includes('--resume'))).toBe(false);
  });

  test('开关 on + 上一单干净完结带信封 ⇒ 登记在，下一单判 reuse；reuse 决策按冷启动形态起（明说降级）、登记保留', async () => {
    const rigR = reuseRig();
    // 第一单：cold 起跑，跑完写信封（带 sessionId）、窗口内干净退出 ⇒ 登记落上。
    const first = rigR.wake(plan('task_a'), TICKET);
    await untilSpawns(rigR.spawns, 1);
    for (const line of envelopeLines('sess-e14-1', '第一单产出')) rigR.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigR.spawns[0].handle.exitWith(0);
    await first;
    expect(decisionLogs(rigR.logLines)[0]).toContain('= cold');
    // 第二单：判 reuse —— argv 仍是 exec 形态（无 --session-id / --resume），日志写明降级。
    const second = rigR.wake(plan('task_a'), TICKET);
    await untilSpawns(rigR.spawns, 2);
    const reuseLog = decisionLogs(rigR.logLines)[1];
    expect(reuseLog).toContain('= reuse');
    expect(reuseLog).toContain('sess-e14-1');
    expect(reuseLog).toContain('冷启动形态');
    const spawn = rigR.spawns[1];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigR.dataDir, 'task_a'), model: 'mini' })
    );
    expect(spawn.args.some((arg) => arg.includes('--session-id') || arg.includes('--resume'))).toBe(false);
    // 第二单也干净完结（新信封、新 sessionId）⇒ 登记续上最新会话。
    for (const line of envelopeLines('sess-e14-2', '第二单产出')) rigR.spawns[1].handle.writeOut(line);
    await sleep(5);
    rigR.spawns[1].handle.exitWith(0);
    await second;
    // 第三单仍判 reuse 且带新 id（lineage 跟着最新会话走）。
    await rigR.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigR.logLines)).toHaveLength(3);
    expect(decisionLogs(rigR.logLines)[2]).toContain('= reuse');
    expect(decisionLogs(rigR.logLines)[2]).toContain('sess-e14-2');
  });

  test('开关 on + 异常退出（exit 非 0）⇒ 登记被抹，下一单 cold（FIX4b 路径，SPEC 交付二）', async () => {
    const rigX = reuseRig();
    // 第一单登记上（干净完结 + 信封）。
    const first = rigX.wake(plan('task_a'), TICKET);
    await untilSpawns(rigX.spawns, 1);
    for (const line of envelopeLines('sess-e14-x')) rigX.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigX.spawns[0].handle.exitWith(0);
    await first;
    // 第二单判 reuse；跑过启动窗口后被杀（exit 3，窗口内非 0 退出是泵的重试路、不走登记结算）。
    const second = rigX.wake(plan('task_a'), TICKET);
    await untilSpawns(rigX.spawns, 2);
    expect(decisionLogs(rigX.logLines)[1]).toContain('= reuse');
    await second;
    for (const line of envelopeLines('sess-e14-x2')) rigX.spawns[1].handle.writeOut(line);
    await sleep(5);
    rigX.spawns[1].handle.exitWith(3);
    // 第三单：登记已抹 ⇒ cold（即便第二单 stdout 里带着信封 —— 异常退出不给凭证留情面）。
    await rigX.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigX.logLines)[2]).toContain('= cold');
  });

  test('开关 on + 干净退出但取不到会话凭证（stdout 没有信封）⇒ 不登记，下一单 cold（取不到不报错）', async () => {
    const rigN = reuseRig();
    const first = rigN.wake(plan('task_a'), TICKET);
    await untilSpawns(rigN.spawns, 1);
    rigN.spawns[0].handle.writeOut('普通文本输出，不是信封');
    await sleep(5);
    rigN.spawns[0].handle.exitWith(0);
    await first;
    await rigN.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigN.logLines)[1]).toContain('= cold');
  });

  test('开关 on + 已完结满 8 个任务 ⇒ 判 fork（task-cap）并重置登记，下一单 cold', async () => {
    const rigF = reuseRig();
    // 连续 8 单干净完结（每单信封 + exit 0）⇒ tasksDone 攒到 8。
    for (let i = 1; i <= 8; i += 1) {
      const pending = rigF.wake(plan('task_a'), TICKET);
      await untilSpawns(rigF.spawns, i);
      for (const line of envelopeLines(`sess-e14-${i}`, `第 ${i} 单产出`)) rigF.spawns[i - 1].handle.writeOut(line);
      await sleep(5);
      rigF.spawns[i - 1].handle.exitWith(0);
      await pending;
    }
    expect(rigF.spawns).toHaveLength(8);
    // 第 9 单：tail 没涨（brief 只有 ~300 字）但任务数到点 ⇒ fork(task-cap)，旧登记当场重置。
    const ninth = rigF.wake(plan('task_a'), TICKET);
    await untilSpawns(rigF.spawns, 9);
    expect(decisionLogs(rigF.logLines)).toHaveLength(9);
    expect(decisionLogs(rigF.logLines)[8]).toContain('= fork（task-cap）');
    // fork 那单异常退出（不登记任何新东西）⇒ 登记保持空。
    await ninth;
    rigF.spawns[8].handle.exitWith(1);
    // 第 10 单：登记已重置 ⇒ cold（从零攒起）。
    await rigF.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigF.logLines)).toHaveLength(10);
    expect(decisionLogs(rigF.logLines)[9]).toContain('= cold');
  });

  test('开关 off ⇒ 登记完全不维护：跑完带信封退出也不产生任何决策日志', async () => {
    const rigD = rig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '0' } });
    const first = rigD.wake(plan('task_a'), TICKET);
    await untilSpawns(rigD.spawns, 1);
    for (const line of envelopeLines('sess-e14-off')) rigD.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigD.spawns[0].handle.exitWith(0);
    await first;
    await rigD.wake(plan('task_a'), TICKET);
    expect(decisionLogs(rigD.logLines)).toEqual([]);
  });
});

// ============================================================================
// 工作链衔接（SAC E16 · 链判定 / RETAINED 池 TTL / 判定位与结算位的分工）
// ============================================================================

describe('真唤醒 adapter：工作链衔接（SAC E16）', () => {
  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** task_a 的 spec.text（rig 任务夹具的落库格式）⇒ 思路指纹的输入（同 adapter 的口径）。 */
  const TASK_A_TEXT = '# 给网关补错误码\n\n正文';

  /** 链记录夹具：taskId 固定 task_a，指纹按夹具文本现算。 */
  function linkOf(patch: Partial<TaskLinkRecord> = {}): TaskLinkRecord {
    return {
      linkId: 'lnk_e16_a',
      taskId: 'task_a',
      approachFingerprint: approachFingerprintOf(TASK_A_TEXT),
      sessionId: 'sess-e16-1',
      scoreHistory: [],
      rounds: 2,
      state: 'open',
      createdAt: 1_000,
      ...patch,
    };
  }

  /** 链接线 rig：链三口（读 / 写 / 分数）+ 可拨时钟（TTL 与 closedAt / createdAt 的确定性断言用）。 */
  function chainRig(
    patch: {
      readonly env?: Readonly<Record<string, string | undefined>>;
      readonly retainTtlMs?: number;
      readonly killRounds?: number;
    } = {}
  ): Rig & {
    readonly links: Map<string, TaskLinkRecord>;
    readonly linkWrites: { taskId: string; link: TaskLinkRecord }[];
    readonly scores: Map<string, { score: number; at: number }>;
    readonly advanceClock: (delta: number) => void;
  } {
    const dataDir = tempDir();
    rigRoots.push(dataDir);
    const { spawns, factory } = fakeFactory();
    const tasks = new Map<string, CharacterTask>([['task_a', task('task_a', '给网关补错误码')]]);
    const links = new Map<string, TaskLinkRecord>();
    const linkWrites: { taskId: string; link: TaskLinkRecord }[] = [];
    const scores = new Map<string, { score: number; at: number }>();
    const clock = { now: 1_000_000 };
    const logLines: string[] = [];
    const wake = createWakeAdapter({
      dataDir,
      factory,
      getTask: (taskId) => tasks.get(taskId),
      startupConfirmMs: WINDOW_MS,
      logger: (line) => logLines.push(line),
      env: patch.env ?? { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '1' },
      getTaskLink: (taskId) => links.get(taskId),
      setTaskLink: (taskId, link) => {
        linkWrites.push({ taskId, link });
        links.set(taskId, link);
      },
      readTaskScore: (taskId) => scores.get(taskId) ?? null,
      now: () => clock.now,
      ...(patch.retainTtlMs !== undefined ? { retainTtlMs: patch.retainTtlMs } : {}),
      ...(patch.killRounds !== undefined ? { killRounds: patch.killRounds } : {}),
    });
    return {
      dataDir,
      spawns,
      wake,
      logLines,
      tasks,
      links,
      linkWrites,
      scores,
      advanceClock: (delta) => {
        clock.now += delta;
      },
    };
  }

  const CHAIN_LOG_PREFIX = '[wake-adapter] 链判定';
  const chainLogs = (lines: readonly string[]): string[] =>
    lines.filter((line) => line.startsWith(CHAIN_LOG_PREFIX));

  /** 跑完一单（写信封 + 窗口内干净退出）并等 wake 返回 —— 结算位的触发路径。 */
  async function settleClean(
    r: Rig,
    index: number,
    sessionId: string,
    pending: Promise<unknown>
  ): Promise<void> {
    for (const line of envelopeLines(sessionId, `第 ${index} 单产出`)) {
      r.spawns[index - 1].handle.writeOut(line);
    }
    await sleep(5);
    r.spawns[index - 1].handle.exitWith(0);
    await pending;
  }

  test('continue：链接管（池级决策不跑），exec 无续接旗标按冷启动形态起（日志明说）；结算推进轮数', async () => {
    const rigC = chainRig();
    rigC.links.set('task_a', linkOf({ scoreHistory: [40, 61], rounds: 2 }));
    const pending = rigC.wake(plan('task_a'), TICKET);
    await untilSpawns(rigC.spawns, 1);
    // 链判定日志：continue + 会话 id + 降级说明（明说，不静默）；池级决策日志不出现（链接管）。
    const chainLog = chainLogs(rigC.logLines)[0];
    expect(chainLog).toContain('= continue');
    expect(chainLog).toContain('sess-e16-1');
    expect(chainLog).toContain('exec 通道无续接旗标');
    expect(rigC.logLines.some((line) => line.includes('会话复用决策'))).toBe(false);
    // argv：exec 形态原样（不带任何会话旗标 —— 降级是明说的，不是往 argv 里塞旗标）。
    const spawn = rigC.spawns[0];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigC.dataDir, 'task_a'), model: 'mini' })
    );
    expect(spawn.args.some((arg) => arg.includes('--session-id') || arg.includes('--resume'))).toBe(false);
    // 判定位没有写（continue 不关链也不开链）。
    expect(rigC.linkWrites).toEqual([]);
    // 干净完结 ⇒ 结算位推进：轮数 +1（rounds = 已结算轮数）、凭证已绑不动、无分数信号不加史。
    await settleClean(rigC, 1, 'sess-e16-2', pending);
    expect(rigC.linkWrites).toHaveLength(1);
    expect(rigC.linkWrites[0].link).toMatchObject({
      linkId: 'lnk_e16_a',
      rounds: 3,
      sessionId: 'sess-e16-1',
      scoreHistory: [40, 61],
      state: 'open',
    });
  });

  test('reapproach(stalled)：判定位关链一笔写（stalled + closedAt），本单冷启动；结算位开新链（第 1 轮、凭证当场绑定）', async () => {
    const rigR = chainRig();
    rigR.links.set('task_a', linkOf({ scoreHistory: [40, 61, 60], rounds: 3 }));
    rigR.scores.set('task_a', { score: 59, at: 900 });
    const pending = rigR.wake(plan('task_a'), TICKET);
    await untilSpawns(rigR.spawns, 1);
    // 判定日志：stalled + 关哪条链；池级决策不跑（链接管）。
    const chainLog = chainLogs(rigR.logLines)[0];
    expect(chainLog).toContain('= reapproach(stalled)');
    expect(chainLog).toContain('lnk_e16_a');
    expect(rigR.logLines.some((line) => line.includes('会话复用决策'))).toBe(false);
    // 判定位唯一一笔写：旧链关成 stalled，closedAt = 判定时钟（重派重判时旧链已关 ⇒ 落 fresh，天然幂等）。
    expect(rigR.linkWrites).toHaveLength(1);
    expect(rigR.linkWrites[0].link).toMatchObject({ linkId: 'lnk_e16_a', state: 'stalled', closedAt: 1_000_000 });
    // argv 照旧 exec 形态（reapproach 也是冷启动形态落地）。
    const spawn = rigR.spawns[0];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigR.dataDir, 'task_a'), model: 'mini' })
    );
    // 干净完结 ⇒ 结算位开新链：新 linkId、第 1 轮、凭证当场绑定、指纹沿用本单判定。
    await settleClean(rigR, 1, 'sess-e16-new', pending);
    expect(rigR.linkWrites).toHaveLength(2);
    expect(rigR.linkWrites[1].link.linkId).not.toBe('lnk_e16_a');
    expect(rigR.linkWrites[1].link).toMatchObject({
      taskId: 'task_a',
      approachFingerprint: approachFingerprintOf(TASK_A_TEXT),
      sessionId: 'sess-e16-new',
      rounds: 1,
      scoreHistory: [],
      state: 'open',
      createdAt: 1_000_000,
    });
  });

  test('RETAINED 池 TTL：期内 reuse、超时销毁后 cold（RETAIN_TTL_MS + 时钟注入）', async () => {
    // 不接链三口的 rig：链层让位（judgeLink null），池级决策每一单都跑 —— TTL 的效果在池级读数上看得见。
    const clock = { now: 1_000_000 };
    const rigT = rig({
      env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '1' },
      retainTtlMs: 500,
      now: () => clock.now,
    });
    // 第一单：cold 起跑、干净完结 ⇒ 登记上（lastDeliveredAt = 当前时钟）。
    const first = rigT.wake(plan('task_a'), TICKET);
    await untilSpawns(rigT.spawns, 1);
    expect(rigT.logLines.filter((line) => line.includes('= cold'))).toHaveLength(1);
    await settleClean(rigT, 1, 'sess-ttl-1', first);
    // 第二单（时钟没动，距上次交付 0ms < TTL）：reuse。
    const second = rigT.wake(plan('task_a'), TICKET);
    await untilSpawns(rigT.spawns, 2);
    expect(rigT.logLines.filter((line) => line.includes('= reuse'))).toHaveLength(1);
    await settleClean(rigT, 2, 'sess-ttl-2', second);
    // 拨时钟 +501（> TTL 500）：第三单判定前的清扫销毁登记 ⇒ cold + 销毁日志。
    clock.now += 501;
    const third = rigT.wake(plan('task_a'), TICKET);
    await untilSpawns(rigT.spawns, 3);
    expect(rigT.logLines.some((line) => line.includes('RETAINED 会话登记过期销毁'))).toBe(true);
    expect(rigT.logLines.filter((line) => line.includes('= cold'))).toHaveLength(2);
    await third;
  });

  test('开关 off（显式 =0）：链层整体让位 —— 无链判定 / 无关链写 / 池级也不跑，argv 与旧版逐字节一致', async () => {
    const rigO = chainRig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '0' } });
    // 塞一个「开着必杀」的链 + 分数信号：off 时一个字都不许动（合同红线，快照钉住）。
    rigO.links.set('task_a', linkOf({ scoreHistory: [40, 61, 60], rounds: 3 }));
    rigO.scores.set('task_a', { score: 59, at: 900 });
    const pending = rigO.wake(plan('task_a'), TICKET);
    await untilSpawns(rigO.spawns, 1);
    expect(chainLogs(rigO.logLines)).toEqual([]);
    expect(rigO.logLines.some((line) => line.includes('会话复用决策'))).toBe(false);
    expect(rigO.linkWrites).toEqual([]);
    const untouched = rigO.links.get('task_a');
    expect(untouched?.state).toBe('open');
    expect(untouched?.rounds).toBe(3);
    expect(untouched?.closedAt).toBeUndefined();
    const spawn = rigO.spawns[0];
    const prompt = spawn.args[spawn.args.length - 1];
    expect(spawn.args).toEqual(
      buildOpenclawExecArgs(prompt, { cwd: taskWorktreePath(rigO.dataDir, 'task_a'), model: 'mini' })
    );
    await pending;
  });
});
