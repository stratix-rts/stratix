/**
 * 单测：**停机事故件（shutdown incident）** —— SIGKILL 后下次启动落事故件
 *   （@since task_1798511292814_76 · mission_1798499712985_69 SPEC P0）。
 *
 * 钉的是三组验收（**穿真实装配层**：真 `bootStratixService` + 真 SQLite 库 + 真文件落盘）：
 *   1. **正常 stop ⇒ 不产生事故件** —— 优雅退出落「正常停机记录」⇒ 下次开机认得出上次不是被杀的；
 *   2. **kill -9 后重启 ⇒ 产生事故件且含在办任务清单** —— 真拉一个子进程跑生产同款心跳节点，
 *      真 SIGKILL 它，再真 boot 一次 ⇒ 事故件落盘且带着上次那条在办任务；
 *   3. **心跳窗口可配** —— 配置真的落到心跳文件里，且心跳按配置的间隔真的在走。
 *
 * 夹具：
 *   - 真库：`initializeDatabase` + 真 `character_tasks` 表（`ensureCharacterTasksTable`）；
 *   - 真装配：`bootStratixService({ store, db, dataDir, detectAgents: false })`；
 *   - 被杀的那个进程：`__tests__/fixtures/shutdown-incident-heartbeat-child.ts`（生产同款节点）。
 *
 * 禁止事项：
 *   1. mock 掉 boot / 事故件节点 / 落盘 IO —— 验的就是这条链；
 *   2. 在测试进程里手写心跳文件冒充「被杀现场」—— 那样验不到判据的真形状；
 *   3. 不调真 CLI（心跳节点不碰执行环）。
 */

import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  upsertTask,
} from '../../../app/services/persistence/task-record-dao';
import {
  listShutdownIncidents,
  readHeartbeat,
  writeShutdownIncident,
} from '../../../app/services/shutdown-incident-node';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import { createShutdownIncidentNode } from '../shutdown-incident';
import { resolveShutdownIncidentConfig } from '../shutdown-incident-config';

const noopLogger = (): void => undefined;
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const CHILD_FIXTURE = path.join(__dirname, 'fixtures', 'shutdown-incident-heartbeat-child.ts');
const HEARTBEAT_FILE = 'gateway-heartbeat.json';
const CLEAN_SHUTDOWN_FILE = 'gateway-clean-shutdown.json';
const INCIDENT_DIR = 'shutdown-incidents';

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what: string, predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${what}`);
    await delay(20);
  }
}

describe('停机事故件：SIGKILL 后下次启动落事故件（心跳 + 开机对账）', () => {
  /** 套件级：真数据目录（真库 + 真心跳 / 停机记录 / 事故件都落这儿，与生产同源）。 */
  let root: string;
  let db: SqliteDatabaseLike;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-shutdown-incident-'));
    const database = await initializeDatabase({ dataDir: root });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetBus();
    // 每个用例从「从没跑过」的状态起步（清掉上一次用例留下的心跳 / 停机记录 / 事故件）。
    fs.rmSync(path.join(root, HEARTBEAT_FILE), { force: true });
    fs.rmSync(path.join(root, CLEAN_SHUTDOWN_FILE), { force: true });
    fs.rmSync(path.join(root, INCIDENT_DIR), { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  it('第一组：正常 stop ⇒ 不产生事故件（正常停机记录已落 ⇒ 下次开机认得出上次不是被杀的）', () => {
    const first = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
    });
    // 首次开机：没有上次心跳 ⇒ 不是事故。
    expect(first.shutdownIncident!.lastIncident()).toBeNull();
    first.stop();

    // 正常停机记录已落盘（与本次心跳同一个 runId ⇒ 可配对）。
    expect(fs.existsSync(path.join(root, CLEAN_SHUTDOWN_FILE))).toBe(true);
    expect(fs.existsSync(path.join(root, INCIDENT_DIR))).toBe(false);

    // 第二次开机：上次有配对的正常停机记录 ⇒ 仍不是事故。
    const second = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
    });
    expect(second.shutdownIncident!.lastIncident()).toBeNull();
    expect(listShutdownIncidents(root)).toEqual([]);
    second.stop();
  });

  it('第二组：kill -9 后重启 ⇒ 产生事故件且含在办任务清单', async () => {
    const taskId = 'task-shutdown-incident-running';
    upsertTask(db, {
      id: taskId,
      characterId: 'ch-shutdown-incident',
      prompt: '跑到一半被 SIGKILL',
      status: 'running',
      output: '',
      createdAt: 1_700_000_000_000,
      startedAt: 1_700_000_000_000,
      endedAt: null,
    });

    // —— 上一次运行：真子进程 + 真心跳节点 ——
    const child = spawn(process.execPath, ['--import', 'tsx', CHILD_FIXTURE, root], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let childOut = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      childOut += chunk;
    });
    let childErr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      childErr += chunk;
    });
    const exited = new Promise<void>((resolve) => {
      child.on('exit', () => resolve());
    });
    try {
      await waitFor(
        `子进程心跳落盘（stdout=${childOut} stderr=${childErr}）`,
        () => childOut.includes('heartbeat-ready') && fs.existsSync(path.join(root, HEARTBEAT_FILE)),
      );
      // 真杀（SIGKILL ⇒ 抓不到信号 ⇒ 事故件里信号只能是「未知」）。
      child.kill('SIGKILL');
      await exited;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }

    // —— 重启：真装配层（真 boot + 真库）——
    const booted = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
    });
    const incident = booted.shutdownIncident!.lastIncident();
    expect(incident).not.toBeNull();
    expect(incident!.signal).toBe('unknown');
    expect(incident!.signalText).toBe('信号未知');
    expect(incident!.previousRunId).not.toBeNull();
    expect(incident!.lastHeartbeatAt).toBeGreaterThan(0);
    expect(incident!.heartbeatAgeMs).toBeGreaterThanOrEqual(0);
    expect(incident!.stale).toBe(true);

    // 在办任务清单：那次被杀时还在跑的那条任务在里面。
    const inFlight = incident!.inFlightTasks.find((task) => task.taskId === taskId);
    expect(inFlight).toBeDefined();
    expect(inFlight!.status).toBe('running');
    expect(inFlight!.characterId).toBe('ch-shutdown-incident');

    // 事故件真的落了盘（只读查询口读得到）。
    const onDisk = listShutdownIncidents(root);
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0].incidentId).toBe(incident!.incidentId);
    expect(onDisk[0].inFlightTasks.map((task) => task.taskId)).toContain(taskId);

    booted.stop();
  });

  it('第三组：心跳窗口可配（配置真的落到心跳文件里，且心跳按配置的间隔真的在走）', async () => {
    const booted = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
      shutdownIncident: { heartbeatIntervalMs: 50 },
    });

    const first = readHeartbeat(root);
    expect(first).not.toBeNull();
    expect(first!.windowMs).toBe(50);
    expect(first!.runId).toBeTruthy();

    // 拍真的在走：50ms 的窗口 ⇒ 等一拍多，心跳时刻必须前进。
    await delay(200);
    const second = readHeartbeat(root);
    expect(second).not.toBeNull();
    expect(second!.runId).toBe(first!.runId);
    expect(second!.updatedAt).toBeGreaterThan(first!.updatedAt);

    booted.stop();

    // 缺省窗口：30 秒一拍（配置面缺省 ⇒ 走内置缺省，不是 0 也不是 50）。
    const fallback = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
    });
    expect(readHeartbeat(root)!.windowMs).toBe(30_000);
    fallback.stop();
  });

  it('附：总开关关掉 ⇒ 不装这个面（不留心跳 / 不落事故件）', () => {
    const booted = bootStratixService({
      store: createStore(),
      db,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
      shutdownIncident: { enabled: false },
    });
    expect(booted.shutdownIncident).toBeNull();
    expect(fs.existsSync(path.join(root, HEARTBEAT_FILE))).toBe(false);
    booted.stop();
  });

  it('附：心跳写失败 ⇒ 节点起得来（观测面不拖垮启动 / 停机）', () => {
    // 数据目录指向一个**文件**（不是目录）⇒ 心跳写必然失败（ENOTDIR）。
    const blocked = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-shutdown-incident-blocked-'));
    const notADir = path.join(blocked, 'not-a-dir');
    fs.writeFileSync(notADir, 'x');
    const node = createShutdownIncidentNode({
      dataDir: path.join(notADir, 'sub'),
      heartbeatIntervalMs: 50,
    });
    expect(() => node.start()).not.toThrow();
    expect(node.lastIncident()).toBeNull();
    expect(node.listIncidents()).toEqual([]);
    expect(() => node.stop()).not.toThrow();
    fs.rmSync(blocked, { recursive: true, force: true });
  });

  it('附：配置接线 —— 显式入参优先于环境变量；认不出来的环境变量值按「没配」处理', () => {
    // 环境变量后备：心跳窗口 / 过期阈值 / 总开关都认。
    expect(
      resolveShutdownIncidentConfig({
        env: {
          STRATIX_HEARTBEAT_INTERVAL_MS: '1500',
          STRATIX_SHUTDOWN_STALE_AFTER_MS: '4500',
          STRATIX_SHUTDOWN_INCIDENT: '0',
        },
      }),
    ).toEqual({ enabled: false, heartbeatIntervalMs: 1500, staleAfterMs: 4500 });

    // 显式入参优先。
    expect(
      resolveShutdownIncidentConfig({
        config: { heartbeatIntervalMs: 250 },
        env: { STRATIX_HEARTBEAT_INTERVAL_MS: '1500' },
      }),
    ).toEqual({ heartbeatIntervalMs: 250 });

    // 认不出来的值 ⇒ 不配置（保守）+ 留一条告警。
    const warnings: string[] = [];
    expect(
      resolveShutdownIncidentConfig({
        env: { STRATIX_HEARTBEAT_INTERVAL_MS: '不是数字' },
        logger: (line) => warnings.push(line),
      }),
    ).toBeUndefined();
    expect(warnings.length).toBe(1);

    // 一个键都没有 ⇒ undefined（组合根不传 ⇒ boot 走缺省）。
    expect(resolveShutdownIncidentConfig({ env: {} })).toBeUndefined();
  });

  it('附：只读查询入口 —— CLI 能把事故件读出来（服务没起来也能查）', async () => {
    const incidentId = 'cli-incident-1';
    writeShutdownIncident(root, {
      kind: 'shutdown-incident',
      incidentId,
      detectedAt: 1_700_000_000_000,
      previousRunId: 'run-prev',
      previousPid: 4242,
      previousStartedAt: 1_699_999_000_000,
      lastHeartbeatAt: 1_699_999_900_000,
      heartbeatAgeMs: 100_000,
      heartbeatWindowMs: 30_000,
      stale: true,
      signal: 'unknown',
      signalText: '信号未知',
      reason: '上次运行非正常退出（信号未知）',
      inFlightTasks: [
        {
          taskId: 'task-cli-inflight',
          status: 'running',
          characterId: 'ch-cli',
          missionId: null,
          instanceId: null,
          source: null,
          driver: null,
          createdAt: 1_699_999_950_000,
          startedAt: 1_699_999_960_000,
        },
      ],
    });

    // --no-warnings：DEP0205 治理（mission_1798562276198_19）—— tsx loader 在 node 23 下的
    //   `module.register()` 弃用警告会写进子进程 stderr，而本用例断言钉的是「stderr 为空」
    //   ⇒ 顺序跑（--runInBand / 受限 CI）就假红。与 backend-face 三处同款口径：夹具侧滤噪。
    const cli = spawn(
      process.execPath,
      [
        '--no-warnings',
        '--import',
        'tsx',
        path.join(REPO_ROOT, 'src', 'app', 'services', 'shutdown-incident-cli.ts'),
        '--data-dir',
        root,
        '--json',
      ],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    cli.stdout?.setEncoding('utf8');
    cli.stdout?.on('data', (chunk: string) => {
      out += chunk;
    });
    cli.stderr?.setEncoding('utf8');
    cli.stderr?.on('data', (chunk: string) => {
      err += chunk;
    });
    const code = await new Promise<number | null>((resolve) => {
      cli.on('exit', (status) => resolve(status));
    });

    expect(err).toBe('');
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { dataDir: string; incidents: Array<{ incidentId: string; inFlightTasks: Array<{ taskId: string }> }> };
    expect(parsed.dataDir).toBe(root);
    expect(parsed.incidents).toHaveLength(1);
    expect(parsed.incidents[0].incidentId).toBe(incidentId);
    expect(parsed.incidents[0].inFlightTasks[0].taskId).toBe('task-cli-inflight');
  });
});
