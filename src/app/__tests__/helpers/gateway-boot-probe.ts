/**
 * gateway 启动探针 helper（@since task_1797535652766_1「boot-health 时序钉：预热+采样加固」配套）。
 *
 * ============ 它是什么 ============
 *   把「拉起真 gateway 子进程 → 与 boot 赛跑地探针 → 钉住首个 listening 响应 → 干净收尾」
 *   这一套探针动作封成**一轮可重复的 boot**（runBootRound），供
 *   src/app/__tests__/gateway-boot-health-sequence.test.ts 做「预热轮 + 多轮采样」使用。
 *
 * ============ 为什么单独成文件 ============
 *   探针机制（spawn / 探针循环 / 收尾）与断言语义（钉什么、阈值多少）是两件事：
 *   机制要被多轮复用，语义要留在测试文件里一眼可读。拆开之后，「时序预算」的判定口径
 *   不会被 spawn 细节淹没 —— 改阈值的人不必先读懂探针循环。
 *
 * ============ 边界（铁）============
 *   · 只观测，不改行为：探针端口、一次性数据目录都是降级注入口 —— 不碰真实数据目录、
 *     不调真实模型、不 serve 前端。
 *   · 每轮自带完整收尾：SIGTERM → 等 'exit' → 5s 后 SIGKILL 兜底 → 删一次性数据目录。
 *     不留悬垂进程 / 悬垂监听。
 *   · 采样有效性前置检查：本轮开跑前先探一次端口；若已有监听者 ⇒ 立刻报错
 *     （否则本轮的「首个响应」可能来自别的进程 —— 宁可失败，也不产出假样本）。
 */

import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

/** 一次探针记录（phase 描述探针落在启动序列的哪一段）。 */
export interface ProbeRecord {
  readonly phase: 'pre-listen' | 'listening' | 'listening-immediate';
  readonly elapsedMs: number;
  readonly status: number | null;
}

/** 一轮 boot 的输入。 */
export interface BootRoundOptions {
  /** 轮次标签（写进失败信息，便于定位是哪一轮炸了）。 */
  readonly label: string;
  /** 仓库根（ts 入口与 node_modules/tsx 的解析基点）。 */
  readonly repoRoot: string;
  /** HTTP 探针端口。 */
  readonly port: number;
  /** WebSocket 端口（与 HTTP 端口错开，避免半启动态互相污染）。 */
  readonly wsPort: number;
  /** 单轮硬期限：端口在该期限内必须给出 HTTP 响应，超时 ⇒ 该轮失败。 */
  readonly deadlineMs: number;
}

/** 一轮 boot 的产出（探针记录 + boot 完成后的健康信封）。 */
export interface BootRoundResult {
  readonly label: string;
  /** 探针记录序列：监听前若干条 pre-listen，随后一条 listening + 一条 listening-immediate。 */
  readonly probes: readonly ProbeRecord[];
  /** boot 完成后的完整健康信封（200 + 字段）。 */
  readonly envelope: { readonly status: number | null; readonly body: Record<string, unknown> };
  /** 子进程输出尾部（失败时的取证材料）。 */
  readonly stdoutTail: string;
}

/** 一次 GET /api/health；连接被拒 / 超时（端口没人听）⇒ null，不抛。 */
function probeHealthStatus(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 1500 },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? null);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

/** 一次 GET /api/health（读 body）；用于取 boot 完成后的完整信封。 */
function probeHealthBody(
  port: number
): Promise<{ status: number | null; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 3000 },
      (res) => {
        let raw = '';
        res.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
        });
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode ?? null,
              body: JSON.parse(raw) as Record<string, unknown>,
            });
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('probe timeout'));
    });
    req.on('error', reject);
  });
}

/** 启 gateway 子进程（standalone 自启动路径，dev:backend 同款），返回进程与输出尾部取用器。 */
function spawnGateway(options: {
  repoRoot: string;
  port: number;
  wsPort: number;
  dataDir: string;
}): { child: ChildProcess; stdoutTail: () => string } {
  const { repoRoot, port, wsPort, dataDir } = options;
  const chunks: string[] = [];
  const child = spawn(
    process.execPath,
    [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/stratix-gateway/index.ts'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        WS_PORT: String(wsPort),
        DATA_DIR: dataDir,
        NOCO_ENABLED: 'false',
        // 显式清掉可能的共享数据目录覆盖（活体探针必须落在一次性临时目录里）。
        STRATIX_DATA_DIR: '',
      },
    }
  );
  child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
  return { child, stdoutTail: () => chunks.join('').slice(-2000) };
}

/** 干净收尾：SIGTERM → 等 'exit' → 5s 后 SIGKILL 兜底。 */
async function stopGateway(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    // 二次确认已退出（防「检查与挂监听之间恰好退出」把 promise 挂死）。
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    const killer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5000);
    killer.unref();
  });
}

/**
 * 跑**一轮**完整 boot：拉起子进程 → 竞速探针 → 取信封 → 收尾。
 *
 * 语义与原单轮探针一致：探针与 boot 赛跑，监听前连接被拒（null），首个非 null 响应
 * 即「开始监听」的时刻，随后立刻复探一次（钉死「不是过几秒才通」）。
 *
 * 每轮用**一次性数据目录** ⇒ 各轮之间零共享状态（轮与轮可比，不受上一轮 SQLite 存量影响）。
 */
export async function runBootRound(options: BootRoundOptions): Promise<BootRoundResult> {
  const { label, repoRoot, port, wsPort, deadlineMs } = options;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gw-health-'));

  // 采样有效性前置检查：端口上已有监听者 ⇒ 本轮「首个响应」可能不是本轮子进程的。
  const preExisting = await probeHealthStatus(port);
  if (preExisting !== null) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    throw new Error(
      `[${label}] 探针端口 ${port} 已被占用（探到状态码 ${preExisting}）—— ` +
        '本轮采样会失真，先清干净再跑'
    );
  }

  const spawned = spawnGateway({ repoRoot, port, wsPort, dataDir });
  const child = spawned.child;
  const stdoutTail = spawned.stdoutTail;
  const bootStartedAt = Date.now();

  try {
    // 探针循环与 boot 赛跑。探针记录条数由 deadlineMs 封顶（每轮 ≤ deadline / 20ms 次），有界。
    const probes: ProbeRecord[] = [];
    const deadline = bootStartedAt + deadlineMs;
    let listeningSeen = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `[${label}] gateway 子进程提前退出（code=${child.exitCode}）：\n${stdoutTail()}`
        );
      }
      const status = await probeHealthStatus(port);
      if (status !== null && !listeningSeen) {
        listeningSeen = true;
        probes.push({ phase: 'listening', elapsedMs: Date.now() - bootStartedAt, status });
        const immediate = await probeHealthStatus(port);
        probes.push({
          phase: 'listening-immediate',
          elapsedMs: Date.now() - bootStartedAt,
          status: immediate,
        });
        break;
      }
      probes.push({ phase: 'pre-listen', elapsedMs: Date.now() - bootStartedAt, status });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!listeningSeen) {
      throw new Error(
        `[${label}] ${deadlineMs}ms 内端口 ${port} 无任何 HTTP 响应：\n${stdoutTail()}`
      );
    }

    // boot 完成后的完整信封：200 + booted=true + version/commit 运行身份字段。
    const envelope = await probeHealthBody(port);
    return { label, probes, envelope, stdoutTail: stdoutTail() };
  } finally {
    // 每轮收尾：进程先停（含 SIGKILL 兜底），再删一次性数据目录 —— 不留悬垂进程/监听。
    await stopGateway(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
