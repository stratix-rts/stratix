#!/usr/bin/env node
'use strict';
/**
 * `stratix` CLI 薄壳入口（npm 发包准备单：bin 入口）。
 *
 *   stratix doctor  → scripts/doctor.mjs（同 `npm run doctor`）
 *   stratix start   → dist/stratix-gateway/index.js（同 `npm start` 的同一事实源）
 *   stratix demo    → scripts/dev.mjs 的 demo 机制（`npm run demo` =
 *                     `node scripts/dev.mjs --electron --demo`；本壳走 headless 面
 *                     `--demo`，映射同一 demo 事实源，与 `npm run demo` 的差异在报告写明）
 *   stratix pipeline → scripts/mission-pipeline.mjs（有序任务管线三件 MCP 工具的 transport 壳，
 *                     @since task_1798220727984_47）
 *
 * 原则：薄壳不做业务，只做子命令路由 + 环境校验 + 参数校验；
 *       逻辑与语义全部在既有事实源里（doctor.mjs / dist/stratix-gateway / scripts/dev.mjs）。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function readPackageJson() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

function usage() {
  process.stdout.write(`stratix — 本地多 Agent 工作台（Workbench）命令行入口

用法：
  stratix <子命令>

子命令：
  doctor   环境自检（Node/npm/依赖/端口/目录），同 npm run doctor
  start    启动 Stratix Gateway 服务（headless），同 npm start；
           端口与数据目录用环境变量覆盖：PORT / WS_PORT / STRATIX_DATA_DIR / STRATIX_LOG_DIR
           --detach 后台运行：gateway 落独立进程（数据目录 gateway.pid 记 pid），
           壳进程等启动探活（/api/health）后退出 0；黑匣日志落 <数据目录>/logs/gateway-detach.log
  demo     无凭据离线演示（隔离数据 + 离线 CLI，headless 面），同 npm run demo 的 --demo 机制
  pipeline 有序任务管线：list / get / create / advance（走 MCP 工具面，STRATIX_MCP_URL 可覆盖端点）
  -h --help        显示本帮助
  -V --version     显示版本号

未知子命令将以退出码 1 拒绝。
`);
}

/**
 * 解析 gateway 数据目录（--detach 的 pid 文件落点）。
 * 与 gateway 侧 src/app/services/runtime-paths.ts（及 scripts/runtime-paths.mjs）同一口径：
 *   STRATIX_DATA_DIR（绝对路径）> DATA_DIR（cwd 相对）> cwd/stratix-data（存在即沿用）>
 *   XDG_DATA_HOME/stratix。只做只读判定，不改 gateway 事实源。
 */
function resolveDataDir() {
  const env = process.env;
  const home = require('node:os').homedir() || env.HOME || env.USERPROFILE || process.cwd();
  if (env.STRATIX_DATA_DIR) {
    if (!path.isAbsolute(env.STRATIX_DATA_DIR)) {
      process.stderr.write('stratix start：STRATIX_DATA_DIR 必须是绝对路径\n');
      process.exit(1);
    }
    return path.resolve(env.STRATIX_DATA_DIR);
  }
  if (env.DATA_DIR) return path.resolve(process.cwd(), env.DATA_DIR);
  const legacyDataDir = path.resolve(process.cwd(), 'stratix-data');
  if (fs.existsSync(legacyDataDir)) return legacyDataDir;
  const dataHome = env.XDG_DATA_HOME ||
    (process.platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
        : path.join(home, '.local', 'share'));
  return path.join(dataHome, 'stratix');
}

/**
 * --detach 分支：spawn gateway 为分离后台进程（detached + unref），壳进程等启动监视完即退 0。
 * pid 落数据目录 gateway.pid；gateway 侧已有 SIGINT/SIGTERM 优雅退出（standalone 模式注册）。
 * detached 进程不能挂着父终端的 stdio（会话关闭即断），stdout/stderr 重定向到
 * `<dataDir>/logs/gateway-detach.log`（黑匣日志，任务面 stdio inherit 的 detach 等价落点）。
 */
function startDetached(entry) {
  const dataDir = resolveDataDir();
  const pidFile = path.join(dataDir, 'gateway.pid');
  const logFile = path.join(dataDir, 'logs', 'gateway-detach.log');

  // 起前检查：pid 文件里有活实例（≈端口已被占）就不重复拉起，给撞端口同款提示。
  const existing = readLivePid(pidFile);
  if (existing) {
    const port = process.env.PORT || '7524';
    process.stderr.write(
      `stratix start --detach：端口 ${port} 已有 gateway 在跑（pid ${existing.pid}，${pidFile}）—— 不重复拉起。\n` +
      `  用 PORT=<其他端口> 换端口起，或先处理旧实例再重试。\n`
    );
    process.exit(1);
  }

  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: ['ignore', out, out],
    env: process.env,
    cwd: process.cwd(),
  });
  child.on('error', (err) => {
    process.stderr.write(`stratix start --detach：gateway 进程拉起失败：${err && err.message ? err.message : err}\n`);
    process.exit(1);
  });
  child.unref();
  fs.closeSync(out);

  const pid = child.pid;
  try {
    fs.writeFileSync(pidFile, `${pid}\n`);
  } catch (err) {
    process.stderr.write(
      `stratix start --detach：gateway 已分离（pid ${pid}），但 pid 文件写入失败（${pidFile}）：` +
      `${err && err.message ? err.message : err}\n`
    );
    process.exit(0);
  }

  // 启动监视（≤5s）：进程早夭 → stderr 友好提示（黑匣日志尾部 + 撞端口线索）后退出 1；
  // /api/health 200 → 报成功；超时未就绪 → 报「仍在启动」后放行（不误杀正在慢启动的服务）。
  const port = parseInt(process.env.PORT || '7524', 10);
  const deadline = Date.now() + 5000;
  const poll = setInterval(() => {
    const alive = readLivePid(pidFile) !== null;
    if (!alive) {
      clearInterval(poll);
      process.stderr.write(
        `stratix start --detach：gateway 进程（pid ${pid}）启动后即刻退出。黑匣日志尾部：\n` +
        tailFile(logFile, 8) +
        `\n  若日志尾部是 EADDRINUSE：端口已被占（参照上面 pid 文件线索），用 PORT=<其他端口> 换端口重试。\n`
      );
      process.exit(1);
    }
    probeHealth(port, (code) => {
      if (code === 200) {
        clearInterval(poll);
        process.stdout.write(
          `stratix gateway detached：pid ${pid}，/api/health 200（日志 ${logFile}；停服务：kill -TERM ${pid}）\n`
        );
        process.exit(0);
      }
      if (Date.now() > deadline) {
        clearInterval(poll);
        process.stdout.write(
          `stratix gateway detached：pid ${pid}（5s 内 /api/health 未就绪，服务仍在启动；日志 ${logFile}）\n`
        );
        process.exit(0);
      }
    });
  }, 150);
}

/** 读 pid 文件并探活：文件缺/坏/进程已死都返回 null；活实例返回 { pid }。 */
function readLivePid(pidFile) {
  let raw;
  try {
    raw = fs.readFileSync(pidFile, 'utf8').trim();
  } catch {
    return null;
  }
  const pid = parseInt(raw, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
  } catch {
    return null;
  }
  return { pid };
}

/** /api/health 探针：GET 127.0.0.1:<port>/api/health，回调拿状态码（连不上给 0）。 */
function probeHealth(port, onCode) {
  const http = require('node:http');
  const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 900 }, (res) => {
    res.resume();
    onCode(res.statusCode);
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => onCode(0));
}

/** 黑匣日志尾部（诊断用）：读最后 n 行；读不了给占位说明。 */
function tailFile(file, n) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    return lines.slice(Math.max(0, lines.length - n - 1)).join('\n').trimEnd();
  } catch {
    return `  （读不了 ${file}）`;
  }
}

/**
 * --detach 之外（前台 / 撞端口冒泡）的 EADDRINUSE 友好提示：错误对象或其 cause 链上
 * 挂着 code === 'EADDRINUSE' 时，stderr 输出端口与 pid 文件线索，再按原样冒泡退出码。
 */
function eaddrinuseHint(err) {
  let cur = err;
  for (let depth = 0; cur && depth < 5; depth += 1, cur = cur.cause) {
    if (cur && cur.code === 'EADDRINUSE') {
      const port = cur.port || process.env.PORT || '7524';
      const dataDir = resolveDataDirSafe();
      process.stderr.write(
        `stratix start：端口 ${port} 已被占用（EADDRINUSE）—— 多半已有一个 gateway 在跑。\n` +
        `  线索：数据目录 ${dataDir} 下的 gateway.pid 若存在且进程活着，即上一个实例；\n` +
        `  用 PORT=<其他端口> 换端口起，或先处理旧实例再重试。\n`
      );
      return true;
    }
  }
  return false;
}

/** eaddrinuseHint 用的 dataDir 只读解析（失败不致命，返回占位文案）。 */
function resolveDataDirSafe() {
  try {
    return resolveDataDir();
  } catch {
    return '<数据目录解析失败>';
  }
}

function runS4(argv) {
  const builtEntry = path.join(root, 'dist', 'stratix-gateway', 'cli', 'index.js');
  const sourceEntry = path.join(root, 'src', 'stratix-gateway', 'cli', 'index.ts');
  let cli;
  try {
    if (fs.existsSync(builtEntry)) cli = require(builtEntry);
    else {
      require('tsx/cjs');
      cli = require(sourceEntry);
    }
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(`stratix：CLI 模块加载失败：${error && error.message ? error.message : error}\n`);
    return;
  }
  Promise.resolve(cli.main(argv, process.env))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.exitCode = Number.isInteger(error && error.exitCode) ? error.exitCode : 1;
      if (argv.includes('--json') && error && error.payload) {
        process.stdout.write(`${JSON.stringify(error.payload)}\n`);
      }
      process.stderr.write(`stratix：${error && error.message ? error.message : error}\n`);
    });
}

function main() {
  const argv = process.argv.slice(2);
  const firstArg = argv[0];
  const s4Commands = new Set([
    'pull', 'progress', 'ask', 'done', 'fail',
    'mission', 'task', 'goal', 'session', 'driver', 'delivery', 'governance',
    'release', 'executor', 'dispatch', 'program', 'team', 'context', 'field', 'ledger', 'vision', 'label',
    'wait', 'board', 'events', 'health', 'dump', 'tail', 'gc', 'whoami',
    'serve', 'connect', 'help', 'version',
  ]);
  const workerFace = process.env.STRATIX_CLI_FACE === 'worker' || process.env.STRATIX_FACE === 'worker' ||
    process.env.STRATIX_WORKER_FACE === '1' || process.env.STRATIX_WORKER === '1';
  if (workerFace || argv.length === 0 || ['-h', '--help', '-v', '-V', '--version'].includes(firstArg) ||
      s4Commands.has(firstArg) || (firstArg === 'pipeline' && argv[1] === 'query')) {
    runS4(argv);
    return;
  }
  const first = argv.find((a) => !a.startsWith('-'));
  for (const flag of argv) {
    if (flag === '-h' || flag === '--help') {
      usage();
      return;
    }
    if (flag === '-V' || flag === '--version') {
      const pkg = readPackageJson();
      process.stdout.write(`${pkg && pkg.version ? pkg.version : '0.0.0'}\n`);
      return;
    }
    if (flag.startsWith('-') && flag !== '-' &&
        // --detach 只对 start 子命令放行到分支内白名单（其余旗标仍按既有口径拒绝）
        !(flag === '--detach' && first === 'start')) {
      process.stderr.write(`stratix：未知选项「${flag}」（可用：-h/--help、-V/--version）\n`);
      process.exit(1);
    }
  }

  const command = first;
  if (!command) {
    usage();
    process.stderr.write('stratix：缺子命令（doctor | start | demo | pipeline）\n');
    process.exit(1);
  }

  if (command === 'doctor') {
    const entry = path.join(root, 'scripts', 'doctor.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 请在仓库内运行，或重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    // exec 替换：doctor 的退出码即本壳的退出码
    const child = spawn(process.execPath, [entry, ...extra], { stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  if (command === 'pipeline') {
    const entry = path.join(root, 'scripts', 'mission-pipeline.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 请在仓库内运行，或重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    // exec 替换：pipeline 的退出码即本壳的退出码（0 成功 / 1 工具报错 / 2 用法错误）。
    const child = spawn(process.execPath, [entry, ...extra], { stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  if (command === 'start') {
    const entry = path.join(root, 'dist', 'stratix-gateway', 'index.js');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 服务端产物缺失，请先 npm run build:backend 后重装/重打包\n`);
      process.exit(1);
    }
    // 旗标解析白名单（--electron/--headless 先例，demo 分支同款）：未知旗标仍退出码 1 拒绝。
    const flags = argv.filter((a) => a.startsWith('-') && a !== '-' && a !== command);
    for (const flag of flags) {
      if (flag !== '--detach') {
        process.stderr.write(`stratix start：未知选项「${flag}」（可用：--detach）\n`);
        process.exit(1);
      }
    }
    const detach = flags.includes('--detach');
    if (detach) {
      startDetached(entry);
      return;
    }
    process.env.STANDALONE_MODE = 'true';
    try {
      require(entry);
    } catch (err) {
      // gateway 撞端口冒泡的第一落点（同一进程内 require 加载）：给友好提示后按原样冒泡。
      if (eaddrinuseHint(err)) {
        if (process.exitCode === undefined || process.exitCode === 0) process.exitCode = 1;
        return;
      }
      throw err;
    }
    // 同进程加载的 EADDRINUSE 若以 uncaughtException 冒泡（不走 throw 到 require）：
    // 在 gateway 事件循环起来后补一个兜底监听 —— 提示后保持 gateway 原本的退出语义不变。
    process.on('uncaughtException', (err) => {
      if (eaddrinuseHint(err)) {
        process.exit(1);
      }
      process.stderr.write(`stratix start：gateway 启动失败：${err && err.stack ? err.stack : err}\n`);
      process.exit(1);
    });
    return;
  }

  if (command === 'demo') {
    const entry = path.join(root, 'scripts', 'dev.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— dev 启动器缺失，请重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    for (const arg of extra) {
      if (arg.startsWith('-') && !['--electron', '--headless'].includes(arg)) {
        process.stderr.write(`stratix demo：参数校验占位——当前只接受无参或 --electron（收到「${arg}」）\n`);
        process.exit(1);
      }
    }
    // 默认 headless 面（backend+frontend）；传 --electron 时与 npm run demo 完全同物
    const launchArgs = [...new Set([...extra, '--demo'])];
    const child = spawn(process.execPath, [entry, ...launchArgs], { stdio: 'inherit' });
    const forward = (signal) => {
      try { child.kill(signal); } catch { /* already exited */ }
    };
    process.once('SIGINT', () => forward('SIGINT'));
    process.once('SIGTERM', () => forward('SIGTERM'));
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  process.stderr.write(`stratix：未知子命令「${command}」（可用：doctor | start | demo | pipeline；-h 看帮助）\n`);
  process.exit(1);
}

main();
