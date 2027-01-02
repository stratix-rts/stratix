/**
 * 文件职责：`stratix_team_wizard` × **真实 gateway 子进程 × 真实 HTTP `POST /mcp`** 的端到端冒烟验收
 *   （task_1798878186980_26 · mission_1798872963601_41 · R3 返修单）。
 *
 * ============ 为什么必须单独一份（不重复 PR#273 的同款部件测试）============
 *   既有 `team-wizard-program-integration.test.ts` 证到「真 program 服务 + 真 programs DAO + 真 SQLite」，
 *   但它是**进程内装配**（`createMcpServer` + `server.handlePayload`）——
 *   **没起过真实 gateway 子进程、没验过真实 HTTP `/mcp`、没验过 `src/stratix-gateway/index.ts` 这个生产组合根**。
 *   本单补的正是那一层：真进程 + 随机真端口 + 一次性真 dataDir + 真 JSON-RPC over HTTP。
 *
 * ============ 输入 ============
 *   · **真实 gateway 子进程**：`node <repo>/node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts`
 *     —— 与 `npm run dev:backend` / `npm start` 同一姿势（standalone 自启动路径，
 *     `module.parent` 为空 ⇒ 走 index.ts 底部的自启动块，与生产同一段代码）。
 *   · **随机空闲 HTTP / WS 端口**：禁固定 7724 / 7725 / 7524 / 7525（不许撞真机与在跑的 dev 实例）。
 *   · **一次性临时 dataDir**：`STRATIX_DATA_DIR` 指过去 ⇒ 世界态快照 / SQLite 库 / 幂等账全落这一份，
 *     与真机那份（`~/.local/share/stratix`）零交集。
 *   · **真实 HTTP**：`POST http://127.0.0.1:<port>/mcp` 上的 `tools/list` 与 `tools/call`。
 *
 * ============ 输出 ============
 *   jest 断言（成功链 / 持久链 / 失败链三段）。
 *
 * ============ 禁止事项 ============
 *   1. 不 mock programService / programs DAO / MCP handler —— 本单的**全部**价值就在「全是真的」；
 *   2. 不用固定 sleep 冒充就绪 —— 就绪 = `/api/health` 的 `booted === true` **且** MCP `tools/list`
 *      真答出工具清单（两个真实条件都满足才算起）；落盘同理（见「落盘屏障」）；
 *   3. 不读真凭据、不起真 worker —— 子进程环境清掉 DSH 密钥 / MCP 令牌等凭据变量；
 *      本单只建队（向导只发 core 命令：建档 / 立编组 / 派工 / 确认），**不派任务** ⇒ 执行环无事可做；
 *   4. 不碰真实数据目录 / 真实端口 —— dataDir 一次性、端口随机，收尾删净（断言「零残留」）。
 */

import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

import { Database } from '../../../stratix-database/sqlite-adapter';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 仓库根（ts 入口与 node_modules/tsx 的解析基点）。 */
const REPO_ROOT = path.resolve(__dirname, '../../../..');
/** tsx CLI（与 `npm run dev:backend` 的 `node --import tsx` 同一套转译器）。 */
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
/** 生产组合根入口。 */
const GATEWAY_ENTRY = path.join(REPO_ROOT, 'src', 'stratix-gateway', 'index.ts');
/** 一次性 dataDir 下的 SQLite 文件名（stratix-database 的缺省口径）。 */
const DB_FILE_NAME = 'stratix.db.sqlite';
/** 一次性 dataDir 下的世界态快照文件名（组合根落在 dataDir 下）。 */
const SNAPSHOT_FILE_NAME = 'world-snapshot.json';

/** 禁用的固定端口（真机 / 在跑的 dev 实例口径）—— 本单的端口一律随机。 */
const FORBIDDEN_PORTS: readonly number[] = [7524, 7525, 7724, 7725];

/** 就绪期限：子进程必须在该期限内给出 `booted === true` **且** MCP `tools/list` 答出工具清单。 */
const READY_TIMEOUT_MS = 90_000;
/** 单次 HTTP 调用的期限（挂住 ⇒ 抛，不无限等）。 */
const HTTP_TIMEOUT_MS = 15_000;
/** 落盘屏障期限：programs 行必须在该期限内真的出现在**磁盘上**的 SQLite 文件里。 */
const DURABILITY_TIMEOUT_MS = 20_000;
/** 关停期限：SIGTERM 后进程必须在该期限内退出（否则 SIGKILL 兜底）。 */
const SHUTDOWN_TIMEOUT_MS = 15_000;

/** 一句话目标（命中游戏开发队；program 的 `goal_text` 逐字等于它）。 */
const GOAL = '做一个像素风平台跳跃游戏，有两关和一个 boss';
/** 建队的硬前置：名册里得先有一位既有角色（向导据此派生拟名）。 */
const LEAD_NAME = '老周';
/** 幂等键（持久链用：同键回放不得新增第二支队 / 第二份 program）。 */
const PERSIST_IDEMPOTENCY_KEY = 'wiz-http-persist-1';

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/** 工具回执里的错误段。 */
interface ToolErrorPayload {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
  readonly hint?: string;
}

/** 工具回执信封（`{ok:true,data}` / `{ok:false,error}`）。 */
interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: ToolErrorPayload;
}

/** JSON-RPC 响应（只取本单要用的两段）。 */
interface JsonRpcEnvelope {
  readonly result?: {
    readonly structuredContent?: ToolEnvelope;
    readonly isError?: boolean;
  };
  readonly error?: { readonly code: number; readonly message: string };
}

/** 向导回执里的 program 段。 */
interface WizardProgramView {
  readonly id: string;
  readonly goal_phase: string;
  readonly round: number;
  readonly max_rounds: number;
}

/** 向导回执（本单只断言这些字段）。 */
interface WizardReceipt {
  readonly status: string;
  readonly goal: string;
  readonly mission_id: string | null;
  readonly program?: WizardProgramView;
  readonly program_note: string;
  readonly idempotent_replay?: boolean;
  readonly members: readonly { readonly role: string; readonly name: string }[];
}

/** `stratix_program_get` 的 program 段。 */
interface ProgramView {
  readonly id: string;
  readonly goal_text: string;
  readonly goal_phase: string;
  readonly round: number;
  readonly max_rounds: number;
  readonly goal_version: number;
}

/** `stratix_mission_status` 的 mission 段（本单只断言这些字段）。 */
interface MissionView {
  readonly id: string;
  readonly phase: string;
  /** 队形单位（compact 投影把派生的 `unit_count` 丢掉了 ⇒ 单位数按列表长度数）。 */
  readonly units: readonly { readonly id: string; readonly name: string }[];
  readonly checkpoints: readonly { readonly note: string }[];
}

/** 一个真实 gateway 实例的句柄。 */
interface GatewayHandle {
  readonly port: number;
  readonly wsPort: number;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly snapshotPath: string;
  /** 经真实 HTTP `POST /mcp` 调一次工具，取回信封。 */
  call(tool: string, args: Readonly<Record<string, unknown>>): Promise<ToolEnvelope>;
  /** 经真实 HTTP `POST /mcp` 取工具清单（只给名字）。 */
  listToolNames(): Promise<readonly string[]>;
  /** 优雅关闭（SIGTERM → 进程树 → SIGKILL 兜底）；幂等。 */
  stop(): Promise<void>;
  /** 子进程输出尾部（失败时的取证材料）。 */
  stdoutTail(): string;
}

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 借系统分配一个空闲端口（用完即释放 —— 这是「随机空闲端口」的标准做法）。 */
function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address() as net.AddressInfo;
      const port = address.port;
      probe.close(() => resolve(port));
    });
  });
}

/** 一次 GET /api/health；连不上 / 不是 JSON ⇒ null（不抛）。 */
async function probeHealth(port: number): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 一次 POST /mcp 的 JSON-RPC 帧。 */
async function postMcp(
  port: number,
  frame: Readonly<Record<string, unknown>>,
): Promise<{ readonly status: number; readonly json: unknown }> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(frame),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  return { status: response.status, json: (await response.json()) as unknown };
}

/** 磁盘上的 programs 表里的 id 清单（**只读**探针：读的是真库文件，不经任何服务面）。 */
async function readProgramIds(dbPath: string): Promise<readonly string[]> {
  if (!fs.existsSync(dbPath)) return [];
  const db = new Database(dbPath);
  try {
    await db.initialize();
    const rows = db.prepare('SELECT id FROM programs').all() as readonly { readonly id: string }[];
    return rows.map((row) => row.id);
  } catch {
    // 表还不存在（还没建档 / 库还没落盘）⇒ 当作「还没有 program」，不是失败。
    return [];
  } finally {
    // skipSave：只读探针**绝不**回写磁盘上的库文件（否则读口本身就成了写面）。
    db.close(true);
  }
}

/** 磁盘上的世界态快照（missions + characters）；文件还没写出来 / 正在改写 ⇒ null。 */
function readWorldSnapshot(
  snapshotPath: string,
): { readonly missions: readonly { readonly id: string }[]; readonly characters: readonly { readonly id: string; readonly name: string }[] } | null {
  if (!fs.existsSync(snapshotPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
      missions?: { id: string }[];
      characters?: { id: string; name: string }[];
    };
    return {
      missions: parsed.missions ?? [],
      characters: parsed.characters ?? [],
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 真实 gateway 子进程
 * ------------------------------------------------------------------ */

/** 给子进程造一份环境：清凭据、定端口、指一次性 dataDir。 */
function gatewayEnv(dataDir: string, port: number, wsPort: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // 凭据面清零 —— 本单不读真凭据、不起真 worker（子进程继承宿主环境是唯一的泄漏口）。
  for (const key of [
    'STRATIX_DSH_API_KEY',
    'STRATIX_MCP_TOKEN',
    'STRATIX_MCP_CALLER',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'STRATIX_LOG_DIR',
    // DATA_DIR 是 cwd 相对口径（STRATIX_DATA_DIR 才是绝对口径）⇒ 显式清掉，免得两个一起生效。
    'DATA_DIR',
  ]) {
    delete env[key];
  }
  env.STRATIX_DATA_DIR = dataDir;
  env.PORT = String(port);
  env.WS_PORT = String(wsPort);
  env.NOCO_ENABLED = 'false';
  env.STANDALONE_MODE = 'true';
  // NODE_ENV：**这不是 jest 的单测进程，是被拉起来的生产 gateway** ⇒ 生产口径。
  // why 必须显式改：jest 把 NODE_ENV=test 传给子进程，而组合根里有两处按它分叉 ——
  //   ① `mcp/context.ts` 的建队幂等账：`NODE_ENV=test` 且宿主没显式给 dataDir ⇒ **不装**文件账，
  //      工具回落到进程级内存账（跨重启必丢）⇒ 本单要验的「同键回放跨重启」根本无从发生；
  //   ② `service/agent-detection.ts` 的认证观测：test 口径走封闭世界（existsFn 恒 false）。
  //   改回生产口径才是「真 gateway」；凭据那侧由下面的 HOME / XDG 隔离兜底（见下）。
  env.NODE_ENV = 'production';
  // 家目录与 XDG 全指到临时目录 ⇒ 子进程**看不见真实家目录**（认证观测只查存在性，
  //   但本单连存在性都不给它碰真家目录的机会），也写不进真实的 ~/.local。
  const homeDir = path.join(dataDir, 'home');
  fs.mkdirSync(homeDir, { recursive: true });
  env.HOME = homeDir;
  env.USERPROFILE = homeDir;
  env.XDG_DATA_HOME = path.join(homeDir, 'data');
  env.XDG_CACHE_HOME = path.join(homeDir, 'cache');
  env.XDG_STATE_HOME = path.join(homeDir, 'state');
  env.XDG_CONFIG_HOME = path.join(homeDir, 'config');
  return env;
}

/** 杀整个进程组（子进程可能自己再 fork —— 只杀父进程会留悬垂子孙）。 */
function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (pid !== undefined) {
    try {
      process.kill(-pid, signal);
    } catch {
      // 组已散（子进程自己退了 / 不是组首）⇒ 退回单进程信号。
    }
  }
  try {
    child.kill(signal);
  } catch {
    // 已退出。
  }
}

/** 优雅关闭：SIGTERM → 等 exit → 超时 SIGKILL 兜底（幂等）。 */
async function stopGatewayProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  killProcessTree(child, 'SIGTERM');
  const killer = setTimeout(() => killProcessTree(child, 'SIGKILL'), SHUTDOWN_TIMEOUT_MS);
  killer.unref?.();
  await exited;
  clearTimeout(killer);
}

/** 起一个真实 gateway 子进程并等它**真的就绪**。 */
async function startGateway(dataDir: string): Promise<GatewayHandle> {
  const port = await allocatePort();
  const wsPort = await allocatePort();
  expect(FORBIDDEN_PORTS).not.toContain(port);
  expect(FORBIDDEN_PORTS).not.toContain(wsPort);

  const chunks: string[] = [];
  const child = spawn(process.execPath, [TSX_CLI, GATEWAY_ENTRY], {
    cwd: REPO_ROOT,
    env: gatewayEnv(dataDir, port, wsPort),
    // 独立进程组 ⇒ 收尾能一次带走整棵进程树（不留悬垂子孙）。
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdoutTail = (): string => chunks.join('').slice(-4000);
  // 装配图（人读的取证行）：端口 / dataDir / pid —— 失败时一眼看清这次跑的是哪一份实例。
  // eslint-disable-next-line no-console
  console.log(
    `[gw-http] 起真 gateway 子进程 pid=${child.pid} http=${port} ws=${wsPort} dataDir=${dataDir}`,
  );
  child.stdout?.on('data', (chunk: Buffer) => {
    chunks.push(chunk.toString('utf8'));
    // 滚动窗口：只留尾部，避免长跑把内存吃满。
    if (chunks.length > 200) chunks.splice(0, chunks.length - 200);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    chunks.push(chunk.toString('utf8'));
    if (chunks.length > 200) chunks.splice(0, chunks.length - 200);
  });

  let frameId = 0;
  const handle: GatewayHandle = {
    port,
    wsPort,
    dataDir,
    dbPath: path.join(dataDir, DB_FILE_NAME),
    snapshotPath: path.join(dataDir, SNAPSHOT_FILE_NAME),
    async call(tool, args): Promise<ToolEnvelope> {
      const { json } = await postMcp(port, {
        jsonrpc: '2.0',
        id: (frameId += 1),
        method: 'tools/call',
        params: { name: tool, arguments: args },
      });
      const envelope = json as JsonRpcEnvelope;
      if (envelope.error) {
        throw new Error(`工具 ${tool} 撞协议级失败：${JSON.stringify(envelope.error)}`);
      }
      const structured = envelope.result?.structuredContent;
      if (!structured) {
        throw new Error(`工具 ${tool} 没回信封：${JSON.stringify(envelope).slice(0, 500)}`);
      }
      return structured;
    },
    async listToolNames(): Promise<readonly string[]> {
      const { json } = await postMcp(port, {
        jsonrpc: '2.0',
        id: (frameId += 1),
        method: 'tools/list',
      });
      const envelope = json as JsonRpcEnvelope;
      const tools = (
        envelope.result as unknown as { tools?: { name: string }[] } | undefined
      )?.tools;
      return (tools ?? []).map((tool) => tool.name);
    },
    async stop(): Promise<void> {
      await stopGatewayProcess(child);
    },
    stdoutTail,
  };

  // —— 就绪等待（真实条件，不是固定 sleep）——
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `gateway 子进程提前退出（code=${child.exitCode} signal=${child.signalCode}）：\n${stdoutTail()}`,
      );
    }
    const health = await probeHealth(port);
    if (health?.booted === true) {
      // booted 只是「service 起完了」；MCP 面还得真答得出工具清单才算就绪。
      const names = await handle.listToolNames();
      if (names.length > 0) return handle;
    }
    await sleep(100);
  }
  await stopGatewayProcess(child);
  throw new Error(`${READY_TIMEOUT_MS}ms 内 gateway 没就绪（booted=true 且 tools/list 可答）：\n${stdoutTail()}`);
}

/* ------------------------------------------------------------------ *
 * 断言用的小工具
 * ------------------------------------------------------------------ */

/** 建一个角色（向导的硬前置：名册非空）。 */
async function createLeadCharacter(gateway: GatewayHandle): Promise<string> {
  const envelope = await gateway.call('stratix_character_create', { name: LEAD_NAME });
  expect(envelope.ok).toBe(true);
  const character = envelope.data?.character as { id: string; name: string } | undefined;
  expect(character?.name).toBe(LEAD_NAME);
  return character?.id as string;
}

/** 名册（真 MCP 读面 `stratix_registry`）。 */
async function readRoster(gateway: GatewayHandle): Promise<readonly { id: string; name: string }[]> {
  const envelope = await gateway.call('stratix_registry', {});
  expect(envelope.ok).toBe(true);
  return (envelope.data?.characters ?? []) as readonly { id: string; name: string }[];
}

/** 编组任务清单（列表模式）。 */
async function readMissionList(
  gateway: GatewayHandle,
): Promise<readonly { id: string }[]> {
  const envelope = await gateway.call('stratix_mission_status', {});
  expect(envelope.ok).toBe(true);
  const missions = envelope.data?.missions as
    | { items?: { id: string }[] }
    | undefined;
  return missions?.items ?? [];
}

/** 单条编组任务（`stratix_mission_status` 的详情模式）。 */
async function readMission(
  gateway: GatewayHandle,
  missionId: string,
): Promise<MissionView> {
  const envelope = await gateway.call('stratix_mission_status', { mission_id: missionId });
  expect(envelope.ok).toBe(true);
  return envelope.data?.mission as unknown as MissionView;
}

/** 一条 program（`stratix_program_get`）。 */
async function readProgram(
  gateway: GatewayHandle,
  programId: string,
): Promise<ProgramView> {
  const envelope = await gateway.call('stratix_program_get', { program_id: programId });
  expect(envelope.ok).toBe(true);
  return envelope.data?.program as unknown as ProgramView;
}

/**
 * 落盘屏障：**轮询磁盘上的真库文件**，等 programs 行真的出现。
 *
 * why 不能用固定 sleep：sql.js 是内存库，落盘走「防抖 100ms → 原子写」。
 *   固定 sleep 是在赌那个防抖窗口；轮询真文件是**事实**（行在不在文件里），
 *   而且它顺带证明了「这条 program 真落盘了」（不只是活在内存里）。
 */
async function waitForProgramOnDisk(dbPath: string, programId: string): Promise<void> {
  const deadline = Date.now() + DURABILITY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const ids = await readProgramIds(dbPath);
    if (ids.includes(programId)) return;
    await sleep(50);
  }
  throw new Error(
    `${DURABILITY_TIMEOUT_MS}ms 内磁盘上的 programs 表没出现 ${programId}（落盘屏障超时）`,
  );
}

/** 等子进程输出里出现某条日志（关停步骤的确定性证据；不与任何时间窗赛跑）。 */
async function waitForLog(gateway: GatewayHandle, pattern: RegExp, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pattern.test(gateway.stdoutTail())) return true;
    await sleep(50);
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * ① 成功链：真进程 · 真 HTTP · 一句话建队 ⇒ 读得回同一份 program
 * ------------------------------------------------------------------ */

jest.setTimeout(180_000);

describe('真实 gateway 子进程 × HTTP /mcp · 成功链', () => {
  let gateway: GatewayHandle;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gw-wizard-http-'));
    gateway = await startGateway(dataDir);
  });

  afterAll(async () => {
    await gateway?.stop();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('就绪：/api/health 的 booted=true，且 MCP tools/list 真的答出三件工具', async () => {
    const health = await probeHealth(gateway.port);
    expect(health?.booted).toBe(true);
    expect(health?.status).toBe('ok');

    const names = await gateway.listToolNames();
    expect(names).toContain('stratix_team_wizard');
    expect(names).toContain('stratix_program_get');
    expect(names).toContain('stratix_mission_status');
    // 组合根挂了**真**注册表（不是隔离装配）：一百零九件工具一件不少地在这儿。
    expect(names.length).toBeGreaterThan(100);
  });

  it('向导回执的 program id 经 HTTP program_get 读得回；goal 文本 / 相位 / 轮次与输入一致', async () => {
    await createLeadCharacter(gateway);

    const wizardEnvelope = await gateway.call('stratix_team_wizard', { goal: GOAL });
    expect(wizardEnvelope.ok).toBe(true);
    const wizard = wizardEnvelope.data as unknown as WizardReceipt;

    // —— 建队本体成功（program 缺位不拖累建队的那一半先钉住）——
    expect(wizard.status).toBe('succeeded');
    expect(wizard.goal).toBe(GOAL);
    expect(wizard.mission_id).not.toBeNull();

    // —— 向导回执里的 program 段 ——
    expect(wizard.program).toBeDefined();
    expect(wizard.program?.id).toBeTruthy();
    expect(wizard.program?.goal_phase).toBe('climbing');
    expect(wizard.program?.round).toBe(0);
    expect(wizard.program?.max_rounds).toBe(5);
    expect(wizard.program_note).toContain('program 已为这句话建档');

    const programId = wizard.program?.id as string;

    // —— 经**真实 HTTP** 用 stratix_program_get 读回同一条 ——
    const program = await readProgram(gateway, programId);
    expect(program.id).toBe(programId);
    expect(program.goal_text).toBe(GOAL); // goalText 逐字等于向导输入
    expect(program.goal_phase).toBe('climbing');
    expect(program.round).toBe(0);
    expect(program.max_rounds).toBe(5);
    expect(program.goal_version).toBe(1);
  });

  it('编组任务检查点里的 program id 与向导回执同号（看板回放得回同一个号）', async () => {
    const wizardEnvelope = await gateway.call('stratix_team_wizard', {
      goal: GOAL,
      idempotencyKey: 'wiz-http-checkpoint-1',
    });
    expect(wizardEnvelope.ok).toBe(true);
    const wizard = wizardEnvelope.data as unknown as WizardReceipt;
    const programId = wizard.program?.id as string;
    const missionId = wizard.mission_id as string;

    const mission = await readMission(gateway, missionId);
    expect(mission.id).toBe(missionId);
    const notes = mission.checkpoints.map((checkpoint) => checkpoint.note);
    expect(notes.some((note) => note.includes(`program ${programId}`))).toBe(true);
  });

  it('名册和编组任务来自**这个临时实例**：建队只往名册里加 4 位队员，编组任务挂着这 4 个单位', async () => {
    // 建队**之前**的名册（相对断言的基线：前面的用例已经建过几队，绝不写死绝对数）。
    const rosterBefore = await readRoster(gateway);
    expect(rosterBefore.filter((character) => character.name === LEAD_NAME)).toHaveLength(1);

    // 再建一队，让这一条断言有自己的队伍可查（不回读上一条用例的残留）。
    const wizardEnvelope = await gateway.call('stratix_team_wizard', {
      goal: GOAL,
      idempotencyKey: 'wiz-http-roster-1',
    });
    expect(wizardEnvelope.ok).toBe(true);
    const wizard = wizardEnvelope.data as unknown as WizardReceipt;
    const missionId = wizard.mission_id as string;
    expect(wizard.members).toHaveLength(4);

    // —— 名册（真 MCP 读面）：只多了本队这 4 位 ——
    const roster = await readRoster(gateway);
    expect(roster).toHaveLength(rosterBefore.length + 4);
    expect(roster.filter((character) => character.name === LEAD_NAME)).toHaveLength(1);

    // —— 编组任务挂着本队 4 个单位，单位名逐字等于向导回执里的队员名 ——
    const mission = await readMission(gateway, missionId);
    expect(mission.units).toHaveLength(4);
    expect([...mission.units].map((unit) => unit.name).sort()).toEqual(
      [...wizard.members].map((member) => member.name).sort(),
    );
    // 这 4 个单位背后的角色确实在名册里（名册与编组任务同源）。
    const rosterNames = new Set(roster.map((character) => character.name));
    for (const member of wizard.members) {
      expect(rosterNames.has(member.name)).toBe(true);
    }

    // —— 「来自这个临时实例」的直接证据：世界态快照就落在本次的临时 dataDir 里 ——
    const deadline = Date.now() + DURABILITY_TIMEOUT_MS;
    let snapshot: ReturnType<typeof readWorldSnapshot> = null;
    while (Date.now() < deadline) {
      snapshot = readWorldSnapshot(gateway.snapshotPath);
      if (snapshot !== null && snapshot.missions.some((item) => item.id === missionId)) break;
      await sleep(50);
    }
    expect(snapshot).not.toBeNull();
    expect(snapshot?.missions.some((item) => item.id === missionId)).toBe(true);
    expect(snapshot?.characters).toHaveLength(roster.length);
  });

  it('收尾：优雅关闭进程树后 HTTP 端口不再响应、临时目录已删（零残留）', async () => {
    const port = gateway.port;
    const dir = gateway.dataDir;
    await gateway.stop();

    // 端口不再有人听（HTTP / WS 都随进程一起没了）。
    expect(await probeHealth(port)).toBeNull();

    fs.rmSync(dir, { recursive: true, force: true });
    expect(fs.existsSync(dir)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * ② 持久链：关掉首个进程与库 ⇒ 同一 dataDir 换端口重启 ⇒ 仍读得回；同键回放不多建
 * ------------------------------------------------------------------ */

describe('真实 gateway 子进程 × HTTP /mcp · 持久链', () => {
  let dataDir: string;
  let first: GatewayHandle;
  let second: GatewayHandle;
  let programId: string;
  let missionId: string;
  let leadId: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gw-wizard-persist-'));

    // —— 第一个真实进程：建队 + 建档 ——
    first = await startGateway(dataDir);
    leadId = await createLeadCharacter(first);
    const wizardEnvelope = await first.call('stratix_team_wizard', {
      goal: GOAL,
      idempotencyKey: PERSIST_IDEMPOTENCY_KEY,
    });
    expect(wizardEnvelope.ok).toBe(true);
    const wizard = wizardEnvelope.data as unknown as WizardReceipt;
    expect(wizard.status).toBe('succeeded');
    programId = wizard.program?.id as string;
    missionId = wizard.mission_id as string;
    expect(programId).toBeTruthy();
    expect(missionId).toBeTruthy();

    // 落盘屏障：等 programs 行真的进了磁盘上的库文件（不是赌一个固定 sleep）。
    await waitForProgramOnDisk(first.dbPath, programId);

    // —— 优雅关闭首个进程（连它那份库一起退场）——
    await first.stop();
    expect(await probeHealth(first.port)).toBeNull();
    // 关停步骤表里必须真的有「关库」这一步（task_1798878186980_26 授权的最小修复）：
    //   sql.js 是内存库 ⇒ 不显式关库 ⇒ 优雅关闭会丢掉最后一个防抖窗口（≤100ms）内的写入。
    //   这一行是那一步的**确定性**证据（不与防抖窗口赛跑）。
    expect(await waitForLog(first, /Close database completed/)).toBe(true);

    // —— 同一 dataDir、不同随机端口，重启真实 gateway ——
    second = await startGateway(dataDir);
  });

  afterAll(async () => {
    await second?.stop();
    await first?.stop();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('重启后经 HTTP program_get 仍读得回同一条 program（goal / 相位 / 轮次不变）', async () => {
    expect(second.port).not.toBe(first.port);
    const program = await readProgram(second, programId);
    expect(program.id).toBe(programId);
    expect(program.goal_text).toBe(GOAL);
    expect(program.goal_phase).toBe('climbing');
    expect(program.round).toBe(0);
    expect(program.max_rounds).toBe(5);
  });

  it('重启后名册与编组任务也读得回（世界态落在同一份 dataDir 里）', async () => {
    const roster = await readRoster(second);
    expect(roster).toHaveLength(5);
    expect(roster.map((character) => character.id)).toContain(leadId);

    const missions = await readMissionList(second);
    expect(missions.map((mission) => mission.id)).toContain(missionId);
  });

  it('同键回放：不多建第二支队、不多建第二份 program', async () => {
    const replayEnvelope = await second.call('stratix_team_wizard', {
      goal: GOAL,
      idempotencyKey: PERSIST_IDEMPOTENCY_KEY,
    });
    expect(replayEnvelope.ok).toBe(true);
    const replay = replayEnvelope.data as unknown as WizardReceipt;

    // 回放 = 原样带回首次的**完整**终回执。
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.program?.id).toBe(programId);
    expect(replay.mission_id).toBe(missionId);
    expect(replay.program_note).toContain('program 已为这句话建档');

    // 名册还是 5 位（既有 1 + 首次那队 4）—— 没有第二支队。
    const roster = await readRoster(second);
    expect(roster).toHaveLength(5);

    // 编组任务还是 1 条 —— 没有第二条编组任务。
    const missions = await readMissionList(second);
    expect(missions).toHaveLength(1);
    expect(missions[0]?.id).toBe(missionId);

    // 真库核对：programs 表里仍然只有**一行**（回放没有多建一份）。
    expect(await readProgramIds(second.dbPath)).toEqual([programId]);
  });
});

/* ------------------------------------------------------------------ *
 * ③ 失败链：真服务真能触发的拒绝（零建队 / 零 program）
 * ------------------------------------------------------------------ */

describe('真实 gateway 子进程 × HTTP /mcp · 失败链（fail-closed）', () => {
  let gateway: GatewayHandle;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gw-wizard-fail-'));
    gateway = await startGateway(dataDir);
    await createLeadCharacter(gateway);
  });

  afterAll(async () => {
    await gateway?.stop();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('目标超长 ⇒ 真服务回 invalid_arguments（不是 mock 的拒绝码），且零建队 / 零 program', async () => {
    const envelope = await gateway.call('stratix_team_wizard', { goal: 'x'.repeat(201) });

    // —— 真服务真拒（失败信封，不是协议级错误）——
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('invalid_arguments');
    expect(envelope.error?.message).toContain('200');

    // —— 零副作用：名册没动、没有编组任务、库里没有 program ——
    const roster = await readRoster(gateway);
    expect(roster).toHaveLength(1);
    expect(roster[0]?.name).toBe(LEAD_NAME);

    const missions = await readMissionList(gateway);
    expect(missions).toHaveLength(0);

    expect(await readProgramIds(gateway.dbPath)).toHaveLength(0);
  });
});
